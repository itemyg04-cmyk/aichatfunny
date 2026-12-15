import fs from 'node:fs'

const file = process.argv[2]
if (!file) throw new Error('usage: node customize.mjs <app.config.js>')

const appName = process.env.APP_NAME || 'AI Chat TH'
const appPackage = process.env.APP_PACKAGE || 'com.localchat.th'
const minSdk = Number(process.env.MIN_SDK || 34)
const compileSdk = Number(process.env.COMPILE_SDK || 37)
const targetSdk = Number(process.env.TARGET_SDK || 37)

let src = fs.readFileSync(file, 'utf8')

function replaceIfPresent(from, to, label) {
    if (!src.includes(from)) {
        console.warn(`[WARN] Skip customize (${label}): target not found`)
        return
    }
    src = src.split(from).join(to)
}

replaceIfPresent("'com.Vali98.ChatterUIDev'", `'${appPackage}.dev'`, 'dev package')
replaceIfPresent("'com.Vali98.ChatterUI'", `'${appPackage}'`, 'prod package')
replaceIfPresent(
    "IS_DEV ? 'ChatterUI (DEV)' : 'ChatterUI'",
    `IS_DEV ? '${appName} (DEV)' : '${appName}'`,
    'app name'
)

if (!src.includes(`minSdkVersion: ${minSdk}`)) {
    replaceIfPresent(
        'largeHeap: true,',
        `largeHeap: true,\n                        minSdkVersion: ${minSdk},\n                        compileSdkVersion: ${compileSdk},\n                        targetSdkVersion: ${targetSdk},`,
        'build-properties android block'
    )
}

fs.writeFileSync(file, src, 'utf8')
console.log(
    `[OK] Patched ${file}: name=${appName} package=${appPackage} min=${minSdk} compile=${compileSdk} target=${targetSdk}`
)
