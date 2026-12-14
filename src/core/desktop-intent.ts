// Only direct user requests can enter the private desktop executor. Never use
// assistant replies, file/skill content, tool output or queued notifications.
export function requestsDesktop(text: string, matchesApp?: (text: string) => boolean, referencedRequest?: string): boolean {
  // Classify the requested action, not quoted content or a later prohibition.
  // The complete original instruction (including all constraints) goes to the model.
  const command = text.trim().split(/[\n：:“「『"]/u, 1)[0].split(/[，,。；;]\s*(?=不要|禁止|别发|不发送|只看)/u, 1)[0].trim()
  if (!command || command.startsWith('/')) return false
  if (/不要|不需要|禁止|别(?:发|用|打开|操作)|为什么|如何|怎么|能否|是否|可否|能不能|可以吗|[吗呢？?]$|教程|翻译|改写|润色|起草|草拟|文案|举例|解释|脚本|代码|调试|排查|分析|实现|失败|帮我写|刚才我|我刚才|已经|刚刚我|假如|如果|模拟|请问|^(?:why|how|can|could|what|don't|do not|explain|write a script)\b/i.test(command)) return false
  const action = /打开|切到|切换到|启动|点击|双击|输入|键入|填写|粘贴|搜索|查找|查看|操作|回复|发送|转发|发给|发一?条|发这|发刚才|发消息|发微信|发信息|发到|发个|发$|发出去|发出|截屏|截图|关闭|滚动|拖动|保存|\b(?:open|click|send|type|paste|fill|switch to|scroll|search)\b/i
  if (!action.test(command)) return false
  const desktop = /微信|企业微信|钉钉|飞书|记事本|计算器|桌面窗口|桌面应用|电脑屏幕|电脑桌面|操作电脑|用电脑|当前窗口|前台窗口|聊天窗口|computer\s*use|wechat|weixin|notepad|outlook|excel|powerpoint|windows 桌面|(?:打开|切到|在|用)\s*(?:word|qq)(?![a-z0-9])/i
  const directive = /^(?:(?:请|麻烦|帮我|帮忙|现在|直接|能帮我|你帮我|先|再|给我|继续|用|在|把|将|通过|给)\s*)|^(?:打开|启动|点击|切到|查看|发送|切换到|操作|关闭|搜索|输入|回复|转发)|^(?:please |open |click |send |type |switch to |use )/i
  if (!directive.test(command) && !/^(微信|记事本|钉钉|飞书|Excel|Outlook|WeChat)/i.test(command)) return false
  const knownApp = (value: string) => desktop.test(value) || !!matchesApp?.(value)
  return knownApp(command) || !!(referencedRequest && knownApp(referencedRequest))
}
