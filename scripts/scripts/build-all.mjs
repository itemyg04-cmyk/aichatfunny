import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const upstreamDir = process.argv[2] || 'upstream'
const appConfigArg = process.argv[3] || path.join(upstreamDir, 'app.config.js')

function runNodeScript(scriptRel, args) {
    const scriptPath = path.resolve('scripts', scriptRel)
    if (!fs.existsSync(scriptPath)) {
        throw new Error(`Missing script: ${scriptPath}`)
    }
    console.log(`\n=== Running ${scriptRel} ===`)
    execFileSync(process.execPath, [scriptPath, ...args], {
        stdio: 'inherit',
        env: process.env,
    })
}

if (fs.existsSync(appConfigArg)) {
    runNodeScript('customize.mjs', [appConfigArg])
} else {
    console.warn(`[WARN] app.config.js not found at ${appConfigArg}, skipped customize.mjs`)
}

runNodeScript('apply-status.mjs', [upstreamDir])
runNodeScript('apply-autotune.mjs', [upstreamDir])

console.log('\n[DONE] All feature scripts applied cleanly to:', upstreamDir)
