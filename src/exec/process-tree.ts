import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process'

/** 终止整棵进程树：Windows taskkill /T /F，POSIX 进程组 SIGKILL；均带 child.kill 兜底。 */
export function terminateProcessTree(
  child: ChildProcess,
  spawnFn: typeof nodeSpawn = nodeSpawn,
  platform: NodeJS.Platform = process.platform
): void {
  if (child.pid === undefined) return
  const fallback = () => {
    try {
      child.kill('SIGKILL')
    } catch {
      // 已退出
    }
  }
  if (platform === 'win32') {
    // 必须先让 taskkill 完成进程树枚举与终止，再兜底杀直接子进程；
    // 若先 child.kill 杀死父进程，taskkill 将无法定位孤儿子进程。
    try {
      const killer = spawnFn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
      killer.on('error', fallback)
      killer.on('close', fallback)
    } catch {
      fallback()
    }
    return
  }
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch {
    fallback()
  }
}
