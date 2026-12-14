import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { engineSources, helpers, nativeFiles } from './computer-engine-files.mjs'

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
