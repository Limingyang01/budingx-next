#!/usr/bin/env node
// SP013 T1：把 Windows helper 资源复制进 dist，保证 npm 包内可用。
// 只复制源码资源，不生成可执行文件；缺少目录时跳过（例如尚未实现 helper 的提交）。
import { cpSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const source = join(root, 'src', 'computer', 'helper')
const target = join(root, 'src', 'tui', 'dist', 'computer', 'helper')

if (!existsSync(source)) {
  console.log('build-assets: 没有 computer helper 资源，跳过')
  process.exit(0)
}
mkdirSync(target, { recursive: true })
cpSync(source, target, { recursive: true })
console.log(`build-assets: ${source} -> ${target}`)
