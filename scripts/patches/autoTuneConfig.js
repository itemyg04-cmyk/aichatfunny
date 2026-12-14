// โมดูลคำนวณค่า Model & Sampler อัตโนมัติตามสเปคเครื่องและโมเดล (ข้อ 4)
// ออกแบบให้คืน "รายการเปรียบเทียบค่าเดิม vs ค่าใหม่" เพื่อให้หน้า UI แสดงให้กดยืนยันก่อน

const SAMPLER_PRESETS = {
  gemma: {
    label: 'Gemma Family',
    temperature: 0.7,
    topP: 0.9,
    topK: 40,
    minP: 0.05,
    repeatPenalty: 1.05,
  },
  qwen3: {
    label: 'Qwen3 Family',
    temperature: 0.65,
    topP: 0.9,
    topK: 40,
    minP: 0.05,
    repeatPenalty: 1.05,
  },
  llama: {
    label: 'Llama Family',
    temperature: 0.75,
    topP: 0.9,
    topK: 40,
    minP: 0.05,
    repeatPenalty: 1.08,
  },
  default: {
    label: 'General / Fallback',
    temperature: 0.7,
    topP: 0.9,
    topK: 40,
    minP: 0.05,
    repeatPenalty: 1.05,
  },
};

export function detectModelFamily(modelInfo = {}) {
  const raw = `${modelInfo.arch || ''} ${modelInfo.name || ''} ${modelInfo.fileName || ''}`.toLowerCase();
  if (raw.includes('gemma')) return 'gemma';
  if (raw.includes('qwen3') || raw.includes('qwen-3') || raw.includes('qwen')) return 'qwen3';
  if (raw.includes('llama')) return 'llama';
  return 'default';
}

export function getQuantTip(modelInfo = {}, deviceInfo = {}) {
  const quant = String(modelInfo.quant || modelInfo.fileName || '').toUpperCase();
  const soc = `${deviceInfo.hardware || ''} ${deviceInfo.soc || ''} ${deviceInfo.modelName || ''}`.toLowerCase();
  const isSnapdragon8Gen1Plus =
    soc.includes('8 gen 1') ||
    soc.includes('8 gen 2') ||
    soc.includes('8 gen 3') ||
    soc.includes('8 elite') ||
    soc.includes('sm8450') ||
    soc.includes('sm8550') ||
    soc.includes('sm8650') ||
    soc.includes('s24 ultra');

  if (isSnapdragon8Gen1Plus && quant.includes('Q4_K_') && !quant.includes('Q4_0')) {
    return 'เครื่องระดับ Snapdragon 8 Gen 1 ขึ้นไป: หากต้องการความเร็วสูงสุด ลองเปรียบเทียบกับไฟล์ quant ตระกูล Q4_0';
  }
  return null;
}

export function buildAutoTuneProposal({ currentSettings = {}, deviceInfo = {}, modelInfo = {} }) {
  const totalRamMb = Number(deviceInfo.totalRamMb || 0);
  const perfCores = Number(deviceInfo.performanceCores || deviceInfo.cpuCores || 4);
  const modelSizeMb = Number(modelInfo.sizeMb || 0);
  const modelMaxCtx = Number(modelInfo.maxContext || 8192);

  // ประเมินแรมที่เหลือคร่าวๆ หลังหักขนาดโมเดลและระบบ (~1.8 GB)
  const estimatedFreeRamMb = totalRamMb > 0 ? Math.max(512, totalRamMb - modelSizeMb - 1800) : 2500;

  let recommendedCtx = 2048;
  if (estimatedFreeRamMb >= 5000) recommendedCtx = 8192;
  else if (estimatedFreeRamMb >= 3200) recommendedCtx = 4096;
  else if (estimatedFreeRamMb >= 1800) recommendedCtx = 2048;
  else recommendedCtx = 1024;

  if (modelMaxCtx > 0) {
    recommendedCtx = Math.min(recommendedCtx, modelMaxCtx);
  }

  const recommendedThreads = Math.max(2, Math.min(8, perfCores || 4));
  const recommendedBatch = estimatedFreeRamMb >= 3500 ? 512 : 256;
  const recommendedGpuLayers = 0; // เริ่มต้นที่ 0 เพื่อความปลอดภัยและเสถียรภาพบนอุปกรณ์พกพา

  const familyKey = detectModelFamily(modelInfo);
  const samplerPreset = SAMPLER_PRESETS[familyKey] || SAMPLER_PRESETS.default;

  const nextModelSettings = {
    ...currentSettings.model,
    n_ctx: recommendedCtx,
    n_threads: recommendedThreads,
    n_batch: recommendedBatch,
    n_gpu_layers: recommendedGpuLayers,
  };

  const nextSamplerSettings = {
    ...currentSettings.sampler,
    temperature: samplerPreset.temperature,
    top_p: samplerPreset.topP,
    top_k: samplerPreset.topK,
    min_p: samplerPreset.minP,
    repeat_penalty: samplerPreset.repeatPenalty,
  };

  const changes = [];
  const trackDiff = (section, key, beforeVal, afterVal) => {
    if (beforeVal !== afterVal) {
      changes.push({ section, key, from: beforeVal ?? '-', to: afterVal });
    }
  };

  trackDiff('Model', 'n_ctx', currentSettings.model?.n_ctx, nextModelSettings.n_ctx);
  trackDiff('Model', 'n_threads', currentSettings.model?.n_threads, nextModelSettings.n_threads);
  trackDiff('Model', 'n_batch', currentSettings.model?.n_batch, nextModelSettings.n_batch);
  trackDiff('Model', 'n_gpu_layers', currentSettings.model?.n_gpu_layers, nextModelSettings.n_gpu_layers);

  trackDiff('Sampler', 'temperature', currentSettings.sampler?.temperature, nextSamplerSettings.temperature);
  trackDiff('Sampler', 'top_p', currentSettings.sampler?.top_p, nextSamplerSettings.topP);
  trackDiff('Sampler', 'top_k', currentSettings.sampler?.top_k, nextSamplerSettings.topK);
  trackDiff('Sampler', 'min_p', currentSettings.sampler?.min_p, nextSamplerSettings.minP);
  trackDiff('Sampler', 'repeat_penalty', currentSettings.sampler?.repeat_penalty, nextSamplerSettings.repeatPenalty);

  return {
    deviceSummary: {
      brand: deviceInfo.brand || 'ไม่ทราบยี่ห้อ',
      modelName: deviceInfo.modelName || 'ไม่ทราบรุ่น',
      totalRamMb: totalRamMb || null,
      perfCores,
    },
    modelSummary: {
      name: modelInfo.name || modelInfo.fileName || 'ไม่ระบุโมเดล',
      family: samplerPreset.label,
      quant: modelInfo.quant || 'ไม่ระบุ',
      sizeMb: modelSizeMb || null,
    },
    tip: getQuantTip(modelInfo, deviceInfo),
    changes,
    appliedSettings: {
      model: nextModelSettings,
      sampler: nextSamplerSettings,
    },
  };
}
