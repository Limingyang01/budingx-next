// macOS 应用清单：扫描常见应用目录并合并运行中的应用。仅 Node 读目录，不依赖上游。
import { existsSync, lstatSync, readdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { applicationPath, type ComputerApplication } from './application-inventory.js'

type RunningApplication = { name: string; bundleId?: string; path: string; pid?: number }

const scanRoots = [
  '/Applications',
  '/System/Applications',
  '/Applications/Utilities',
  '/System/Applications/Utilities',
  '~/Applications',
]

const maxDepth = 4

function scanDirectory(root: string, depth: number, found: Map<string, ComputerApplication>) {
  if (depth > maxDepth || !existsSync(root)) return
  let entries: string[]
  try { entries = readdirSync(root) } catch { return }
  for (const entry of entries) {
    if (entry.startsWith('.')) continue
    const path = join(root, entry)
    let stat
    try { stat = lstatSync(path) } catch { continue }
    if (stat.isSymbolicLink()) continue
    if (stat.isDirectory()) {
      if (entry.endsWith('.app')) {
        let resolved = path
        try { resolved = realpathSync(path) } catch { /* keep declared path */ }
        const normalized = applicationPath(resolved, 'darwin')
        if (!normalized) continue
        if (!found.has(normalized)) {
          found.set(normalized, {
            id: normalized,
            name: basename(resolved).replace(/\.app$/i, ''),
            path: normalized,
            registered: true,
          })
        }
        continue
      }
      scanDirectory(path, depth + 1, found)
    }
  }
}

export function listMacApplications(
  home: string = homedir(),
  running: RunningApplication[] = [],
  roots: string[] = scanRoots
): ComputerApplication[] {
  const found = new Map<string, ComputerApplication>()
  for (const root of roots) {
    const expanded = root.startsWith('~/') ? join(home, root.slice(2)) : root
    scanDirectory(expanded, 0, found)
  }
  const runningByPath = new Map<string, RunningApplication>()
  for (const app of running) {
    if (!app.path) continue
    const normalized = applicationPath(app.path, 'darwin')
    if (!normalized) continue
    runningByPath.set(normalized, app)
    if (!found.has(normalized)) {
      found.set(normalized, {
        id: normalized,
        name: app.name || basename(normalized).replace(/\.app$/i, ''),
        path: normalized,
        packageId: app.bundleId,
        registered: true,
        running: true,
      })
    }
  }
  for (const [path, app] of found) {
    const active = runningByPath.get(path)
    if (active) {
      found.set(path, {
        ...app,
        name: app.name || active.name,
        packageId: active.bundleId ?? app.packageId,
        running: true,
      })
    }
  }
  return [...found.values()].sort((left, right) => left.name.localeCompare(right.name))
}
