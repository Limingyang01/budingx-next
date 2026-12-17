// Scope can only subtract tools. It never sets browserTask or grants access.
export type AutomationScope = 'browser' | 'desktop' | 'combined'

export function automationScope(request: string, previous?: AutomationScope): AutomationScope | undefined {
  const text = request.trim().toLowerCase().replace(/\s+/g, ' ')
  const browser = '(?:浏览器|浏览器工具|browser|broswer)'
  const desktop = '(?:桌面|电脑|computer(?: use)?|desktop)'
  const exclusive = (target: string) => new RegExp(
    '(?:仅限|只允许|只能|只|仅|纯) *(?:使用|用|通过|调用|允许)? *(?:the )?' + target +
    '|(?:only (?:use |using )?|(?:use|using) only )(?:the )?' + target +
    '|' + target + '(?:[ -]only|模式限定)'
  ).test(text)
  const withoutDesktop = /(?:不要|不得|禁止|不用|别)(?:使用|用|调用)? *(?:电脑|桌面|computer|shell|命令行|powershell)/.test(text)
  if (withoutDesktop && new RegExp(browser).test(text)) return 'browser'
  if (exclusive(browser)) return 'browser'
  if (exclusive(desktop)) return 'desktop'
  if (/(?:下载|导出|download|export)/.test(text) &&
      /(?:微信|文件传输助手|wechat|桌面应用|桌面查看)/.test(text)) return 'combined'
  if (previous && /^(?:我|现在|已经|已|好的?|请|那|再|\s)*(?:继续|重试|再试|登录|登陆|成功登录|完成登录|可以了|好了|已登录|continue\b|retry\b|logged in\b)/.test(text))
    return previous
}
