import { existsSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { appendPrivateLine, writePrivateFile } from '../storage/private-file.js'
import type { Screenshot } from './driver.js'

type State = 'pending' | 'observed' | 'done' | 'unknown' | 'rejected' | 'granted' | 'stopped'

export class ComputerJournal {
  private readonly directory: string

  constructor(private readonly root: string, id: string, private readonly retentionDays: number) {
    this.directory = join(root, id)
    this.prune()
  }

  write(step: number, operation: string, state: State, evidence?: string | {
    key: string; inputLength?: number; inputSha256?: string
  }) {
    appendPrivateLine(join(this.directory, 'journal.jsonl'), JSON.stringify({
      time: new Date().toISOString(), step, operation, state, ...(evidence ? { evidence } : {})
    }) + '\n')
  }

  screenshot(frame: Screenshot, sha256: string) {
    if (this.retentionDays === 0) return
    writePrivateFile(join(this.directory, frame.frameId + '.json'), JSON.stringify({
      mediaType: frame.mediaType, width: frame.width, height: frame.height, data: frame.data, sha256
    }))
  }

  private prune() {
    if (!existsSync(this.root)) return
    const cutoff = Date.now() - this.retentionDays * 86_400_000
    for (const entry of readdirSync(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[a-f0-9-]{36}$/.test(entry.name)) continue
      const directory = join(this.root, entry.name)
      for (const file of readdirSync(directory, { withFileTypes: true })) {
        if (!file.isFile() || !/^[a-f0-9-]{36}\.json$/.test(file.name)) continue
        const path = join(directory, file.name)
        try {
          if (statSync(path).mtimeMs <= cutoff) unlinkSync(path)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        }
      }
    }
  }
}
