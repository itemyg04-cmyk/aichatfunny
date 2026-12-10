// Patches ChatterUI's app.config.js before the Android build.
// Usage: node customize.mjs <path-to-app.config.js>
// Env: APP_NAME, APP_PACKAGE, MIN_SDK, COMPILE_SDK, TARGET_SDK
import fs from 'node:fs'

const file = process.argv[2]
if (!file) throw new Error('usage: node customize.mjs <app.config.js>')

const appName = process.env.APP_NAME || 'AI Chat TH'
const appPackage = process.env.APP_PACKAGE || 'com.localchat.th'
const minSdk = Number(process.env.MIN_SDK || 34) // S24 Ultra shipped with Android 14 (API 34)
const compileSdk = Number(process.env.COMPILE_SDK || 37) // Android 17
const targetSdk = Number(process.env.TARGET_SDK || 37)

let src = fs.readFileSync(file, 'utf8')

function replaceOnce(from, to, label) {
    if (!src.includes(from)) throw new Error(`patch target not found: ${label}`)
    src = src.split(from).join(to) // replace every occurrence of this exact text
}

// 1) package / bundle id (keeps the dev/prod split, both become your own id)
replaceOnce("'com.Vali98.ChatterUIDev'", `'${appPackage}.dev'`, 'dev package')
replaceOnce("'com.Vali98.ChatterUI'", `'${appPackage}'`, 'prod package')

// 2) app name shown on the home screen
replaceOnce("IS_DEV ? 'ChatterUI (DEV)' : 'ChatterUI'", `IS_DEV ? '${appName} (DEV)' : '${appName}'`, 'app name')

// 3) SDK levels through expo-build-properties
replaceOnce(
    'largeHeap: true,',
    `largeHeap: true,\n                        minSdkVersion: ${minSdk},\n                        compileSdkVersion: ${compileSdk},\n                        targetSdkVersion: ${targetSdk},`,
    'build-properties android block'
)

fs.writeFileSync(file, src)
console.log(`patched ${file}: name=${appName} package=${appPackage} min=${minSdk} compile=${compileSdk} target=${targetSdk}`)
