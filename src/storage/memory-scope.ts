import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

// MIT, Copyright (c) 2026 Jay Zeng. Adapted from jayzeng/pi-memory
// 39e6b998a2279c8fad4a2c6c64e26828c1d6023e, index.ts:93-99,128-135.
// Keep local calendar semantics, accept the store's clock and validate
// explicit dates before using them as directory names.
function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function localDateStr(d: Date): string {
  if (!Number.isFinite(d.getTime())) throw new Error('invalid memory date')
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

export function isValidDailyDate(date: string): boolean {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false
  const [year, month, day] = date.split('-').map(Number)
  const parsed = new Date(Date.UTC(year, month - 1, day))
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day
}

function pointer(file: string): string {
  const info = lstatSync(file)
  if (!info.isFile() || info.size > 8192) throw new Error('invalid Git directory pointer')
  const value = readFileSync(file, 'utf8').trim()
  if (!value || /[\r\n\0]/.test(value)) throw new Error('invalid Git directory pointer')
  return value
}

// A project-controlled .git file is only a hint. Require the other end of
// the link to authorize this exact checkout, and require the administrative
// directory to actually live in the common repository's worktrees directory.
function linkedCommon(tree: string, marker: string): string | undefined {
  const target = /^gitdir:\s+(.+)$/.exec(pointer(marker))
  if (!target) return undefined
  const admin = realpathSync.native(resolve(tree, target[1]))
  if (!lstatSync(admin).isDirectory() || !lstatSync(join(admin, 'HEAD')).isFile()) return undefined
  const common = realpathSync.native(resolve(admin, pointer(join(admin, 'commondir'))))
  const worktrees = join(common, 'worktrees')
  if (relative(worktrees, dirname(admin)) !== '' || !lstatSync(worktrees).isDirectory()) return undefined
  if (!lstatSync(join(common, 'HEAD')).isFile() || !lstatSync(join(common, 'objects')).isDirectory()) return undefined
  const backlink = resolve(admin, pointer(join(admin, 'gitdir')))
  if (!lstatSync(backlink).isFile() || relative(marker, realpathSync.native(backlink)) !== '') return undefined
  return common
}

// Read only Git's directory markers. A nested repository wins over its parent.
// Never derive a shared identity from the remote or an ambient GIT_DIR.
export function gitRoots(project: string, home?: string): { tree: string; common: string } {
  const fallback = { tree: project, common: project }
  try {
    let tree = realpathSync.native(project)
    const boundary = home && lstatSync(home, { throwIfNoEntry: false }) ? realpathSync.native(home) : undefined
    for (;;) {
      const marker = join(tree, '.git')
      const stat = lstatSync(marker, { throwIfNoEntry: false })
      if (stat) {
        if (stat.isDirectory()) {
          if (!lstatSync(join(marker, 'HEAD')).isFile() || !lstatSync(join(marker, 'objects')).isDirectory()) return fallback
          return { tree, common: marker }
        }
        if (!stat.isFile()) return fallback
        const common = linkedCommon(tree, marker)
        return common ? { tree, common } : fallback
      }
      const parent = dirname(tree)
      if (parent === tree || tree === boundary) return fallback
      tree = parent
    }
  } catch {
    return fallback
  }
}
