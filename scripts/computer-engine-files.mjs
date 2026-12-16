import { readFileSync } from 'node:fs'

const provenance = JSON.parse(readFileSync(new URL('../src/computer/engine/sources.json', import.meta.url), 'utf8'))
export const engineSources = [
  ...Object.keys(provenance.gitBlobs).filter(name => name !== 'scripts/build-native.ps1'),
  'package.json', 'sources.json', 'PROVENANCE.md', 'MPL-2.0.txt'
]
export const helpers = ['native', 'ocr', 'clipboard', 'takeover']
export const nativeFiles = ['manifest.json', ...helpers.map(name => 'wcu-' + name + '-netfx.dll')]
export const engineFiles = [...engineSources, ...nativeFiles.map(name => 'scripts/native/' + name)]
