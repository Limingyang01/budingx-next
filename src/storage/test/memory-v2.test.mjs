import test from 'node:test'
import assert from 'node:assert/strict'
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  statSync, symlinkSync, writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { ProjectMemory } from '../../tui/dist/storage/project-memory.js'
import { MemoryFileLock } from '../../tui/dist/storage/memory-lock.js'

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'budingx-memory-v2-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const projectRoot = join(home, 'project')
  mkdirSync(projectRoot)
  let date = new Date(2026, 0, 1, 23, 58)
  const options = { home, projectRoot, sessionId: 's1', now: () => date.toISOString() }
  return {
    options,
    store: new ProjectMemory(options),
    advance: ms => { date = new Date(date.getTime() + ms) }
  }
}

function success(result) {
  assert.equal(result.ok, true, result.message)
  return result.entry
}

test('AC-13/32 index is a bounded excerpt, search returns ranked filtered topics with provenance', t => {
  const { store, advance } = fixture(t)
  const metadata = {
    tags: ['build'], references: ['docs/build.md'], source: 'correction', author: 'user',
    confidence: 0.95, reason: 'confirmed', sessionId: 's1', turnId: 't1'
  }
  const note = success(store.write('release', '中'.repeat(9000) + ' tailNeedle', metadata))
  advance(1000)
  success(store.write('other', 'release candidate'))
  assert.deepEqual(store.search('release', 5, { tags: ['BUILD'] }).map(e => e.id), [note.id])
  assert.equal(store.search('release', 5, { since: new Date(Date.parse(note.createdAt) + 1).toISOString() }).length, 1)
  assert.equal(store.search('release', 5, { until: note.createdAt }).length, 1)
  const [first] = store.search('release')
  assert.equal(first.id, note.id)
  assert.ok(first.score > 0 && first.matchReasons.includes('title'))
  for (const [key, value] of Object.entries(metadata)) assert.deepEqual(first[key], value)
  assert.ok(store.search('tailNeedle')[0].body.includes('tailNeedle'))
  assert.ok(Buffer.byteLength(JSON.stringify(store.search('release'))) < 8192)
  const snapshot = store.index()
  assert.equal(snapshot.entries.length, 2)
  assert.ok(snapshot.entries.find(e => e.id === note.id).body.length < 300)
  assert.ok(!readFileSync(store.path, 'utf8').includes('tailNeedle'))
  assert.ok(readdirSync(join(dirname(store.path), 'topics')).some(name => name.endsWith('.md')))
  assert.equal(store.read().entries[0].body, note.body)
})

test('multi-term search selects complete matches when available, otherwise preserves partial recall', t => {
  const { store } = fixture(t)
  success(store.write('Mercury preflight', 'first stage'))
  success(store.write('Mercury deploy', 'deploy on staging'))
  success(store.write('Mars preflight', 'second stage'))
  assert.deepEqual(store.search('Mercury staging').map(item => item.title), ['Mercury deploy'])
  assert.equal(store.search('preflight validation').length, 2)
  assert.deepEqual(store.search('Mars preflight').map(item => item.title), ['Mars preflight'])
})

test('uses local bilingual topic aliases with provenance for equivalent keyword queries', t => {
  const { store } = fixture(t)
  success(store.write('构建命令', 'run the standard local checks'))
  success(store.write('语言设置', '简体中文'))
  const match = store.search('build 命令')[0]
  assert.ok(match.matchReasons.includes('alias'))
  assert.equal(match.title, '构建命令')
  assert.equal(store.search('语种设置')[0].title, '语言设置')
  assert.equal(store.search('this_alias_is_not_defined').length, 0)
})

test('technical questions favor discriminating terms over English auxiliaries and support plural acronyms', t => {
  const { store } = fixture(t)
  const deployment = success(store.write('production', 'Deployed from the release branch.'))
  const jobs = success(store.write('builds', 'CI workers use GPUs on large builds.'))
  success(store.write('guidelines', 'We considered using our previous version.'))
  assert.deepEqual(store.search('Where is our production application deployed?').map(item => item.id), [deployment.id])
  assert.deepEqual(store.search('Which GPU are we using?').map(item => item.id), [jobs.id])
  assert.deepEqual(store.search('How do our CI/CD builds work?').map(item => item.id), [jobs.id])
  assert.deepEqual(store.search('What is our VPN provider?'), [])
})

test('sentence retrieval separates a shared project name from discriminating terms', t => {
  const { store } = fixture(t)
  const release = success(store.write('项目 Polaris', '版本发布前先验证数据迁移，保留版本号。'))
  const layout = success(store.write('Polaris', '导航图标和字体规范由设计团队维护。'))
  assert.deepEqual(store.search('Polaris 发布之前数据库迁移要怎么做？').map(item => item.id), [release.id])
  assert.deepEqual(store.search('导航图标要找谁维护？').map(item => item.id), [layout.id])
  assert.deepEqual(store.search('Polaris 支持哪些支付方式？'), [])
  assert.deepEqual(store.search('What are the holidays for the London office?'), [])
})

test('AC-14/34/37 supersession, conflict, expiry and purge cannot resurrect stale data', t => {
  const { store, advance } = fixture(t)
  const original = success(store.write('tool', 'old-value'))
  const current = success(store.write('tool', 'current-value', { supersedes: original.id }))
  assert.equal(store.search('old-value').length, 0)
  assert.deepEqual(store.index().entries.map(entry => entry.id), [current.id])
  assert.equal(success(store.remove(current.id)).status, 'deleted')
  const other = success(store.write('tool', 'replacement'))
  assert.equal(store.restore(current.id).code, 'memoryConflict')
  assert.equal(success(store.purge(current.id)).status, 'purged')
  assert.equal(store.restore(current.id).ok, false)
  assert.deepEqual(store.read().entries.map(entry => entry.id), [other.id])
  success(store.remove(other.id))
  advance(366 * 86400000)
  assert.equal(store.restore(other.id).ok, false)
})

test('AC-18 metadata credentials are refused before writing', t => {
  const { store } = fixture(t)
  assert.equal(store.write('safe', 'body', { references: ['Bearer abcdefghijkl'] }).code, 'memorySecretRejected')
  assert.equal(existsSync(store.path), false)
})

test('AC-16/35 global, repository fallback, worktree and local daily identities', t => {
  const { options, store, advance } = fixture(t)
  const second = { ...options, projectRoot: join(options.home, 'second') }
  const path = (scope, opts = options) => new ProjectMemory(opts, scope).path
  assert.equal(path('global'), path('global', second))
  assert.notEqual(path('repository'), path('repository', second))
  assert.equal(new Set(['global', 'repository', 'worktree', 'daily', 'session'].map(s => path(s)).concat(store.path)).size, 6)
  const daily = new ProjectMemory(options, 'daily')
  assert.match(daily.path, /2026-01-01/)
  success(daily.write('a', 'first'))
  success(daily.write('b', 'second'))
  assert.equal(daily.read().entries.length, 2)
  advance(180000)
  assert.match(daily.path, /2026-01-02/)
  assert.equal(daily.read().entries.length, 0)
})

function seed(store, text = 'legacy value') {
  mkdirSync(dirname(store.path), { recursive: true })
  const raw = '# Memory\n\n## original · prior\n- created: 2025-01-01T00:00:00.000Z\n- scope: project\n- source: migration\n\n' + text + '\n'
  writeFileSync(store.path, raw)
  return raw
}

function filesBelow(directory) {
  return readdirSync(directory, { recursive: true }).map(name => join(directory, name))
    .filter(path => statSync(path).isFile())
}

test('AC-19/36 legacy and archive migrate together only after successful publication', t => {
  const { options, store } = fixture(t)
  const raw = seed(store, 'x'.repeat(15000))
  const archive = store.path + '.deleted.json'
  const deleted = { ...store.read().entries[0], title: 'archived', id: 'old', body: 'note',
    updatedAt: options.now(), future: 'preserve' }
  writeFileSync(archive, JSON.stringify([deleted]))
  const failed = new ProjectMemory({ ...options, writeFile: () => { throw Error('fail') } })
  assert.equal(failed.write('next', 'hidden').code, 'memoryWriteFailed')
  assert.equal(readFileSync(store.path, 'utf8'), raw)
  assert.equal(readFileSync(archive, 'utf8'), JSON.stringify([deleted]))
  assert.ok(store.index().entries[0].body.length < 300)
  success(store.write('next', 'published'))
  assert.equal(store.read().entries[0].body.length, 15000)
  assert.equal(store.read().entries[0].source, 'migration')
  assert.equal(readFileSync(store.path + '.bak', 'utf8'), raw)
  assert.equal(success(store.restore('old')).future, 'preserve')
  assert.equal(store.read().entries.length, 3)
  success(store.purge('original'))
  for (const file of filesBelow(dirname(store.path))) {
    assert.ok(!readFileSync(file, 'utf8').includes('x'.repeat(150)), file)
  }
})

test('AC-36 damaged archives and topics block overwrites while the bounded index stays usable', t => {
  const { store } = fixture(t)
  seed(store)
  const archive = store.path + '.deleted.json'
  writeFileSync(archive, '[{"id":')
  assert.equal(store.remove('original').ok, false)
  assert.equal(readFileSync(archive, 'utf8'), '[{"id":')
  rmSync(archive)
  const entry = success(store.write('next', 'needle'))
  const index = readFileSync(store.path, 'utf8')
  const topic = filesBelow(join(dirname(store.path), 'topics')).find(p => readFileSync(p, 'utf8').includes('needle'))
  writeFileSync(topic, 'broken')
  assert.ok(store.index().entries.some(item => item.id === entry.id))
  assert.equal(store.read().corrupt, true)
  assert.equal(store.write('other', 'change').code, 'memoryCorrupt')
  assert.equal(readFileSync(store.path, 'utf8'), index)
  assert.equal(readFileSync(topic, 'utf8'), 'broken')
  writeFileSync(store.path, index.slice(0, -5))
  assert.equal(store.index().corrupt, true)
  assert.equal(store.write('other', 'change').code, 'memoryCorrupt')
})

test('AC-34 failed supersession, update metadata, archive restore and explicit expiry', t => {
  const { options, store, advance } = fixture(t)
  const original = success(store.write('note', 'before', { tags: ['old'] }))
  const broken = new ProjectMemory({ ...options, writeFile: () => { throw Error('injected') } })
  assert.equal(broken.write('fix', 'new', { supersedes: original.id }).ok, false)
  assert.deepEqual(store.read().entries.map(e => e.body), ['before'])
  assert.equal(store.write('fix', 'new', { supersedes: 'absent' }).ok, false)
  const expiresAt = new Date(Date.parse(options.now()) + 5000).toISOString()
  success(store.update(original.id, 'title', 'after', { expiresAt, tags: ['updated'] }))
  assert.deepEqual(store.search('after')[0].tags, ['updated'])
  success(store.remove(original.id))
  assert.equal(broken.restore(original.id).ok, false)
  assert.deepEqual(store.read().entries, [])
  assert.equal(success(store.restore(original.id)).status, 'active')
  advance(5000)
  assert.deepEqual(store.index().entries, [])
  assert.deepEqual(store.read().entries, [])
  assert.deepEqual(store.search('after'), [])
  success(store.purge(original.id))
  for (const file of filesBelow(dirname(store.path))) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /before|after/)
  }
})

test('AC-35 Git common directory, nested clone, path alias and session traversal', t => {
  const { options } = fixture(t)
  const { home, projectRoot } = options
  const other = join(home, 'linked')
  const admin = join(projectRoot, '.git', 'worktrees', 'linked')
  const nested = join(projectRoot, 'nested')
  mkdirSync(admin, { recursive: true })
  mkdirSync(join(nested, '.git'), { recursive: true })
  mkdirSync(other)
  writeFileSync(join(other, '.git'), 'gitdir: ' + admin + '\n')
  writeFileSync(join(admin, 'commondir'), '../..\n')
  writeFileSync(join(admin, 'gitdir'), join(other, '.git') + '\n')
  writeFileSync(join(admin, 'HEAD'), 'ref: refs/heads/linked\n')
  writeFileSync(join(projectRoot, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  mkdirSync(join(projectRoot, '.git', 'objects'))
  mkdirSync(join(projectRoot, '.git', 'refs'))
  const alias = join(home, 'alias')
  symlinkSync(other, alias, 'junction')
  const path = (root, scope = 'repository') => new ProjectMemory({ ...options, projectRoot: root }, scope).path
  assert.equal(path(projectRoot), path(other))
  assert.equal(path(other), path(alias))
  assert.notEqual(path(projectRoot), path(nested))
  assert.notEqual(path(projectRoot, 'worktree'), path(other, 'worktree'))
  assert.equal(path(other, 'worktree'), path(alias, 'worktree'))
  assert.throws(() => new ProjectMemory({ ...options, sessionId: '../global' }, 'session'))
})

test('AC-17/36 lock rejects unknown owners and protects a replacement nonce', t => {
  const { store } = fixture(t)
  mkdirSync(dirname(store.path), { recursive: true })
  const file = store.path + '.lock'
  writeFileSync(file, '1\ninvalid-date\nnonce\n')
  assert.equal(store.write('unsafe', 'content').code, 'memoryLockUnknown')
  assert.equal(readFileSync(file, 'utf8'), '1\ninvalid-date\nnonce\n')
  rmSync(file)
  const lock = new MemoryFileLock(store.path)
  assert.equal(lock.acquire().acquired, true)
  assert.equal(store.write('blocked', 'content').code, 'memoryBusy')
  writeFileSync(file, process.pid + '\n' + new Date().toISOString() + '\nnew-owner\n')
  lock.release()
  assert.ok(existsSync(file))
})


function child(options, action) {
  const url = new URL('../../tui/dist/storage/project-memory.js', import.meta.url).href
  const script = `
    import { ProjectMemory } from ${JSON.stringify(url)}
    import { writeFileSync } from 'node:fs'
    const options = JSON.parse(process.argv[1])
    const action = process.argv[2]
    const store = new ProjectMemory({
      ...options,
      writeFile(file, content) {
        if (action === 'crash') {
          writeFileSync(file, content.slice(0, 24))
          process.exit(77)
        }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 80)
        writeFileSync(file, content)
      }
    })
    if (action === 'reader') {
      for (let i = 0; i < 180; i++) {
        const read = store.read()
        const index = store.index()
        if (read.corrupt || index.corrupt || !read.entries.some(e => e.body === 'legacy value')) process.exit(2)
        if (read.entries.some(e => e.body === 'crash')) process.exit(3)
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5)
      }
    } else {
      const result = store.write(action, action)
      if (!result.ok) throw Error(result.code)
    }
  `
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ['--input-type=module', '-e', script, JSON.stringify(options), action], {
      stdio: ['ignore', 'ignore', 'pipe'], timeout: 15000
    })
    let error = ''
    proc.stderr.on('data', data => { error += data })
    proc.on('error', reject)
    proc.on('close', code => error ? reject(Error(error)) : resolve(code))
  })
}

test('AC-17/19/36 crashed migration and racing writers expose only whole generations to a reader', async t => {
  const { store, options } = fixture(t)
  const raw = seed(store)
  assert.equal(await child(options, 'crash'), 77)
  assert.equal(readFileSync(store.path, 'utf8'), raw)
  assert.deepEqual(await Promise.all(['reader', 'first', 'second'].map(name => child(options, name))), [0, 0, 0])
  assert.deepEqual(store.read().entries.map(e => e.title).sort(), ['first', 'prior', 'second'])
  assert.equal(readFileSync(store.path + '.bak', 'utf8'), raw)
  assert.equal(filesBelow(dirname(store.path)).some(file => file.endsWith('.tmp') || file.endsWith('.lock')), false)
  for (const file of filesBelow(dirname(store.path))) assert.ok(!readFileSync(file, 'utf8').includes('crash'))
})

test('AC-13/19 bounded multibyte index retains older searchable topics and private permissions', t => {
  const { store } = fixture(t)
  mkdirSync(dirname(store.path), { recursive: true })
  const entries = Array.from({ length: 80 }, (_, i) =>
    '## n' + i + ' · job ' + i + '\n- created: 2025-01-01T00:00:00.000Z\n- scope: project\n\n' +
    '任务记录'.repeat(350) + ' task-' + i + '\n')
  writeFileSync(store.path, '# Memory\n\n' + entries.join('\n'))
  assert.ok(store.index().entries.length < 80)
  success(store.write('last', 'latest'))
  const raw = readFileSync(store.path, 'utf8')
  assert.ok(Buffer.byteLength(raw) <= 25000)
  assert.ok(raw.split('\n').length <= 201)
  assert.equal(store.index().entries[0].body, 'latest')
  assert.equal(store.search('task-0')[0].id, 'n0')
  assert.equal(store.read().entries.length, 81)
  assert.equal(store.count(), 81)
  assert.equal(store.get('n0').id, 'n0')
  assert.ok(store.index().entries.length < store.count())
  if (process.platform !== 'win32') {
    for (const file of filesBelow(dirname(store.path))) assert.equal(statSync(file).mode & 0o077, 0)
  }
})

test('AC-18/36 directory redirects, missing index and unsupported formats cannot become empty stores', t => {
  const { store, options } = fixture(t)
  const outside = join(options.home, 'outside')
  mkdirSync(outside)
  const redirect = join(options.home, '.budingx', 'memory', 'projects')
  mkdirSync(dirname(redirect), { recursive: true })
  symlinkSync(outside, redirect, 'junction')
  assert.equal(store.write('escaped', 'outside').ok, false)
  assert.deepEqual(readdirSync(outside), [])
  rmSync(redirect)
  success(store.write('safe', 'inside'))
  rmSync(store.path)
  assert.equal(store.read().corrupt, true)
  assert.equal(store.write('lost', 'unsafe').ok, false)
  writeFileSync(store.path, '# Memory v9\n## note\n- created: 2025-01-01\nbody')
  assert.equal(store.write('lost', 'unsafe').ok, false)
  assert.ok(readFileSync(store.path, 'utf8').startsWith('# Memory v9'))
})

test('AC-37 cleanup failure is retryable and removes the scope export and backups without deleting adjacent notes', t => {
  const { store } = fixture(t)
  const doomed = success(store.write('erase', 'unique-for-purge'))
  success(store.write('keep', 'survivor'))
  const backup = store.path + '.bak'
  const snapshot = store.path + '.export.json'
  writeFileSync(snapshot, JSON.stringify(store.read()))
  const interrupted = snapshot + '.11111111-1111-4111-a111-111111111111.tmp'
  writeFileSync(interrupted, JSON.stringify(store.read()))
  mkdirSync(backup)
  const result = store.purge(doomed.id)
  assert.equal(result.ok, false)
  assert.ok(!JSON.stringify(result).includes('unique-for-purge'))
  rmSync(backup, { recursive: true })
  success(store.purge(doomed.id))
  assert.equal(existsSync(snapshot), false)
  assert.equal(existsSync(interrupted), false)
  for (const file of filesBelow(dirname(store.path))) {
    assert.ok(!readFileSync(file, 'utf8').includes('unique-for-purge'))
  }
  assert.deepEqual(store.read().entries.map(e => e.body), ['survivor'])
})

test('AC-18/34 long metadata never masks a fact, expiry does not expose older facts and duplicate IDs fail closed', t => {
  const { store, options, advance } = fixture(t)
  const secret = 'Bearer abcdefghijkl'
  const original = success(store.write('first', 'body'))
  assert.equal(store.update(original.id, 'first', 'body', { tags: [secret] }).code, 'memorySecretRejected')
  const entry = success(store.write('new', 'changed', {
    supersedes: original.id, references: Array(7).fill('编译'.repeat(85)),
    expiresAt: new Date(Date.parse(options.now()) + 5).toISOString()
  }))
  assert.equal(store.index().entries[0].id, entry.id)
  advance(6)
  assert.deepEqual(store.read().entries, [])
  const raw = seed(store)
  writeFileSync(store.path, raw + raw)
  assert.equal(store.index().corrupt, true)
})


test('AC-19 previous UTF-8 BOM and CRLF notes and deleted records get a full recovery window at migration', t => {
  const { store, advance } = fixture(t)
  const legacy = '\uFEFF' + seed(store).replaceAll('\n', '\r\n')
  writeFileSync(store.path, legacy)
  const archive = store.path + '.deleted.json'
  writeFileSync(archive, '[bad')
  assert.equal(store.write('first', 'fail').ok, false)
  const old = { id: 'archived', title: 'restore-me', body: 'retained', scope: 'project',
    createdAt: '2022-01-01T00:00:00.000Z', updatedAt: '2022-02-01T00:00:00.000Z' }
  writeFileSync(archive, JSON.stringify([old, { ...old, id: 'expired', title: 'later' }]))
  success(store.write('migrate', 'added'))
  assert.equal(store.read().entries[0].body, 'legacy value')
  assert.equal(readFileSync(store.path + '.bak', 'utf8'), legacy)
  assert.equal(success(store.restore('archived')).body, old.body)
  advance(30 * 86400000)
  assert.equal(store.restore('expired').code, 'memoryExpired')
  success(store.write('sweep', 'clean'))
  assert.equal(store.restore('expired').code, 'memoryNotFound')
})

test('AC-13/18 credential-shaped legacy metadata is excluded from the index and cannot migrate', t => {
  const { store } = fixture(t)
  const raw = seed(store).replace('source: migration', 'source: Bearer abcdefghijkl')
  writeFileSync(store.path, raw)
  assert.deepEqual(store.index().entries, [])
  assert.equal(store.write('new', 'note').ok, false)
  assert.equal(existsSync(store.path + '.bak'), false)
  assert.equal(readFileSync(store.path, 'utf8'), raw)
})

test('AC-13/32 keyword fallback, tag-only and time-only filters, and boundary-safe Unicode excerpts', t => {
  const { store, options } = fixture(t)
  const entry = success(store.write('script', 'x'.repeat(383) + '🙂 punctuation-only→', { tags: ['node'] }))
  assert.equal(store.search('', 3, { tags: ['NODE'] })[0].id, entry.id)
  assert.equal(store.search('', 3, { since: options.now() })[0].id, entry.id)
  assert.equal(store.search('only→')[0].id, entry.id)
  assert.equal(store.search('script')[0].body.isWellFormed(), true)
  assert.deepEqual(store.search('script', 0), [])
  assert.deepEqual(store.search('script', 3, { since: 'bad' }), [])
})

test('AC-18/36 access to private storage is restricted to the owner', t => {
  const { store } = fixture(t)
  success(store.write('private', 'value'))
  for (const file of filesBelow(dirname(store.path))) {
    if (process.platform === 'win32') {
      execFileSync('icacls', [file, '/save', join(dirname(store.path), 'acl.txt'), '/q'], {
        windowsHide: true, stdio: 'pipe'
      })
      const lines = readFileSync(join(dirname(store.path), 'acl.txt'), 'utf16le').trim().split(/\r?\n/)
      const grants = lines.at(-1).match(/\(A;[^)]+\)/g)
      assert.equal(grants?.length, 1)
      assert.match(grants[0], /;FA;;;S-1-/)
    } else {
      assert.equal(statSync(file).mode & 0o077, 0)
    }
  }
})


test('AC-13/34/36 get opens only the selected live topic, count opens none and includes entries beyond index', t => {
  const { store, advance, options } = fixture(t)
  const now = Date.parse(options.now())
  const first = success(store.write('A', 'A'.repeat(2000)))
  const second = success(store.write('B', 'B'.repeat(2000)))
  const third = success(store.write('C', 'C', { expiresAt: new Date(now + 10).toISOString() }))
  const removed = success(store.write('D', 'D'))
  success(store.remove(removed.id))
  const old = success(store.write('E', 'E'))
  success(store.write('F', 'F', { supersedes: old.id }))
  assert.equal(store.count(), 4)
  advance(10)
  assert.equal(store.count(), 3)
  for (const id of [third.id, removed.id, old.id, 'missing']) assert.equal(store.get(id), undefined)
  const topic = filesBelow(join(dirname(store.path), 'topics')).find(p => readFileSync(p, 'utf8').includes(first.body))
  writeFileSync(topic, 'bad')
  assert.equal(store.count(), 3)
  assert.deepEqual(store.get(second.id), second)
  assert.throws(() => store.get(first.id), /memoryCorrupt/)
  writeFileSync(store.path, 'damaged')
  assert.throws(() => store.count(), /memoryCorrupt/)
  assert.throws(() => store.get(second.id), /memoryCorrupt/)
})

test('AC-35 forged Git pointers, cross-wired worktrees and redirected administrative paths stay isolated', t => {
  const { options } = fixture(t)
  const { projectRoot, home } = options
  const common = join(projectRoot, '.git')
  const admin = join(common, 'worktrees', 'authorized')
  const authorized = join(home, 'authorized')
  const forged = join(home, 'forged')
  const marker = join(forged, '.git')
  for (const dir of [admin, authorized, forged, join(common, 'refs'), join(common, 'objects')]) {
    mkdirSync(dir, { recursive: true })
  }
  writeFileSync(join(common, 'HEAD'), 'ref: refs/heads/main\n')
  writeFileSync(join(admin, 'HEAD'), 'ref: refs/heads/linked\n')
  writeFileSync(join(admin, 'commondir'), '../..\n')
  writeFileSync(join(admin, 'gitdir'), join(authorized, '.git') + '\n')
  writeFileSync(join(authorized, '.git'), 'gitdir: ' + admin + '\n')
  const repo = root => new ProjectMemory({ ...options, projectRoot: root }, 'repository')
  const victim = repo(projectRoot)
  success(victim.write('protected', 'secret-project-marker'))
  assert.equal(repo(authorized).path, victim.path)
  const fallback = repo(forged).path
  for (const target of [common, admin]) {
    writeFileSync(marker, 'gitdir: ' + target + '\n')
    assert.equal(repo(forged).path, fallback)
    assert.deepEqual(repo(forged).read().entries, [])
  }
  const fakeAdmin = join(forged, 'fake-admin')
  mkdirSync(fakeAdmin)
  writeFileSync(join(fakeAdmin, 'gitdir'), marker)
  writeFileSync(join(fakeAdmin, 'commondir'), common)
  writeFileSync(join(fakeAdmin, 'HEAD'), 'ref: refs/heads/main\n')
  writeFileSync(marker, 'gitdir: ' + fakeAdmin)
  assert.equal(repo(forged).path, fallback)
  rmSync(marker)
  symlinkSync(common, marker, 'junction')
  assert.equal(repo(forged).path, fallback)
  success(repo(forged).write('private', 'isolated'))
  assert.deepEqual(victim.read().entries.map(e => e.title), ['protected'])
})
