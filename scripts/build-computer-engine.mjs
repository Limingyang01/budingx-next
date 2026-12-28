import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { engineSources, helpers, nativeFiles } from './computer-engine-files.mjs'
import { macEngineDocs, macHelperName } from './computer-engine-files.mjs'
import { buildMacHelper, macBuildPolicy, verifyMacArtifact } from './build-macos-helper.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const source = join(root, 'src/computer/engine')
const target = join(root, 'src/tui/dist/computer/engine')
const staging = join(root, 'artifacts/computer-engine')
const native = join(staging, 'scripts/native')
const buildInputs = ['package.json', ...engineSources.filter(name => name.startsWith('scripts/')), 'scripts/build-native.ps1']
const hash = data => createHash('sha256').update(data).digest('hex')
const fingerprint = hash(JSON.stringify(buildInputs.map(name => [name, hash(readFileSync(join(source, name)))])))

function copy(from, to, name) {
  mkdirSync(dirname(join(to, name)), { recursive: true })
  copyFileSync(join(from, name), join(to, name))
}

if (process.platform === 'win32') {
  for (const file of buildInputs) copy(source, staging, file)
  const script = join(staging, 'scripts/build-native.ps1')
  for (const args of [[], ['-Check']]) {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ...args],
      { stdio: 'inherit', env: Object.fromEntries(Object.entries(process.env)
        .filter(([key]) => key.toLowerCase() !== 'psmodulepath')) })
  }
  writeFileSync(join(native, 'inputs.sha256'), fingerprint)
}
for (const file of engineSources) copy(source, target, file)
if (existsSync(native)) {
  if (readFileSync(join(native, 'inputs.sha256'), 'utf8') !== fingerprint)
    throw new Error('Windows engine build inputs changed. Rebuild native helpers on Windows.')
  const manifest = JSON.parse(readFileSync(join(native, 'manifest.json'), 'utf8'))
  for (const name of helpers) {
    const file = 'wcu-' + name + '-netfx.dll'
    const entry = manifest.helpers[name]
    if (entry.file !== file || entry.sha256 !== hash(readFileSync(join(native, file))))
      throw new Error('Invalid Windows helper ' + file)
  }
  for (const file of nativeFiles) copy(native, join(target, 'scripts/native'), file)
} else {
  console.log('Non-Windows development build. Release packaging requires the Windows native artifact.')
}

// macOS helper：macOS 上由本仓源码构建；其他平台只复制 CI 产物并校验清单。
const macSource = join(root, 'src/computer/macos/engine')
const macStaging = join(root, 'artifacts/computer-engine-macos')
const macTarget = join(root, 'src/tui/dist/computer/macos')
for (const file of macEngineDocs) copy(macSource, macTarget, file)
const policy = macBuildPolicy()
if (process.platform === 'darwin' && !policy.skip) buildMacHelper(root)
const macBinary = join(macStaging, macHelperName)
if (policy.skip) {
  rmSync(join(macTarget, macHelperName), { force: true })
  console.warn('Skipping macOS helper: Computer Use unavailable on macOS in this development build.')
} else if (existsSync(macBinary)) {
  const manifest = verifyMacArtifact(root, policy.strict)
  if (process.env.BUDINGX_REQUIRE_MAC_HELPER === '1' && manifest.architectures?.join(' ') !== 'arm64 x86_64')
    throw Error('Release requires a universal macOS helper')
  copy(macStaging, macTarget, macHelperName)
  chmodSync(join(macTarget, macHelperName), 0o755)
} else {
  if (process.env.BUDINGX_REQUIRE_MAC_HELPER === '1') throw Error('Missing required macOS helper artifact')
  console.log('Non-macOS development build. Release packaging requires the macOS helper artifact.')
}
