import { readFileSync } from 'node:fs'

const provenance = JSON.parse(readFileSync(new URL('../src/computer/engine/sources.json', import.meta.url), 'utf8'))
export const engineSources = [
  ...Object.keys(provenance.gitBlobs).filter(name => name !== 'scripts/build-native.ps1'),
  'package.json', 'sources.json', 'PROVENANCE.md', 'MPL-2.0.txt'
]
export const helpers = ['native', 'ocr', 'clipboard', 'takeover']
export const nativeFiles = ['manifest.json', ...helpers.map(name => 'wcu-' + name + '-netfx.dll')]
export const engineFiles = [...engineSources, ...nativeFiles.map(name => 'scripts/native/' + name)]

// macOS 私有 helper 与来源/许可文本。源码在仓库 src/computer/macos/engine，发布包携带
// 本仓 CI 由该源码编译的二进制及相应许可声明。
export const macHelperName = 'budingx-computer-helper'
export const macEngineDocs = ['LICENSE', 'PROVENANCE.md', 'THIRD_PARTY.md', 'sources.json']
export const macComputerHelperFiles = Object.freeze([
  ...macEngineDocs.map(name => 'dist/computer/macos/' + name),
  'dist/computer/macos/' + macHelperName
])
