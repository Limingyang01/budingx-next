#!/usr/bin/env node
// Regenerate src/computer/macos/engine/sources.json from the committed vendored source snapshot.
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const engine = join(root, 'src/computer/macos/engine')
const skip = new Set(['sources.json', '.build', '.swiftpm'])
const files = {}

function walk(dir) {
  for (const name of readdirSync(dir)) {
    if (skip.has(name)) continue
    const full = join(dir, name)
    const stat = statSync(full)
    if (stat.isDirectory()) walk(full)
    else if (stat.isFile()) {
      const rel = relative(engine, full).split(sep).join('/')
      files[rel] = createHash('sha256').update(readFileSync(full)).digest('hex')
    }
  }
}
walk(engine)

const manifest = {
  schemaVersion: 1,
  upstream: {
    repository: 'https://github.com/openclaw/Peekaboo',
    commit: '67080734f7e5b18527092e284fcdb2f8b013c0dd',
    release: 'v4.9.12',
    license: 'MIT',
    copyright: 'Copyright (c) 2025 Peter Steinberger',
    submodules: {
      AXorcist: 'https://github.com/openclaw/AXorcist @ 192906f44700948e29c3568d32c685c19516d190',
    },
    swiftDependencies: {
      'swift-algorithms': '1.2.1 @ 87e50f483c54e6efd60e885f7f5aa946cee68023',
      'swift-log': '1.17.2 @ c7413d967b97aae67c46452bf7645bdb7b200e8e',
    },
  },
  modifications: [
    'DialogService: select a single exact AXURL row when available, revalidate it before opening, and resolve nested navigation via the focused AXParent chain.',
    'SpaceUtilities.swift: log Space discovery failures to OSLog so stdout remains a framed helper channel.',
    'DialogService and FocusUtilities: prefer attached AXSheets, verify the retained editor against application or system focus, reuse exact paths before Return and report bounded picker phases.',
    'DialogService+FileDialogs.swift: require an existing selected file and retained owner checks before accepting a prepared attachment.',
    'BackgroundInputDriver.swift: use the existing exact-window single-click driver before dispatch when AX has no action on the foreground surface. Never retry a dispatched action.',
    'Lower the accurate-mode minimum text height for small labels and prefer supported Chinese and English recognition languages in ObservationOCRService.swift; preserve system defaults when Chinese is unavailable.',
    'Trimmed SwiftPM manifests to the production library targets required by the private helper; upstream tests, test support, CLI, App, AgentRuntime, Provider, MCP, Browser, daemon/Bridge and visualizer are excluded.',
    'Added Budingx original Helper/Sources/BudingxComputerHelper.swift, TaskOverlay.swift and Helper/Tests/ (not upstream source).',
    'Added Core/PeekabooAutomationKit/Sources/Utilities/BudingxDataPaths.swift and redirected snapshot/lane/file storage to BUDINGX_COMPUTER_DATA_DIR instead of ~/.peekaboo.',
    'Renamed ScreenCaptureKit coordination files under the temporary directory from boo.peekaboo to budingx.computer.',
    'Removed swift-algorithms RandomSample.swift because it requires swift-numerics and is unused by the helper.',
  ],
  files,
}
writeFileSync(join(engine, 'sources.json'), JSON.stringify(manifest, null, 2) + '\n')
console.log('wrote', Object.keys(files).length, 'file hashes')
