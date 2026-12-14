import { createHash } from 'node:crypto'
import { existsSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { dataRoot } from '../storage/paths.js'
import { writePrivateFile } from '../storage/private-file.js'
import { COMPUTER_ERROR, ComputerError } from './errors.js'

// Only the holder of the desktop writer lock can change this marker. Its presence
// (even if the file was torn on crash) blocks every write across tasks/backends.
export class DesktopActionState {
  private readonly marker: string
  constructor(home?: string) {
    this.marker = join(dataRoot(home), 'computer', 'unconfirmed.json')
  }
  get unresolved() { return existsSync(this.marker) }

  requireClear() {
    if (this.unresolved) throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT,
      '操作结果未知，请重新观察并由用户核对。停止任务后手动输入 /computer resolve applied 或 /computer resolve not-applied')
  }

  begin(operation: string, key: string) {
    this.requireClear()
    writePrivateFile(this.marker, JSON.stringify({ operation, key: actionKey(key), time: Date.now() }))
  }

  finish() { unlinkSync(this.marker) }
}

export function actionKey(key: string) {
  return createHash('sha256').update(key).digest('hex')
}
