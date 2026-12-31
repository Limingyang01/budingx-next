// Valid response for the scripted providers in the context budget regressions.
export function summaryFor(goal) {
  return `<summary>
## Goal
${goal}
## Constraints & Preferences
按原约束
## Progress
### Done
核对历史
### In Progress
继续处理
### Blocked
无
## Key Decisions
保留现有实现
## Next Steps
验证
## Critical Context
核对未完成调用
</summary>`
}

export const summaryReply = summaryFor('继续任务')
