// Screen-class end-to-end regressions (pseudo-TTY harness).
// These are the bugs that previously required a human to launch the TUI and
// send a screenshot: first-screen content/wording/geometry, model name shown
// after configuration and after /models, ASCII fallback, streaming CJK frames,
// interrupt/queue/exit visibility, resize reflow.
// Evidence layer: in-process real Ink + real Session; provider is an async-gen
// fixture (UI-flow layer). Provider wire contract lives in provider tests.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import stringWidth from 'string-width'
import { mountTty, frameWidths } from './helpers/mount-tty.mjs'
import { agentFixture } from './helpers/agent-fixture.mjs'
import { rmSync } from 'node:fs'
import { createProfile } from '../dist/storage/profiles.js'
import { terminalTitle } from '../dist/tui/render/header.js'

const pause = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms))

function gatedStream(chunks) {
  let release
  const gate = new Promise((resolve) => (release = resolve))
  return {
    release,
    provider: {
      async *stream() {
        for (const chunk of chunks) {
          if (chunk === '@gate') await gate
          else yield chunk
        }
      }
    }
  }
}

const done = { type: 'message_completed', finishReason: 'stop' }

test('window title updates do not replace the latest visible terminal frame', async (t) => {
  const ui = await mountTty(t, {
    provider: { async *stream() { yield done } },
    fullScreen: true
  })
  const before = ui.last()
  assert.ok(before)
  const title = terminalTitle('工具回合 · 缓存审计', false)
  ui.stdout.write(title)
  assert.ok(ui.raw().includes(title))
  assert.equal(ui.last(), before)
})

test('cache footer clears when the latest completed request has no usage', async (t) => {
  let requests = 0
  const ui = await mountTty(t, {
    config: { model: 'fixture' },
    provider: {
      async *stream() {
        requests++
        yield { type: 'text_delta', text: requests === 1 ? 'first answer' : 'second answer' }
        yield requests === 1 ? { ...done, usage: { inputTokens: 100, cacheReadTokens: 900 } } : done
      }
    }
  })
  await ui.send('first\r')
  await ui.waitFor((frame) => /缓存命中 90\.00%|Cache hit 90\.00%/.test(frame))
  await ui.send('second\r')
  await ui.waitFor((frame) => frame.includes('second answer') && !/缓存命中|Cache hit/.test(frame))
})

test('S1 未配置首屏：中文欢迎框、几何不越界、配置引导、无密钥痕迹', async (t) => {
  const ui = await mountTty(t, {
    provider: {
      async *stream() {
        yield done
      }
    }
  })
  const frame = ui.last()
  assert.match(frame, /欢迎使用 budingx/)
  assert.match(frame, /快速上手/)
  assert.match(frame, /模型：未配置/)
  assert.match(frame, /尚未配置 · 运行 \/models/)
  assert.match(frame, /╭/)
  assert.match(frame, /╯/)
  assert.ok(frameWidths(frame, stringWidth).every((wd) => wd <= 100))
  assert.ok(!ui.raw().includes('sk-'))
})

test('S2 配置完成后精简横幅显示真实模型名与端点主机', async (t) => {
  const ui = await mountTty(t, {
    provider: {
      async *stream() {
        yield done
      }
    },
    config: {
      model: 'model-x',
      apiKey: 'fixture-key',
      baseUrl: 'https://api.example.test/v1'
    }
  })
  const frame = ui.last()
  assert.match(frame, /model-x · api\.example\.test/)
  assert.match(frame, /budingx v0\.1\.1/)
  assert.ok(!frame.includes('╭'), '配置后不应再显示欢迎框')
})

test('S3 /models 切换后首屏模型行即时更新', async (t) => {
  const ui = await mountTty(t, {
    provider: {
      async *stream() {
        yield done
      }
    },
    config: {
      model: 'm-one',
      apiKey: 'fixture-key',
      baseUrl: 'https://api.example.test/v1'
    }
  })
  const stored = ui.configStore.load()
  const second = createProfile({
    label: 'two',
    baseUrl: 'https://api.example.test/v1',
    model: 'm-two'
  })
  stored.models.push(second)
  ui.configStore.save(stored)
  await ui.send('/models\r')
  await ui.send('\r')
  await ui.waitFor((frame) => /m-two · api\.example\.test/.test(frame))
})

test('S4 老终端 ASCII 兜底：整帧纯 ASCII 且含 ASCII 吉祥物', async (t) => {
  const ui = await mountTty(t, {
    provider: {
      async *stream() {
        yield done
      }
    },
    strategy: 'ascii'
  })
  const frame = ui.last()
  assert.ok(/^[\x20-\x7e\n]*$/.test(frame), 'ASCII 兜底帧不得含 Unicode 框线/块字符/中文')
  assert.match(frame, /\( o\.o \)/)
  assert.match(frame, /Welcome to budingx/)
})

test('S5 流式中文增量渲染与状态行迁移', async (t) => {
  const { release, provider } = gatedStream([
    { type: 'text_delta', text: '你好' },
    '@gate',
    { type: 'text_delta', text: '，世界' },
    done
  ])
  const ui = await mountTty(t, {
    provider,
    config: { model: 'm', apiKey: 'k', baseUrl: 'https://api.example.test/v1' }
  })
  ui.session.submit('hi')
  await ui.waitFor((frame) => frame.includes('你好') && /正在思考/.test(frame))
  release()
  await ui.waitFor((frame) => frame.includes('你好，世界') && !ui.session.isBusy)
  assert.ok(
    ui.frames().some((frame) => frame.includes('你好') && !frame.includes('你好，世界')),
    '必须存在只含部分增量的中间帧'
  )
})

test('S6 执行中 Esc：打断提示可见、部分输出保留、会话回到空闲', async (t) => {
  const { release, provider } = gatedStream([
    { type: 'text_delta', text: '部分输出' },
    '@gate',
    done
  ])
  const ui = await mountTty(t, {
    provider,
    config: { model: 'm', apiKey: 'k', baseUrl: 'https://api.example.test/v1' }
  })
  ui.session.submit('hi')
  await ui.waitFor((frame) => /正在思考/.test(frame))
  await ui.send('\x1b')
  await ui.waitFor((frame) => /已请求打断|取消中/.test(frame))
  release()
  await ui.waitFor(() => !ui.session.isBusy)
  assert.match(ui.last(), /部分输出/)
})

test('S7 忙时追加输入：排队指示可见且回合结束后自动注入', async (t) => {
  let turns = 0
  let release
  const gate = new Promise((resolve) => (release = resolve))
  const ui = await mountTty(t, {
    provider: {
      async *stream() {
        turns++
        if (turns === 1) await gate
        yield { type: 'text_delta', text: turns === 1 ? 'one' : 'two' }
        yield done
      }
    },
    config: { model: 'm', apiKey: 'k', baseUrl: 'https://api.example.test/v1' }
  })
  ui.session.submit('first')
  await ui.waitFor((frame) => /正在思考/.test(frame))
  await ui.send('second\r')
  const queuedFrame = await ui.waitFor((frame) => /排队/.test(frame))
  assert.ok(queuedFrame.indexOf('排队') > queuedFrame.indexOf('\n>'))
  release()
  await ui.waitFor((frame) => frame.includes('two') && !/排队/.test(frame))
  assert.equal(turns, 2)
})

test('S8 空闲 Ctrl+C 单按提示、双按退出', async (t) => {
  const ui = await mountTty(t, {
    provider: {
      async *stream() {
        yield done
      }
    }
  })
  await ui.send('\x03')
  await ui.waitFor((frame) => /再按一次 Ctrl\+C 退出/.test(frame))
  assert.equal(ui.exitCalls.length, 0)
  await ui.send('\x03')
  await pause()
  assert.ok(ui.exitCalls.includes('app'))
})

test('S9 resize 到窄屏：欢迎框改紧凑且几何不越界', async (t) => {
  const ui = await mountTty(t, {
    provider: {
      async *stream() {
        yield done
      }
    }
  })
  await ui.resize(40)
  const frame = await ui.waitFor((f) => f.includes('欢迎使用 budingx'))
  assert.ok(frameWidths(frame, stringWidth).every((wd) => wd <= 40))
  assert.ok(!frame.includes('│ Tips'), '窄屏不应保留双栏分隔')
})

test('S10 clear 同时清除模型上下文和可见会话内容', async (t) => {
  const ui = await mountTty(t, {
    provider: {
      async *stream() {
        yield { type: 'text_delta', text: 'fixture-old-answer' }
        yield done
      }
    },
    config: { model: 'm', apiKey: 'fixture-key' }
  })
  await ui.send('hello\r')
  await ui.waitFor((frame) => frame.includes('fixture-old-answer') && !ui.session.isBusy)
  await ui.send('/clear\r')
  await ui.waitFor((frame) => frame.includes('会话已清空'))
  assert.equal(ui.session.history.length, 0)
  assert.doesNotMatch(ui.last(), /fixture-old-answer/)
})

test('S11 首屏品牌色保留 truecolor ANSI', async (t) => {
  const ui = await mountTty(t, {
    provider: {
      async *stream() {
        yield done
      }
    }
  })
  assert.ok(
    ui.raw().includes('38;2;175;135;255'),
    'brand purple must be emitted as truecolor'
  )
})
test('S12 完成后的长回答随宽度缩小和放大重排且不丢字', async (t) => {
  const text = 'abcdefghijklmnopqrstuvwxyz'.repeat(3)
  const ui = await mountTty(t, {
    provider: {
      async *stream() {
        yield { type: 'text_delta', text }
        yield done
      }
    },
    config: { model: 'm', apiKey: 'fixture-key' },
    columns: 100
  })
  await ui.send('hello\r')
  await ui.waitFor((frame) => frame.includes(text) && !ui.session.isBusy)
  await ui.resize(30)
  const narrow = ui.last()
  assert.ok(frameWidths(narrow, stringWidth).every((w) => w <= 30))
  assert.ok(!narrow.includes(text), 'narrow frame wraps answer')
  await ui.resize(100)
  await ui.waitFor((frame) => frame.includes(text))
})

test('full screen pins the prompt and mode hint through height and width resize', async (t) => {
  const fixture = agentFixture()
  t.after(() => rmSync(fixture.base, { recursive: true, force: true }))
  const ui = await mountTty(t, {
    fullScreen: true, rows: 24, columns: 60,
    provider: { async *stream() { yield done } },
    tools: fixture.tools,
    permissionPolicy: fixture.policy,
    commandOverrides: { permission: fixture.permission },
    config: { model: 'screen-fixture' }
  })
  const assertPinned = (frame, rows, columns) => {
    const lines = frame.split('\n')
    const inputRow = lines.findIndex((line) => line.startsWith('>'))
    assert.ok(inputRow >= rows - 5 && inputRow < rows, 'prompt should be near the bottom')
    assert.ok(frameWidths(frame, stringWidth).every((wd) => wd <= columns))
    assert.match(frame, /Shift\+Tab 切换/)
  }
  assertPinned(ui.last(), 24, 60)
  const ruleColors = [...ui.raw().matchAll(/\x1b\[([\d;]+)m(─{60})/g)].map(match => match[1])
  assert.deepEqual(ruleColors.slice(-2), ['38;2;175;135;255', '38;2;175;135;255'])
  assert.ok(ui.raw().includes('\x1b[?1049h'), 'enter alternate screen')
  await ui.send('\x1b[Z')
  await ui.waitFor((frame) => frame.includes('全自动'))
  await ui.resize(42, 18)
  assertPinned(ui.last(), 18, 42)
  assert.match(ui.last(), /全自动/)
  await ui.send('/exit')
  await ui.send('\r')
  await ui.waitFor(() => ui.raw().includes('\x1b[?1049l') && ui.raw().includes('\x1b[?1006l'))
  assert.deepEqual(ui.exitCalls, ['command', 'app'])
})

test('full-screen drag copies user and assistant cells without interrupting or editing the draft', async (t) => {
  const copied = []
  const ui = await mountTty(t, {
    fullScreen: true, rows: 24, columns: 62,
    config: { model: 'screen-fixture' },
    commandOverrides: { diagnostics: { copyToClipboard: text => { copied.push(text); return true } } },
    provider: { async *stream() {
      yield { type: 'text_delta', text: '**回答** ABC\n\nNext line' }
      yield done
    } }
  })
  await ui.send('问题 A')
  await ui.send('\r')
  await ui.waitFor(frame => frame.includes('Next line') && !ui.session.isBusy)
  await ui.send('draft')
  assert.ok(ui.raw().includes('\x1b[?1002h'))
  const row = label => ui.last().split('\n').findIndex(line => line.includes(label)) + 1
  const drag = async (start, end, y) => {
    assert.ok(y > 0)
    ui.stdin.write(`\x1b[<0;${start};${y}M\x1b[<32;${end};${y}M\x1b[<0;${end};${y}m`)
    await pause(100)
  }
  await drag(4, 7, row('问题 A'))
  assert.match(ui.raw(), /\x1b\[7m问题/)
  await ui.send('\x03')
  assert.deepEqual(copied, ['问题'])
  await drag(9, 2, row('回答 ABC'))
  await ui.send('\x03')
  assert.deepEqual(copied, ['问题', '回答 ABC'])
  const first = row('回答 ABC')
  const last = row('Next line')
  ui.stdin.write('\x1b[<0;2;')
  await pause(10)
  ui.stdin.write(`${first}M\x1b[<32;5;${last}M\x1b[<0;5;${last}m`)
  await pause(100)
  ui.stdin.write(`\x1b[<2;5;${last}M\x1b[<2;5;${last}m`)
  await pause(100)
  assert.equal(copied[2], '回答 ABC' + '\n'.repeat(last - first) + 'Next')
  await drag(2, 5, last)
  await ui.send('\x1b')
  ui.stdin.write(`\x1b[<2;5;${last}M`)
  await pause(60)
  assert.equal(copied.length, 3)
  assert.match(ui.last(), /> draft/)
  assert.deepEqual(ui.exitCalls, [])
})

test('copy from a scrolled streaming reply consumes Ctrl+C and lets the turn finish', async (t) => {
  const copied = []
  const { provider, release } = gatedStream([
    { type: 'text_delta', text: Array.from({ length: 45 }, (_, i) => 'line ' + i).join('\n') },
    '@gate', { type: 'text_delta', text: '\nfinished reply' }, done
  ])
  t.after(release)
  const ui = await mountTty(t, {
    fullScreen: true, rows: 24, columns: 62, provider, config: { model: 'screen-fixture' },
    commandOverrides: { diagnostics: { copyToClipboard: text => { copied.push(text); return true } } }
  })
  await ui.send('continue')
  await ui.send('\r')
  await ui.waitFor(frame => frame.includes('line 44'))
  await ui.send('\x1b[5~')
  const lines = ui.last().split('\n')
  const y = lines.findIndex(line => line.includes('line 2')) + 1
  assert.ok(y > 0)
  ui.stdin.write(`\x1b[<0;2;${y}M\x1b[<32;8;${y}M\x1b[<0;8;${y}m`)
  await pause(100)
  await ui.send('\x03')
  assert.deepEqual(copied, [lines[y - 1].trim()])
  assert.ok(ui.session.isBusy)
  release()
  await ui.send('\x1b[1;5F')
  await ui.waitFor(frame => frame.includes('finished reply') && !ui.session.isBusy)
})

test('full-screen scrollback can read older output while leaving the prompt visible', async (t) => {
  const ui = await mountTty(t, {
    fullScreen: true, rows: 22, columns: 60,
    config: { model: 'screen-fixture' },
    provider: { async *stream() {
      const rows = Array.from({ length: 50 }, (_, i) => 'Fixture transcript row ' + (i + 1))
      yield { type: 'text_delta', text: rows.join('\n') }
      yield done
    } }
  })
  await ui.send('hello')
  await ui.send('\r')
  await ui.waitFor((frame) => frame.includes('Fixture transcript row 50') && !ui.session.isBusy)
  assert.doesNotMatch(ui.last(), /Fixture transcript row 1\b/)
  assert.match(ui.last(), /─+ 回到顶部 · Ctrl\+Home/)
  assert.ok(ui.raw().includes('\x1b[?1006h'))
  await ui.send('draft')
  await ui.send('\x1b[1;5H')
  assert.match(ui.last(), /budingx v/)
  assert.match(ui.last(), /Fixture transcript row 1\b/)
  assert.match(ui.last(), /回到最新 · Ctrl\+End/)
  assert.doesNotMatch(ui.last(), /Ctrl\+Home/)
  assert.match(ui.last(), /> draft/)
  await ui.send('\x1b[1;5F')
  await ui.waitFor(frame => frame.includes('Fixture transcript row 50'))
  await ui.send('\x1b[1;5A')
  assert.match(ui.last(), /budingx v/)
  await ui.send('\x1b[1;5F')
  ui.stdin.write('\x1b[<64;5;')
  await pause(5)
  ui.stdin.write('8M'.concat('\x1b[<64;5;8M'.repeat(20)))
  await ui.waitFor((frame) => frame.includes('Fixture transcript row 1') && frame.includes('> draft'))
  assert.match(ui.last(), /budingx v/)
  ui.stdin.write('\x1b[<65;5;8M'.repeat(4))
  await ui.waitFor((frame) => !frame.includes('budingx v') && frame.includes('> draft'))
  assert.match(ui.last(), /回到顶部 · Ctrl\+Home.*回到最新 · Ctrl\+End/)
  await ui.resize(32, 22)
  assert.match(ui.last(), /Ctrl\+Home.*Ctrl\+End/)
  assert.ok(frameWidths(ui.last(), stringWidth).every(n => n <= 32))
  await ui.resize(60, 22)
  await ui.send('\x1b[1;5F')
  await ui.waitFor((frame) => frame.includes('Fixture transcript row 50') && frame.includes('> draft'))
  await ui.send('\x1b[5~')
  await ui.waitFor((frame) => frame.includes('Ctrl+End') && !frame.includes('Fixture transcript row 50'))
  assert.match(ui.last(), /^>/m)
  for (let i = 0; i < 5; i++) await ui.send('\x1b[6~')
  await ui.waitFor((frame) => frame.includes('Fixture transcript row 50'))
  assert.match(ui.last(), /^>/m)
})

test('session tab title describes the first substantive prompt and signals active work', async (t) => {
  const { release, provider } = gatedStream(['@gate', { type: 'text_delta', text: 'finished' }, done])
  const ui = await mountTty(t, { fullScreen: true, rows: 22, columns: 60, provider, config: { model: 'fixture' } })
  assert.ok(ui.raw().includes('\x1b]0;budingx\x07'))
  await ui.send('大模型能力对比')
  await ui.send('\r')
  const activeFrame = await ui.waitFor((frame) => frame.includes('● 正在思考'))
  assert.ok(activeFrame.indexOf('● 正在思考') < activeFrame.indexOf('\n>'))
  assert.ok(ui.raw().includes('\x1b]0;● 大模型能力对比 · budingx\x07'))
  release()
  await ui.waitFor(() => ui.raw().includes('\x1b]0;大模型能力对比 · budingx\x07'))
  assert.ok(ui.raw().includes('\x1b]0;大模型能力对比 · budingx\x07'))
  await ui.send('/clear')
  await ui.send('\r')
  await ui.waitFor((frame) => frame.includes('会话已清空'))
  assert.equal(ui.raw().match(/\x1b\]0;[^\x07]*\x07/g).at(-1), '\x1b]0;budingx\x07')
})

test('conversation shows question, elapsed time, completion and generated follow-up', async (t) => {
  const { release, provider } = gatedStream([
    { type: 'thinking_delta', text: 'fixture reasoning\nonly visible when expanded' },
    '@gate',
    { type: 'text_delta', text: '我是 budingx' },
    done
  ])
  const ui = await mountTty(t, {
    fullScreen: true,
    provider,
    config: { model: 'fixture' },
    // SP006 波次 G：输入框建议由模型生成，这里注入假生成器。
    suggestNextPrompt: async () => '再看看测试覆盖'
  })
  await ui.send('你是谁\r')
  await ui.waitFor((frame) => frame.includes('› 你是谁') && /正在思考/.test(frame) && /[1-9]\d* 秒/.test(frame))
  assert.match(ui.last(), /思考.*fixture reasoning/)
  assert.doesNotMatch(ui.last(), /only visible when expanded/)
  release()
  await ui.waitFor((frame) =>
    /已完成 · 用时 (?:\d+ 小时 )?(?:\d+ 分钟 )?[1-9]\d* 秒 · \d{2}:\d{2}/.test(frame) && frame.includes('Tab 填入')
  )
  assert.match(ui.last(), /› 你是谁[\s\S]*我是 budingx/)
  await ui.send('\t')
  assert.doesNotMatch(ui.last(), /only visible when expanded/)
  assert.match(ui.last(), /> 再看看测试覆盖/)
  assert.doesNotMatch(ui.last(), /Tab 填入/)
  assert.equal(ui.session.history.filter(m => m.role === 'user').length, 1)
})


test('assistant Markdown and user prompts have distinct transcript styles', async (t) => {
  const fixture = agentFixture({ mode: 'read_only' })
  t.after(() => rmSync(fixture.base, { recursive: true, force: true }))
  const ui = await mountTty(t, {
    fullScreen: true,
    provider: { async *stream() {
      yield { type: 'text_delta', text: '**编程助手**\n\n- 运行 `npm test`\n\n```txt\n**literal**\n```' }
      yield done
    } },
    commandOverrides: { permission: fixture.permission },
    config: { model: 'fixture' }
  })
  await ui.send('你是谁\r')
  await ui.waitFor((frame) => frame.includes('已完成'))
  assert.match(ui.last(), /› 你是谁/)
  assert.doesNotMatch(ui.last(), /你 ›|就绪|\*\*编程助手\*\*|`npm test`|```/)
  assert.match(ui.last(), /[•-] 运行 npm test/)
  assert.match(ui.last(), /\*\*literal\*\*/)
  await ui.resize(32, 24)
  assert.ok(frameWidths(ui.last(), stringWidth).every((w) => w <= 32))
  assert.match(ui.last(), /› 你是谁/)
  assert.match(ui.last(), /仅可查看 · Shift\+Tab/)
  assert.doesNotMatch(ui.last(), /就绪/)
  assert.match(ui.raw(), /\x1b\[[^m]*48;2;[^m]+m[^\r\n]*你是谁/)
  assert.match(ui.raw(), /\x1b\[2m(?:\x1b\[[0-9;]+m)*已完成/)
})


test('tool rows pulse, then show success and failure beside readable tool names', async (t) => {
  let finish
  const gate = new Promise((resolve) => { finish = resolve })
  t.after(() => finish())
  let finishArguments
  const argumentsGate = new Promise((resolve) => { finishArguments = resolve })
  t.after(() => finishArguments())
  let turns = 0
  const ui = await mountTty(t, {
    fullScreen: true,
    config: { model: 'fixture' },
    tools: [
      { name: 'Read', describe: () => 'read', execute: () => gate },
      { name: 'Find', describe: () => 'find', execute: async () => { throw new Error('Fixture failed') } }
    ],
    provider: { async *stream() {
      if (turns++ > 0) { yield done; return }
      yield { type: 'tool_call_delta', index: 0, callId: 'private-id-1', nameDelta: 'Read', argsDelta: '{"path":' }
      await argumentsGate
      yield { type: 'tool_call_delta', index: 0, argsDelta: '"notes.txt"}' }
      yield { type: 'tool_call_delta', index: 1, callId: 'private-id-2', nameDelta: 'Find', argsDelta: '{"pattern":"needle"}' }
      yield { type: 'message_completed', finishReason: 'tool_calls' }
    } }
  })
  await ui.send('run tools\r')
  await ui.waitFor((frame) => frame.includes('Read · 接收参数'))
  finishArguments()
  await ui.waitFor((frame) => frame.includes('Read(notes.txt)'))
  await ui.waitFor(() => /\x1b\[38;2;129;96;189m●/.test(ui.raw()))
  finish('Read 3 lines\nAdditional tool result')
  const final = await ui.waitFor((frame) => frame.includes('Fixture failed') && !ui.session.isBusy)
  assert.match(final, /Find\(needle\)/)
  assert.doesNotMatch(final, /private-id-[12]/)
  assert.match(ui.raw(), /\x1b\[38;2;98;201;129m●/)
  assert.match(ui.raw(), /\x1b\[38;2;255;107;107m●/)
  assert.doesNotMatch(final, /Additional tool result/)
  assert.match(final, /\d+\.\ds/)
  await ui.send('\x0f')
  await ui.waitFor((frame) => /转录视图/.test(frame) && !frame.includes('Additional tool result'))
  await ui.send('\x05')
  await ui.waitFor((frame) => frame.includes('Additional tool result'))
  await ui.send('\x0f')
  await ui.waitFor((frame) => !frame.includes('Additional tool result'))
})


test('virtual history keeps the old viewport while new messages arrive', async (t) => {
  let reply = 0
  const ui = await mountTty(t, {
    fullScreen: true, columns: 66, rows: 24,
    config: { model: 'fixture' },
    provider: { async *stream() {
      yield { type: 'text_delta', text: 'Rendered result ' + (++reply) }
      yield done
    } }
  })
  const submit = (text) => new Promise((resolve) => {
    const off = ui.session.on((event) => {
      if (event.type !== 'turn_finalized') return
      off()
      resolve()
    })
    ui.session.submit(text)
  })
  for (let i = 1; i <= 40; i++) await submit('Question ' + i)
  await ui.waitFor((frame) => frame.includes('Rendered result 40'))
  assert.doesNotMatch(ui.last(), /Question 1\b/)
  await ui.send('draft')
  ui.stdin.write('\x1b[<64;5;8M'.repeat(100))
  await ui.waitFor((frame) => /Question 1\b/.test(frame) && frame.includes('> draft'))
  await submit('Question 41')
  await ui.waitFor((frame) => /Question 1\b/.test(frame) && frame.includes('条新消息'))
  assert.doesNotMatch(ui.last(), /Rendered result 41/)
  await ui.send('\x1b[1;5F')
  await ui.waitFor((frame) => frame.includes('Rendered result 41') && frame.includes('> draft'))
  assert.doesNotMatch(ui.last(), /条新消息/)
})


test('Ctrl+R recalls input without sending, and transcript search finds a past response', async (t) => {
  let round = 0
  const ui = await mountTty(t, {
    fullScreen: true, rows: 22,
    provider: { async *stream() {
      const answer = round++ === 0 ? 'Early anchor response\n'.repeat(5) : 'Late transcript row\n'.repeat(32)
      yield { type: 'text_delta', text: answer }
      yield done
    } },
    config: { model: 'fixture' }
  })
  await ui.send('alpha question\r')
  await ui.waitFor((frame) => frame.includes('Early anchor') && !ui.session.isBusy)
  await ui.send('beta question\r')
  await ui.waitFor((frame) => frame.includes('Late transcript') && !ui.session.isBusy)
  await ui.send('\x12')
  await ui.send('alpha')
  await ui.waitFor((frame) => frame.includes('搜索输入历史') && frame.includes('alpha question'))
  await ui.send('\r')
  await ui.waitFor((frame) => frame.includes('> alpha question'))
  assert.equal(round, 2)
  await ui.send('\x0f')
  await ui.send('/')
  await ui.send('early anchor')
  await ui.waitFor((frame) => frame.includes('搜索会话') && frame.includes('Early anchor response'))
  await ui.send('\r')
  await ui.send('\x0f')
  await ui.waitFor((frame) => frame.includes('> alpha question') && frame.includes('Late transcript'))
  assert.equal(round, 2)
})


function tableBorders(frame) {
  return frame.split('\n').filter((line) => /^\s*[│|]/.test(line))
    .map((line) => Array.from(line.matchAll(/[│|]/g), ({ index }) => stringWidth(line.slice(0, index))))
}

test('assistant pipe-delimited Chinese table aligns while streaming and reflows on resize', async (t) => {
  const stream = gatedStream([
    { type: 'text_delta', text: '预算建议\n\n档位 | 大致价位 | 说明\n1TB PCIe 4.0 | 550–750 元 | 性能过剩\n2TB TLC | 900–1100 元 | ✅ 推荐优先购买。就近保修。' },
    '@gate',
    done
  ])
  t.after(stream.release)
  const ui = await mountTty(t, { fullScreen: true, columns: 86, rows: 38, strategy: 'pixel',
    provider: stream.provider, config: { model: 'fixture' } })
  await ui.send('对比预算\r')
  await ui.waitFor((frame) => frame.includes('2TB TLC'))
  assert.match(ui.last(), /┌─+┬─+┬─+┐/)
  assert.match(ui.last(), /│ 2TB TLC +│ 900–1100 元 +│ ✅ 推荐优先购买。就近保修。 +│/)
  stream.release()
  await ui.waitFor((frame) => frame.includes('已完成'))

  for (const columns of [43, 86]) {
    await ui.resize(columns, 38)
    const frame = ui.last()
    const borders = tableBorders(frame)
    assert.ok(borders.length >= 3)
    assert.ok(borders.every((row) => row.length === 4 && row.join() === borders[0].join()))
    assert.ok(frameWidths(frame, stringWidth).every((width) => width <= columns))
    assert.match(frame, /就近保修/)
  }

  await ui.resize(22, 38)
  assert.match(ui.last(), /档位：2TB TLC/)
  assert.match(ui.last(), /900–1100\s+元/)
  assert.match(ui.last(), /就近保修/)
  assert.ok(frameWidths(ui.last(), stringWidth).every((width) => width <= 22))
})

test('GFM table keeps numeric alignment and leaves fenced code and prose as text', async (t) => {
  const ui = await mountTty(t, {
    fullScreen: true, columns: 80, rows: 38, strategy: 'ascii', config: { model: 'fixture' },
    provider: { async *stream() {
      yield { type: 'text_delta', text: [
        '| Model | Count |',
        '| :--- | ---: |',
        '| **SSD** | 7 |',
        '| HDD | 120 |',
        '',
        'A | B is prose.',
        '',
        '~~~txt',
        '字面量竖线',
        '',
        'A | B | C',
        'D | E | F',
        'G | H | I',
        '~~~'
      ].join('\n') }
      yield done
    } }
  })
  await ui.send('Compare\r')
  const frame = await ui.waitFor((current) => current.includes('G | H | I'))
  assert.match(frame, /\+-+\+-+\+/)
  assert.match(frame, /\| SSD +\| {5}7 \|/)
  assert.match(frame, /\| HDD +\| {3}120 \|/)
  assert.match(frame, /A \| B is prose\./)
  assert.match(frame, /字面量竖线\n\s*\n\s*A \| B \| C/)
  assert.match(frame, /D \| E \| F/)
  assert.equal(tableBorders(frame).filter((row) => row.length === 3).length, 3)
})
