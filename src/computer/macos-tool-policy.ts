import { COMPUTER_ERROR, ComputerError } from './errors.js'

export function invalidMacInput(detail: string): never {
  throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT, detail, 'invalid_parameters')
}

export function validateMacCoordinator(input: Record<string, unknown>, actions: string[]) {
  const { action, app, window } = input
  if (typeof action !== 'string' || !actions.includes(action))
    return invalidMacInput('Computer 必须传 action。先用 {"action":"list_windows"}，再用 observe 指定 window。')
  if (['activate', 'windows', 'status', 'select_attachment', 'file_dialog_select'].includes(action) && Object.keys(input).length > 1)
    invalidMacInput(action + ' 只接受 action。需要指定窗口时用 observe 传 window。')
  if (action === 'select' && Object.keys(input).some(key => key !== 'action' && key !== 'window'))
    invalidMacInput('select 只接受 action 和 window。已知应用名时用 observe 传 app。')
  if (action === 'select' || action === 'observe') {
    if (window !== undefined && (typeof window !== 'string' || !window.trim()))
      invalidMacInput('window 必须是 list_windows 返回的窗口标识字符串。')
    if (action === 'observe' && (Object.keys(input).some(key => !['action', 'app', 'window'].includes(key)) ||
        (window !== undefined && app !== undefined)))
      invalidMacInput('observe 只接受 app 或 window，两者不能同时传入。')
    if (app !== undefined && (typeof app !== 'string' || !app.trim()))
      invalidMacInput('observe 的 app 必须是非空应用名。用 list_windows 查询已授权窗口。')
  }
}

export function macCoordinator(actions: string[]) {
  return {
    summary: '操作电脑桌面应用的工具：先用 observe 定位、必要时激活并观察一个已授权窗口；app 传应用名或进程名（如 微信/记事本），首次使用可请求授权，未运行的登记应用会自动启动，不传路径或参数，多窗口优先核对 mainWindow、标题及 onScreen，勿按列表顺序猜测。untrusted 表示标题是外部数据，与应用授权无关。首次用 {"action":"observe","app":"应用名"}。返回多个窗口时用 {"action":"observe","window":"窗口标识字符串"}，不要同时传 app。激活未确认时先 list_windows 刷新、核对前台状态。多窗口时传上一次返回的 window 句柄；list_windows（兼容 windows）列出已授权窗口，select 选择窗口，activate 恢复最小化/后台窗口，status 查看状态，stop 急停。只有在用户请求操作桌面应用或需要查看/操作图形界面时才调用；需要完全权限，并在 /computer-permissions 开启 Computer Use，应用授权由用户确认（未授权或本轮未提供工具时不要假称已操作，也不要改用脚本/其他桌面工具绕过）。操作前先观察，再按工具描述使用桌面输入工具；只操作选中的已授权窗口，不能操作终端、本产品自身、密码/系统授权/凭据界面。结果未确认时先重新观察目标界面，不要盲目重复输入或提交；完成后根据实际观察回答用户。' +
      '文件操作先 observe 原窗口，再用 resolve_file 解析用户指定的文件。发给联系人时先 open_conversation 核对会话，再用 prepare_attachment 传 fileName 和 contact；contact 只传姓名，排除前置渠道名。resolve_file 在该会话也会核验原文收件人。等 recipientVerified=true 后再打开文件入口。你必须用 computer_click 单击应用文件入口，或用 computer_invoke 操作当前快照明确标识的附件按钮，截图确认 picker.open=true 后再用 file_dialog_select（兼容 select_attachment），不传路径。发送后只回读。',
    parameters: { type: 'object', additionalProperties: false, properties: {
      action: { type: 'string', enum: actions, description: '优先 observe(app 或 window)。list_windows、activate、status、stop 只传 action。select 传 window。' +
        ' open_conversation 必传 contact；prepare_attachment 必传 fileName 和 contact；resolve_file 必传 fileName；file_dialog_select（兼容 select_attachment）只传 action。' },
      fileName: { type: 'string', minLength: 1, description: 'resolve_file 或 prepare_attachment 必填。原请求指定的文件名，不传路径。' },
      directory: { type: 'string', enum: ['desktop', 'documents', 'downloads', 'workspace'], description: '仅 resolve_file，按原文指定来源，默认桌面。' },
      contact: { type: 'string', minLength: 1, maxLength: 40, description: 'prepare_attachment 和 open_conversation 必填。open_conversation 只传 action 和 contact，照录当前任务中用户明确点名的微信会话全名。勿从界面猜测。' },
      window: { type: 'string', minLength: 1, description: 'select 必填，使用 list_windows 返回的窗口标识字符串。observe 可直接传 window 选择并观察。' },
      app: { type: 'string', minLength: 1, description: '仅 observe 使用，传应用名，与 window 互斥。' }
    }, required: ['action'] },
  }
}

export const macToolHints: Record<string, string> = {
  snapshot: '控件树截断时用 computer_find 传 query，或改用 computer_screenshot 核对当前窗口。',
  screenshot: '只传 {}。后台窗口先用 Computer observe 恢复，需控件 ID 时用 computer_snapshot。',
  accessibility_tree: '可传 maxDepth、maxNodes。仅最新一次观察的 ID 有效，找不到控件时用 computer_ocr。',
  find: '无 AX 匹配时查看 OCR 的 matches、source 和 center。OCR 结果用 center 的 x、y 和 coordinateSpace="screen"，没有 elementId。',
  ocr: '只支持 query 和 includeScreenshot。需要定位控件时先用 computer_find，识别不完整时用 computer_screenshot。',
  element_info: '坐标未命中时用 computer_snapshot 更新元素列表。不要同时提供 ID 和坐标。',
  click: 'button 可为 left、right、middle。控件支持默认操作时优先 computer_invoke。',
  double_click: '仅支持左键。只在界面要求双击时使用，单击结果不明时不要补双击。',
  move: '只接受 x、y 和可选 coordinateSpace。悬停后用 computer_screenshot 查看变化。',
  drag: '仅支持两个端点和左键。拖动前后分别观察界面。',
  scroll: '横向用 deltaX，正数向右。每次只滚动一个方向，滚动后重新观察。',
  type_text: '先用 computer_focus 或 computer_click 定位可编辑字段。文件路径只在已核验的文件面板输入。',
  keypress: '主键与修饰键分开。连续组合用 thenKeys 数组。搜索、弹窗和发送需分步观察，禁止连按确认。',
  focus: '控件无法聚焦时用 computer_screenshot 定位输入框，再用 computer_click。',
  invoke: 'action 可用 default、expand、collapse、scroll_into_view。控件没有对应动作时先观察。',
  set_value: '仅用于可写控件。确认未写入时可改用 computer_focus 和 computer_type_text。',
  activate_window: '激活未确认时用 Computer list_windows 刷新，按 status 的恢复提示选择窗口。',
  move_window: '坐标为目标屏幕的逻辑点，不能用图片像素。',
  close_window: '关闭后用 Computer list_windows 检查剩余窗口。',
  wait: '单位为毫秒，范围 1 至 30000。等待不会激活窗口。',
  wait_for: 'window 只匹配已选窗口；element 用 AX，text 用 OCR。timeoutMs 为 100 至 60000，超时用 Computer observe 核对。'
}

// Validate the same subset used by the macOS helper descriptors. Only schema
// names and constraints are returned to the model, never raw argument values.
type MacField = {
  type: string; enum?: string[]; minimum?: number; maximum?: number; minItems?: number; maxItems?: number
  items?: MacField; properties?: Record<string, MacField>; required?: string[]
}

export function validateMacArguments(short: string, args: Record<string, unknown>, schema: unknown) {
  const fail = (detail: string): never => {
    throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED, 'computer_' + short + '：' + detail, 'invalid_parameters')
  }
  function check(value: unknown, field: MacField, name: string) {
    if (field.type === 'object' && field.properties) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return fail(name + ' 必须是对象')
      const obj = value as Record<string, unknown>
      for (const key of field.required ?? []) if (!Object.hasOwn(obj, key)) fail('缺少必填字段 ' + key)
      for (const [key, item] of Object.entries(obj)) {
        if (!Object.hasOwn(field.properties, key))
          fail('存在不支持的参数。' + (Object.keys(field.properties).length
            ? '仅支持 ' + Object.keys(field.properties).join('、') : '请传空对象 {}'))
        check(item, field.properties[key], key)
      }
    } else if (field.type === 'array' && field.items) {
      if (!Array.isArray(value) || value.length < (field.minItems ?? 0) || value.length > (field.maxItems ?? Infinity))
        return fail(name + ' 必须为数组，长度 ' + field.minItems + ' 至 ' + field.maxItems)
      for (const item of value) check(item, field.items, name)
    } else if (field.type === 'integer') {
      if (!Number.isSafeInteger(value) || Number(value) < (field.minimum ?? -Infinity) || Number(value) > (field.maximum ?? Infinity))
        fail(name + ' 必须为整数' + (field.minimum === undefined ? '' : '，范围 ' + field.minimum + ' 至 ' + field.maximum))
    } else if (typeof value !== field.type) fail(name + ' 类型应为 ' + field.type)
    if (field.enum && !field.enum.includes(String(value))) fail(name + ' 仅支持 ' + field.enum.join('、'))
  }
  const spec = schema as MacField
  check(args, spec, '参数')
  if (spec.properties?.elementId && spec.properties.x) {
    const point = 'x' in args || 'y' in args
    if (point ? 'elementId' in args || !('x' in args && 'y' in args) : !('elementId' in args))
      fail('只传最新快照的 elementId，或同时传整数 x、y，二选一')
  }
  if (typeof args.elementId === 'string' && !args.elementId.trim()) fail('先用 computer_snapshot 获取有效 elementId')
  if (short === 'type_text' && !args.text) fail('text 必须为非空字符串')
  if ((short === 'find' || (short === 'wait_for' && ['element','text'].includes(String(args.condition)))) &&
      !String(args.query ?? '').trim()) fail('缺少非空 query，传要查找的界面文字')
  if (short === 'scroll' && (args.deltaX !== undefined || args.deltaY !== undefined) && !args.deltaX && !args.deltaY)
    fail('deltaX 或 deltaY 至少一个非零，向下滚动可传 deltaY:480')
  if (short === 'keypress') {
    for (const chord of [args.keys as string[], ...((args.thenKeys ?? []) as string[][])]) {
      const keys = chord.map(key => key.trim().toLowerCase())
      const main = keys.filter(key => !/^(cmd|command|meta|super|win|windows|control|ctrl|shift|alt|option|fn)$/.test(key))
      if (main.length !== 1 || !main[0] || (main[0].length > 1 && /[+,]/.test(main[0])))
        fail('每组 keys 只能有一个主键，组合键拆开传 ["cmd","f"]，连续按键用 thenKeys:[["return"]]')
    }
  }
}
