#!/usr/bin/env node
import './build-computer-engine.mjs'
// The legacy Windows-MCP helper is separate from the compiled desktop engine.
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const memory = join(root, 'src', 'tui', 'dist', 'memory')
mkdirSync(memory, { recursive: true })
copyFileSync(join(root, 'src', 'core', 'memory-notices.md'), join(memory, 'THIRD-PARTY-NOTICES.md'))
const cua = join(root, 'src', 'tui', 'dist', 'computer', 'dsh')
mkdirSync(cua, { recursive: true })
for (const file of ['api.js', 'LICENSE', 'PROVENANCE.md'])
  copyFileSync(join(root, 'src', 'computer', 'dsh', file), join(cua, file))
const source = join(root, 'src', 'computer', 'helper')
const target = join(root, 'src', 'tui', 'dist', 'computer', 'helper')

if (!existsSync(source)) {
  console.log('build-assets: 没有 computer helper 资源，跳过')
  process.exit(0)
}
mkdirSync(target, { recursive: true })
for (const file of readdirSync(source)) copyFileSync(join(source, file), join(target, file))
console.log(`build-assets: ${source} -> ${target}`)
