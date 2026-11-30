// 测试辅助进程：持有团队锁一段时间后释放（T1-12）。
import { acquireTeamLock } from '../../../tui/dist/team/index.js'

const directory = process.argv[2]
const holdMs = Number(process.argv[3] ?? '1000')

const handle = await acquireTeamLock(directory)
process.stdout.write('locked\n')
await new Promise((resolve) => setTimeout(resolve, holdMs))
handle.release()
