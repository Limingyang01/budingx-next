// 测试辅助进程：并发创建同名团队，返回 JSON 结果（T1-13）。
import { createTeamStore, isTeamError } from '../../../tui/dist/team/index.js'

const home = process.argv[2]
const name = process.argv[3]
const store = createTeamStore({ home })

try {
  const team = await store.createTeam({ name, leadSessionId: 'child-session', workspaceRoot: '/repo' })
  process.stdout.write(JSON.stringify({ ok: true, id: team.id }) + '\n')
} catch (error) {
  process.stdout.write(JSON.stringify({ ok: false, code: isTeamError(error) ? error.code : 'UNKNOWN', message: String(error) }) + '\n')
}
