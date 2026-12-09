import { execFile } from 'node:child_process'
import { win32 as path } from 'node:path'
import { promisify } from 'node:util'

export type ComputerApplication = { id: string; name: string }

const run = promisify(execFile)
const inventoryLimit = 512
const script = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$WarningPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$env:PSModulePath = [IO.Path]::Combine($PSHOME, 'Modules')
Import-Module -Name ([IO.Path]::Combine($PSHOME, 'Modules\StartLayout\StartLayout.psd1'))
$apps = @(StartLayout\Get-StartApps | Select-Object -First ${inventoryLimit} -Property AppID, Name)
[Console]::WriteLine((ConvertTo-Json -InputObject $apps -Compress))
`

function field(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 512 || /[\p{Cc}\p{Bidi_Control}]/u.test(value)) return undefined
  return value.trim() || undefined
}

/** Start menu metadata for the permissions panel. An application ID is not an input authorization. */
export async function listComputerApplications(): Promise<ComputerApplication[]> {
  if (process.platform !== 'win32') return []
  const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
  if (!/^[A-Z]:[\\/]/i.test(systemRoot)) return []
  const powershell = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  try {
    const { stdout } = await run(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true, timeout: 5_000, maxBuffer: 512 * 1024, encoding: 'utf8'
    })
    const rows: unknown = JSON.parse(stdout)
    if (!Array.isArray(rows)) return []
    const applications = new Map<string, ComputerApplication>()
    for (const row of rows.slice(0, inventoryLimit)) {
      const id = field(row?.AppID)
      const name = field(row?.Name)
      if (!id || !name) continue
      const key = id.toLowerCase()
      if (!applications.has(key)) applications.set(key, { id, name })
    }
    return [...applications.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  } catch {
    return []
  }
}
