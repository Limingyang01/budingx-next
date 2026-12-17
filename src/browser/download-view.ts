import { spawn } from 'node:child_process'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { displayPath, displaySize } from './download-format.js'
import { availability } from './delivery.js'
import type { DownloadReceipt } from './native-download.js'
import { checkName } from './transfers.js'

export function downloadList(rows: DownloadReceipt[]) {
  if (!rows.length) return '当前浏览器会话还没有下载记录。'
  const lines = rows.map(row => {
    const id = row.id.slice(0, 8)
    const file = row.artifact
    if (row.state === 'pending') return id + ' · 等待导出'
    if (row.state !== 'completed' || !file) return id + ' · ' +
      (row.recoverable ? '交付失败，可重试保存' : row.state === 'timeout' ? '等待超时' : '未完成') +
      ' · ' + (row.code ?? row.state)
    const state = row.availability === 'missing' ? '已移除' : row.availability === 'changed' ? '已变化'
      : row.persistent ? '已保存' : '临时文件'
    return id + ' · ' + state + ' · ' + displayPath(basename(file.path)) + ' · ' + displaySize(file.bytes) +
      '\n  ' + displayPath(file.path)
  })
  return ['下载记录（最新在前）', ...lines,
    '打开文件 /browser openFile <编号>    打开文件夹 /browser reveal <编号>'].join('\n')
}

function launch(path: string) {
  const executable = process.platform === 'win32'
    ? join(process.env.SystemRoot ?? 'C:\\Windows', 'explorer.exe')
    : process.platform === 'darwin' ? '/usr/bin/open' : '/usr/bin/xdg-open'
  return new Promise<void>((resolve, reject) => {
    const child = spawn(executable, [path], { shell: false, stdio: 'ignore', windowsHide: true })
    child.once('error', reject)
    child.once('spawn', () => { child.unref(); resolve() })
  })
}

// Local terminal only. Never accept a path from a model, page, or command argument.
export async function openPublished(rows: DownloadReceipt[], id: string, folder: boolean,
  allowed: () => boolean, open = launch) {
  const matches = id ? rows.filter(row => row.id.startsWith(id)) : rows.slice(0, 1)
  const row = matches[0]
  const file = row?.artifact
  if ((id && !/^[0-9a-f-]{8,36}$/i.test(id)) || matches.length !== 1 || !row?.persistent ||
      row.state !== 'completed' || !file || !isAbsolute(file.path) || displayPath(file.path) !== file.path)
    return '请先用 /browser downloads 查看已保存文件并指定唯一编号。'
  if (!allowed() || await availability(file) !== 'available' || !allowed())
    return '文件已变化、被移除或权限失效，未打开。'
  checkName(basename(file.path), 'DOWNLOAD')
  const target = folder ? dirname(file.path) : file.path
  await open(target)
  return '已请求系统打开 ' + target
}
