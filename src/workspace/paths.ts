// Workspace path resolution and boundary checks (SP003 design §3.4).
// The workspace root is the real path of the process working directory.
// Every path that reaches a file tool is resolved here first: relative
// segments are normalised, the real path (symlinks and Windows junctions
// resolved) is compared against the root, and anything outside is refused
// before a single byte is read or written.
import { existsSync, realpathSync, statSync } from 'node:fs'
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep
} from 'node:path'
import { ERROR_CODES } from '../core/constants.js'

export class WorkspaceError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message)
    this.name = 'WorkspaceError'
  }
}

export type ResolvedPath = {
  /** Normalised absolute path (symlinks not resolved). */
  absolute: string
  /** Path relative to the workspace root, always with forward slashes. */
  relative: string
  /** Real path: symlinks and Windows junctions resolved. */
  real: string
  /** Whether the target exists on disk. */
  existed: boolean
  /** Whether the existing target is a directory. */
  isDirectory: boolean
  /** True when the path is outside the workspace root (full access only). */
  outside?: boolean
}

export type Workspace = {
  /** Real path of the workspace root. */
  root: string
  /** Resolve a user or model supplied path inside the workspace. */
  resolve(input: string): ResolvedPath
  /** Whether a real path is inside the workspace root. */
  isInside(realPath: string): boolean
  /** Real path of an existing path, or undefined when it does not exist. */
  realOf(target: string): string | undefined
}

const caseInsensitive = process.platform === 'win32'

/** Interpret Git Bash drive paths such as /c/project on native Windows. */
export function normalizeGitBashPath(path: string): string {
  return caseInsensitive ? path.replace(/^\/([a-z])(?=\/)/i, (_, drive: string) => `${drive.toUpperCase()}:`) : path
}

function comparable(target: string): string {
  const normalized = resolve(target)
  return caseInsensitive ? normalized.toLowerCase() : normalized
}

/** True when `target` is the root itself or a descendant of it. */
export function isInsideRoot(root: string, target: string): boolean {
  const rootKey = comparable(root)
  const targetKey = comparable(target)
  if (targetKey === rootKey) return true
  return targetKey.startsWith(rootKey.endsWith(sep) ? rootKey : rootKey + sep)
}

/** The real path of an existing path, or undefined when it does not exist. */
export function realPathOf(target: string): string | undefined {
  try {
    if (!existsSync(target)) return undefined
    return realpathSync.native(target)
  } catch {
    return undefined
  }
}

/** Resolve the existing ancestor even when the requested directory is not created yet. */
export function resolvePhysicalPath(target: string): string {
  let parent = resolve(target)
  const missing: string[] = []
  let real = realPathOf(parent)
  while (!real && parent !== dirname(parent)) {
    missing.unshift(basename(parent))
    parent = dirname(parent)
    real = realPathOf(parent)
  }
  return join(real ?? parent, ...missing)
}

export function createWorkspace(
  root: string,
  options: { allowOutside?: () => boolean } = {}
): Workspace {
  const rootReal = resolvePhysicalPath(root)

  const workspace: Workspace = {
    root: rootReal,
    realOf: realPathOf,
    isInside(realPath: string): boolean {
      return isInsideRoot(rootReal, realPath)
    },
    resolve(input: string): ResolvedPath {
      const raw = (input ?? '').trim()
      if (!raw) {
        throw new WorkspaceError(ERROR_CODES.workspaceNotFound, 'Path is empty')
      }
      const native = normalizeGitBashPath(raw)
      const absolute = isAbsolute(native) ? resolve(native) : resolve(rootReal, native)
      const existed = existsSync(absolute)
      let real: string
      let isDirectory = false
      if (existed) {
        real = realpathSync.native(absolute)
        try {
          isDirectory = statSync(real).isDirectory()
        } catch {
          isDirectory = false
        }
      } else {
        real = resolvePhysicalPath(absolute)
      }
      if (!workspace.isInside(real)) {
        // 全自动档位（完全权限）允许工作区外的目标；其余档位保持工作区边界。
        // 边界判定是动态的：模式可以在会话中切换（Shift+Tab）。
        if (!options.allowOutside?.()) {
          throw new WorkspaceError(
            ERROR_CODES.workspacePathOutside,
            `Path is outside the workspace: ${raw}`
          )
        }
        return {
          absolute,
          relative: relative(rootReal, real).split(sep).join('/'),
          real,
          existed,
          isDirectory,
          outside: true
        }
      }
      const relativePath = relative(rootReal, real)
      return {
        absolute,
        relative: relativePath.split(sep).join('/'),
        real,
        existed,
        isDirectory
      }
    }
  }
  return workspace
}
