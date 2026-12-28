import { statSync, lstatSync, realpathSync } from 'node:fs'
import { spawn, execFile } from 'node:child_process'
import { win32 as path } from 'node:path'
import { computerAppPath } from './config.js'
import { promisify } from 'node:util'

export type ComputerApplication = { id: string; name: string; path?: string; packageId?: string; registered?: boolean; unavailable?: boolean; running?: boolean; enabled?: boolean }

const excluded = new Set(('cmd powershell powershell_ise pwsh conhost openconsole windowsterminal windowsterminalpreview wt wezterm-gui alacritty mintty bash wsl wslhost putty kitty tabby hyper node budingx codex code cursor windsurf consent credentialuibroker logonui winlogon taskmgr mmc applicationframehost startmenuexperiencehost shellexperiencehost searchhost securityhealthsystray securityhealthservice microsoftsecurityapp microsoft.windows.sechealthui rundll32 mshta wscript cscript regedit msiexec').split(' '))
excluded.add('code - insiders')
const excludedMac = new Set(('terminal iterm iterm2 wezterm kitty alacritty tabby hyper node budingx codex code cursor windsurf systemuiserver dock controlcenter notificationcenter peekaboo').split(' '))
excludedMac.add('code - insiders')

export function applicationBaseName(value: string): string {
  const base = value.split(/[\\/]/).at(-1) ?? ''
  return base.replace(/\.(?:exe|app)$/i, '').toLowerCase()
}

export function applicationPath(value: unknown, platform: NodeJS.Platform = process.platform) {
  if (platform === 'darwin') {
    let file = computerAppPath(value, 'darwin')
    if (!file) return
    if (process.platform === 'darwin') {
      try { file = realpathSync(file) } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return
      }
    }
    const base = applicationBaseName(file)
    if (excludedMac.has(base) || /^(?:unins|uninstall|setup|installer|update)(?:[0-9_-].*)?$/i.test(base)) return
    return file
  }
  let file = computerAppPath(value)
  if (!file || !/^[a-z]:\\/.test(file) || /[:*?"<>|]/.test(file.slice(2))) return
  if (process.platform === 'win32') {
    try {
      for (let current = file;; current = path.dirname(current)) {
        if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) return
        if (current === path.dirname(current)) break
      }
      file = realpathSync.native(file).toLowerCase()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return
    }
  }
  const base = path.basename(file, '.exe')
  if (excluded.has(base) || /^(?:unins|uninstall|setup|installer|update)(?:[0-9_-].*)?$/.test(base)) return
  return file
}

export function localFileIdentity(value: string, platform: NodeJS.Platform = process.platform) {
  const file = applicationPath(value, platform)
  if (!file || (platform !== 'win32' && platform !== 'darwin')) return
  try {
    const stat = statSync(file, { bigint: true })
    if (stat.isFile() || (platform === 'darwin' && stat.isDirectory()))
      return [stat.dev, stat.ino, stat.size, stat.mtimeNs].join(':')
  } catch { return undefined }
}

export function matchesApplication(app: ComputerApplication, query: string, partial = false) {
  const file = applicationBaseName(app.path ?? '')
  const aliases: Record<string, string[]> = {
    weixin: ['微信', 'wechat'], wechat: ['微信', 'weixin'], notepad: ['记事本'],
    calculatorapp: ['计算器', 'calculator', 'calc'], chrome: ['谷歌浏览器'], msedge: ['edge']
  }
  const needle = query.trim().toLowerCase().replace(/\.(?:exe|app)$/, '')
  return !!needle && [file, app.name.toLowerCase(), ...(aliases[file] ?? [])]
    .some(name => partial ? name.includes(needle) : name === needle)
}

export async function launchRegisteredApplication(app: ComputerApplication) {
  const file = applicationPath(app.path)
  if (!file || !app.registered || process.platform !== 'win32') throw new Error('没有可验证的应用启动入口')
  const id = app.packageId
  if (id && !/^[\w.-]+![\w.-]+$/.test(id)) throw new Error('应用标识无效')
  const command = id ? path.join(process.env.SystemRoot!, 'explorer.exe') : file
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, id ? ['shell:AppsFolder\\' + id] : [], {
      cwd: path.dirname(command), stdio: 'ignore', shell: false, detached: true,
      env: Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(?:SystemRoot|WINDIR|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ProgramFiles(?:\(x86\))?|CommonProgramFiles|USERNAME|USERDOMAIN|HOMEDRIVE|HOMEPATH|SystemDrive|ComSpec|PUBLIC)$/i.test(key)))
    })
    child.once('error', reject)
    child.once('spawn', () => { child.unref(); resolve() })
  })
}

const run = promisify(execFile)
const inventoryLimit = 512
const script = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$WarningPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$env:PSModulePath = [IO.Path]::Combine($PSHOME, 'Modules')
Import-Module -Name ([IO.Path]::Combine($PSHOME, 'Modules\StartLayout\StartLayout.psd1'))
$ErrorActionPreference = 'SilentlyContinue'
$apps = [Collections.Generic.List[object]]::new()
function Add-Entry($name,$file,$packageId) {
  if ($file -match '^[a-z]:\\.*\.exe$' -and [IO.File]::Exists($file)) {
    $apps.Add(@{Name=$name;AppID=$file;PackageId=$packageId})
  }
}
$names = @{}
StartLayout\Get-StartApps | ForEach-Object { $names[$_.AppID] = $_.Name }
Get-AppxPackage | Where-Object { !$_.IsFramework -and $_.InstallLocation } | ForEach-Object {
  $pkg = $_
  $manifest = $null
  $manifest = [xml]([IO.File]::ReadAllText([IO.Path]::Combine($pkg.InstallLocation,'AppxManifest.xml')))
  foreach ($entry in $manifest.Package.Applications.Application) {
    $id = $pkg.PackageFamilyName + '!' + $entry.Id
    if ($names[$id] -and $entry.Executable) {
      Add-Entry $names[$id] ([IO.Path]::Combine($pkg.InstallLocation,$entry.Executable)) $id
    }
  }
}
$shell = New-Object -ComObject Shell.Application
foreach ($item in $shell.Namespace('shell:AppsFolder').Items()) {
  Add-Entry $item.Name ($item.ExtendedProperty('System.Link.TargetParsingPath')) $null
}
$links = New-Object -ComObject WScript.Shell
foreach ($folder in 'Programs','CommonPrograms') {
  Get-ChildItem -LiteralPath ([Environment]::GetFolderPath($folder)) -Recurse -File -Filter '*.lnk' | ForEach-Object {
    $link = $links.CreateShortcut($_.FullName)
    if (!$link.Arguments) { Add-Entry $_.BaseName $link.TargetPath $null }
  }
}
foreach ($root in 'HKCU:\Software','HKLM:\Software','HKLM:\Software\WOW6432Node') {
  Get-ChildItem -LiteralPath ($root + '\Microsoft\Windows\CurrentVersion\App Paths') | ForEach-Object {
    $file = [string]$_.GetValue('')
    Add-Entry ([IO.Path]::GetFileNameWithoutExtension($_.PSChildName)) ($file.Trim('"')) $null
  }
}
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
      windowsHide: true, timeout: 12_000, maxBuffer: 512 * 1024, encoding: 'utf8'
    })
    const rows: unknown = JSON.parse(stdout)
    if (!Array.isArray(rows)) return []
    const applications = new Map<string, ComputerApplication>()
    for (const row of rows.slice(0, inventoryLimit)) {
      const id = applicationPath(field(row?.AppID))
      const name = field(row?.Name)
      if (!id || !name) continue
      const key = id.toLowerCase()
      if (!applications.has(key)) applications.set(key, { id, name, path: id, registered: true, ...(field(row.PackageId) ? { packageId: field(row.PackageId) } : {}) })
    }
    return [...applications.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  } catch {
    return []
  }
}
