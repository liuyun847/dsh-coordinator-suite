/**
 * **未回复提醒**的单测 —— 2026-12-15 起照任务板按条目口径,按信箱串粒度推独立 followup。
 *
 * 判定:
 *   a. 主会话已停止(\`agent.status === 'idle'\`);
 *   b. 有"用户在等回复"的串(\`isUnreplied\`:串还开着 且 最后一条是用户写的);
 *   c. 按串看 label 带 \`[mailbox=<threadId>]\` 的关联子代理:名下有在跑的就压住该串,没有就放行。
 *      全被压才入队暂缓;部分放行只推 ready 的串;没关联任何串的在跑子代理不压任何串。
 *
 * 另外钉住两条容易丢的行为:
 *   · 因为"时机不对"被拦下的提醒**入队不丢弃**,下一次 idle 或 subagent/end 时重算再投;
 *   · inbox 里已有一条未消费的提醒时不叠第二条(竞态保护)。
 *
 * 跑法:\`node --test test/reminder.test.mjs\`。
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { RECORD_TYPE, appendMessage } from '../lib/mailbox.js'
import { PUSH_KIND, TOOL_ASSIGN, TOOL_CREATE, TOOL_REPLY, createMailbox } from '../lib/plugin.js'

// 2026-12-14:短标题生成的落盘日志写到**临时目录**,绝不往生产日志 <profile>/logs/mailbox-title.log 灌测试噪音
// (env 在第一次写日志时才读,所以 import 之后再设也来得及;见 lib/title-log.js 的 currentTitleLogPath)。
import { mkdtempSync as titleLogMkdtemp } from 'node:fs'
import { tmpdir as titleLogTmpdir } from 'node:os'
import { join as titleLogJoin } from 'node:path'
process.env.DSH_MAILBOX_TITLE_LOG = titleLogJoin(titleLogMkdtemp(titleLogJoin(titleLogTmpdir(), 'mailbox-titlelog-')), 'title.log')

/** 让 promise 链跑完(事件回调里派发的是微任务)。 */
function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/**
 * 造一套最小宿主(带 agents / subagents 注册表与事件表)。
 * @returns {object} 把手。
 */
function createHarness() {
  const logs = new Map()
  const sessions = new Map()
  const delivered = []
  const handlers = new Map()

  const appendPluginRecord = (session, type, data) => {
    assert.equal(type, RECORD_TYPE)
    const list = logs.get(session.id) ?? []
    list.push(JSON.parse(JSON.stringify(data)))
    logs.set(session.id, list)
  }
  const createUserMessage = (input) => ({ id: 'push-' + (delivered.length + 1), ...input })
  const stateOf = (session) => {
    const list = logs.get(session?.id) ?? []
    return list.length === 0 ? { threads: [] } : list[list.length - 1]
  }

  const agents = {
    rows: new Map(),
    get(id) { return this.rows.get(id) },
    list() { return [...this.rows.values()] },
  }
  const subagents = { children: [], async listDescendants() { return this.children } }

  const services = {
    tools: { register() {} },
    sessionProjections: { register: () => Promise.resolve({ stateOf }) },
    connection: { fetch: { register() {} } },
    sessions: { get: (id) => sessions.get(id) },
    agents,
    subagents,
  }
  const logger = { warnings: [], warn(text) { this.warnings.push(String(text)) }, error() {} }
  const scopeOf = (names) => {
    const scope = { logger, get: (name) => services[name], effect: (fn) => { fn(); return () => {} } }
    for (const name of names) if (services[name] !== undefined) scope[name] = services[name]
    return scope
  }
  const ctx = {
    logger,
    get: (name) => services[name],
    inject(names, callback) {
      if (names.every((name) => services[name] !== undefined)) callback(scopeOf(names))
    },
    on(name, handler) {
      const list = handlers.get(name) ?? []
      list.push(handler)
      handlers.set(name, list)
      return () => {}
    },
  }
  const mailbox = createMailbox({ appendPluginRecord, createUserMessage })
  mailbox.apply(ctx)

  return {
    mailbox,
    agents,
    subagents,
    delivered,
    logger,
    handlers,
    internals: mailbox.internals,
    /** 发一个宿主事件(同步 emit,内部派发是微任务)。 */
    async emit(name, payload) {
      for (const handler of handlers.get(name) ?? []) handler(payload)
      await flush()
      await flush()
    },
    addSession(id, header = {}) {
      const session = { id, seq: 0, header }
      sessions.set(id, session)
      return session
    },
    /** 装一条活着的 Agent(status 默认 idle;followup 记进 delivered)。 */
    attach(session, status = 'idle') {
      const agent = { session, status, followup: (message) => delivered.push({ message, session }) }
      agents.rows.set(session.id, agent)
      return agent
    },
    /** 往会话日志里塞一块板(等价于"用户在页面上写过")。 */
    seed(session, board) { appendPluginRecord(session, RECORD_TYPE, board) },
  }
}

/** 一条"用户说完、模型没回"的串。 */
function unrepliedThread(id = 'm-1-1') {
  return {
    id,
    subject: '部署报 502',
    status: 'open',
    createdAt: 1733760000000,
    updatedAt: 1733760000000,
    messages: [{ id: 'msg-' + id + '-1', role: 'user', text: '为什么报 502', at: 1733760000000 }],
  }
}

/** 一条"已经回完"的串。 */
function repliedThread(id = 'm-2-2') {
  return {
    id,
    subject: '配色',
    status: 'open',
    createdAt: 1733760000000,
    updatedAt: 1733760001000,
    messages: [
      { id: 'msg-' + id + '-1', role: 'user', text: '用哪个色', at: 1733760000000 },
      { id: 'msg-' + id + '-2', role: 'model', text: '用蓝色', at: 1733760001000 },
    ],
  }
}

test('三条件都满足:会话变空闲时推一条独立提醒(followup),正文点名串与出口', async () => {
  const harness = createHarness()
  const session = harness.addSession('s-1')
  harness.seed(session, { threads: [unrepliedThread()] })
  harness.attach(session, 'idle')

  await harness.emit('agent/status', { agent: harness.agents.get('s-1'), status: 'idle' })

  assert.equal(harness.delivered.length, 1)
  const message = harness.delivered[0].message
  assert.equal(message.source.kind, PUSH_KIND)
  assert.equal(message.source.form, 'notice')
  const text = message.content[0].text
  assert.match(text, /未回复提醒/u)
  assert.match(text, /「部署报 502」\[m-1-1\]/u)
  assert.match(text, /mailbox_reply/u)
  assert.match(text, /1 个串等你回复/u)
})

test('不是空闲(还在跑)时不推,但**入队不丢弃**;下一次空闲再推', async () => {
  const harness = createHarness()
  const session = harness.addSession('s-1')
  harness.seed(session, { threads: [unrepliedThread()] })
  const agent = harness.attach(session, 'running')

  await harness.emit('agent/status', { agent, status: 'idle' })
  // 事件里的 status 是 idle,但 registry 里那份仍是 running —— 这就是"相位刚变又被打断"的竞态
  assert.equal(harness.delivered.length, 0)

  agent.status = 'idle'
  await harness.emit('agent/status', { agent, status: 'idle' })
  assert.equal(harness.delivered.length, 1)
})

test('关联该串的子代理在跑时不推;子代理结束后(subagent/end)自动补推', async () => {
  const harness = createHarness()
  const session = harness.addSession('s-1')
  harness.seed(session, { threads: [unrepliedThread()] })
  const agent = harness.attach(session, 'idle')

  // 子代理:同一条会话树里,status 不是 idle;durable label 明确关联到这个串
  const childSession = harness.addSession('s-child', { origin: 'subagent', parentSession: 's-1' })
  harness.agents.rows.set('s-child', { session: childSession, status: 'running' })
  harness.subagents.children = [{ kind: 'child', id: 's-child', activity: 'running', label: '[mailbox=m-1-1] 排查 502' }]
  await harness.emit('agent/status', { agent, status: 'idle' })
  assert.equal(harness.delivered.length, 0)
  assert.equal(harness.internals.queuedReviewCount('s-1') > 0, true, '被拦下的提醒应当入队')

  // 子代理跑完 → 那道闸重新打开
  harness.agents.rows.delete('s-child')
  harness.subagents.children = []
  await harness.emit('subagent/end', { parentSessionId: 's-1' })
  assert.equal(harness.delivered.length, 1)
  assert.equal(harness.internals.queuedReviewCount('s-1'), 0, '推出去之后队列要清掉')
})

test('异步补查:listDescendants 里按 label 归属到该串的 running 后代也压住它', async () => {
  const harness = createHarness()
  const session = harness.addSession('s-1')
  harness.seed(session, { threads: [unrepliedThread()] })
  harness.attach(session, 'idle')
  harness.subagents.children = [{ kind: 'child', id: 's-cold', activity: 'running', label: '[mailbox=m-1-1] 冷恢复子代理' }]
  await harness.emit('agent/status', { agent: harness.agents.get('s-1'), status: 'idle' })
  assert.equal(harness.delivered.length, 0)
  assert.equal(harness.internals.queuedReviewCount('s-1') > 0, true)

  harness.subagents.children = []
  await harness.emit('subagent/end', { parentSessionId: 's-1' })
  assert.equal(harness.delivered.length, 1)
})

test('没有未回复的串:一条都不推,也不入队(没什么可提醒的)', async () => {
  const harness = createHarness()
  const session = harness.addSession('s-1')
  harness.seed(session, { threads: [repliedThread()] })
  harness.attach(session, 'idle')
  await harness.emit('agent/status', { agent: harness.agents.get('s-1'), status: 'idle' })
  assert.equal(harness.delivered.length, 0)
  assert.equal(harness.internals.queuedReviewCount('s-1'), 0)
})

test('已结的串不算未回复(结掉 = 用户说"这事完了",不再催模型)', async () => {
  const harness = createHarness()
  const session = harness.addSession('s-1')
  harness.seed(session, { threads: [{ ...unrepliedThread(), status: 'closed' }] })
  harness.attach(session, 'idle')
  await harness.emit('agent/status', { agent: harness.agents.get('s-1'), status: 'idle' })
  assert.equal(harness.delivered.length, 0)
})

test('inbox 里已有一条未消费的提醒时不再叠第二条(两轮结束时刻极接近的竞态)', async () => {
  const harness = createHarness()
  const session = harness.addSession('s-1')
  harness.seed(session, { threads: [unrepliedThread()] })
  const agent = harness.attach(session, 'idle')
  agent.inbox = { nextTurn: [{ id: 'old', source: { kind: PUSH_KIND } }], nextStep: [] }
  await harness.emit('agent/status', { agent, status: 'idle' })
  assert.equal(harness.delivered.length, 0)
})

test('子代理会话自己的空闲不推(信箱只服务用户所在的主会话)', async () => {
  const harness = createHarness()
  const child = harness.addSession('s-child', { origin: 'subagent', parentSession: 's-1' })
  harness.seed(child, { threads: [unrepliedThread()] })
  harness.attach(child, 'idle')
  await harness.emit('agent/status', { agent: harness.agents.get('s-child'), status: 'idle' })
  assert.equal(harness.delivered.length, 0)
})

test('推完再判一次:串还没被回复就继续推(用户要的就是"一直催到回过为止")', async () => {
  const harness = createHarness()
  const session = harness.addSession('s-1')
  harness.seed(session, { threads: [unrepliedThread()] })
  const agent = harness.attach(session, 'idle')
  await harness.emit('agent/status', { agent, status: 'idle' })
  await harness.emit('agent/status', { agent, status: 'idle' })
  assert.equal(harness.delivered.length, 2, '条件仍成立时要继续推')
})

test('推出去之后串被回复了:下一次空闲不再推,队列也是空的', async () => {
  const harness = createHarness()
  const session = harness.addSession('s-1')
  harness.seed(session, { threads: [unrepliedThread()] })
  const agent = harness.attach(session, 'idle')
  await harness.emit('agent/status', { agent, status: 'idle' })
  assert.equal(harness.delivered.length, 1)

  // 模型用 mailbox_reply 回了一条 → 投影里最后一条变成 model
  const board = harness.internals.boardOf(session)
  const thread = board.threads[0]
  harness.seed(session, {
    threads: [{
      ...thread,
      messages: [...thread.messages, { id: 'msg-reply', role: 'model', text: '因为网关超时', at: 1733760005000 }],
      updatedAt: 1733760005000,
    }],
  })
  await harness.emit('agent/status', { agent, status: 'idle' })
  assert.equal(harness.delivered.length, 1)
})

test('agent/disposed:内存态(待发队列 / 待注入改动)被清掉,不泄漏', async () => {
  const harness = createHarness()
  const session = harness.addSession('s-1')
  harness.seed(session, { threads: [unrepliedThread()] })
  const agent = harness.attach(session, 'running')
  await harness.emit('agent/status', { agent, status: 'idle' })
  assert.equal(harness.internals.queuedReviewCount('s-1') > 0, true)
  await harness.emit('agent/disposed', { agent })
  assert.equal(harness.internals.queuedReviewCount('s-1'), 0)
  assert.equal(harness.internals.pendingChanges.has('s-1'), false)
})

test('推不出去(followup 抛错)时入队等下一次,不静默丢', async () => {
  const harness = createHarness()
  const session = harness.addSession('s-1')
  harness.seed(session, { threads: [unrepliedThread()] })
  const agent = harness.attach(session, 'idle')
  agent.followup = () => { throw new Error('driver 已关闭') }
  await harness.emit('agent/status', { agent, status: 'idle' })
  assert.equal(harness.delivered.length, 0)
  assert.equal(harness.internals.queuedReviewCount('s-1') > 0, true)
  assert.equal(harness.logger.warnings.some((line) => line.includes('未回复提醒推送失败')), true)
})

// ── 2026-12-15:按信箱串过滤 —— 只认 label 带 [mailbox=<threadId>] 的关联子代理 ──────────────────

test('按串①:串 A 两个关联子代理停一个跑一个不提醒;都停后提醒且正文点名 A', async () => {
  const harness = createHarness()
  const session = harness.addSession('s-1')
  harness.seed(session, { threads: [{ ...unrepliedThread('m-A-1'), subject: '串 A 的 502' }] })
  harness.attach(session, 'idle')
  const stopped = { kind: 'child', id: 'child-a1', activity: 'inactive', label: '[mailbox=m-A-1] 查网关' }
  const stillRunning = { kind: 'child', id: 'child-a2', activity: 'running', label: '[mailbox=m-A-1] 查日志' }
  harness.subagents.children = [stopped, stillRunning]
  await harness.emit('agent/status', { agent: harness.agents.get('s-1'), status: 'idle' })
  assert.equal(harness.delivered.length, 0, '同串还有一个关联子代理在跑 ⇒ 整串暂缓')
  assert.equal(harness.internals.queuedReviewCount('s-1') > 0, true, '全部到期串被压 ⇒ 入队等重算')

  harness.subagents.children = [stopped, { ...stillRunning, activity: 'inactive' }]
  await harness.emit('subagent/end', { parentSessionId: 's-1' })
  assert.equal(harness.delivered.length, 1, '同串两个关联子代理都停 ⇒ 放行')
  const text = harness.delivered[0].message.content[0].text
  assert.match(text, /「串 A 的 502」\[m-A-1\]/u)
  assert.match(text, /1 个串等你回复/u)
  assert.equal(harness.internals.queuedReviewCount('s-1'), 0)
})

test('按串②:部分放行只推 ready 的串;别串 B 的关联子代理还在跑不影响 A,正文不提 B', async () => {
  const harness = createHarness()
  const session = harness.addSession('s-1')
  const threadA = { ...unrepliedThread('m-A-1'), subject: '串 A 的 502' }
  const threadB = { ...unrepliedThread('m-B-2'), subject: '串 B 的配色' }
  harness.seed(session, { threads: [threadA, threadB] })
  harness.attach(session, 'idle')
  harness.subagents.children = [
    { kind: 'child', id: 'child-a1', activity: 'inactive', label: '[mailbox=m-A-1] A 已停' },
    { kind: 'child', id: 'child-b1', activity: 'running', label: '[mailbox=m-B-2] B 还在跑' },
  ]
  await harness.emit('agent/status', { agent: harness.agents.get('s-1'), status: 'idle' })
  assert.equal(harness.delivered.length, 1, '部分放行就投递,不等 B 的子代理结束')
  const text = harness.delivered[0].message.content[0].text
  assert.match(text, /「串 A 的 502」\[m-A-1\]/u)
  assert.doesNotMatch(text, /串 B 的配色|m-B-2/u, '被压的 B 不进提醒正文')
  assert.equal(harness.internals.queuedReviewCount('s-1'), 0, '有放行时不把整批入队')
})

test('按串③:不加按串抑制 —— A 已提醒后再次空闲照常再推 A;B 仍被压', async () => {
  const harness = createHarness()
  const session = harness.addSession('s-1')
  harness.seed(session, { threads: [
    { ...unrepliedThread('m-A-1'), subject: '串 A 的 502' },
    { ...unrepliedThread('m-B-2'), subject: '串 B 的配色' },
  ] })
  const agent = harness.attach(session, 'idle')
  harness.subagents.children = [
    { kind: 'child', id: 'child-a1', activity: 'inactive', label: '[mailbox=m-A-1] A 已停' },
    { kind: 'child', id: 'child-b1', activity: 'running', label: '[mailbox=m-B-2] B 还在跑' },
  ]
  await harness.emit('agent/status', { agent, status: 'idle' })
  await harness.emit('agent/status', { agent, status: 'idle' })
  assert.equal(harness.delivered.length, 2, '没有按串的已提醒记忆:A 再次到期照常再推')
  for (const { message } of harness.delivered) {
    const text = message.content[0].text
    assert.match(text, /「串 A 的 502」\[m-A-1\]/u)
    assert.doesNotMatch(text, /串 B 的配色|m-B-2/u)
  }
  assert.equal(harness.internals.queuedReviewCount('s-1'), 0)
})

test('按串④:没关联子代理的串照常提醒;未打标或只关联别串的在跑子代理不压它', async () => {
  const harness = createHarness()
  const session = harness.addSession('s-1')
  harness.seed(session, { threads: [{ ...unrepliedThread('m-A-1'), subject: '没人关联的串 A' }] })
  harness.attach(session, 'idle')
  harness.subagents.children = [
    { kind: 'child', id: 'child-plain', activity: 'running', label: '探索性调研' },
    { kind: 'child', id: 'child-task', activity: 'running', label: '[taskId=t-9-9000] 只关联任务板' },
    { kind: 'child', id: 'child-other', activity: 'running', label: '[mailbox=m-B-2] 只关联别串' },
  ]
  await harness.emit('agent/status', { agent: harness.agents.get('s-1'), status: 'idle' })
  assert.equal(harness.delivered.length, 1, 'A 名下没有关联子代理在跑 ⇒ 照常提醒')
  const text = harness.delivered[0].message.content[0].text
  assert.match(text, /「没人关联的串 A」\[m-A-1\]/u)
  assert.doesNotMatch(text, /m-B-2/u)
})

test('按串闸门(纯函数):due 逐串分流为 ready/blocked;全被压才失败;未关联串照常放行', () => {
  const harness = createHarness()
  const session = harness.addSession('s-1')
  const agent = harness.attach(session, 'idle')
  const board = { threads: [unrepliedThread('m-A-1'), unrepliedThread('m-B-2')] }
  const partial = harness.internals.reviewGate(agent, board, new Set(['m-A-1']))
  assert.equal(partial.ok, true)
  assert.deepEqual(partial.due.map((item) => item.threadId), ['m-B-2'])
  assert.deepEqual(partial.blocked.map((item) => item.threadId), ['m-A-1'])
  const allBlocked = harness.internals.reviewGate(agent, board, new Set(['m-A-1', 'm-B-2']))
  assert.equal(allBlocked.ok, false)
  assert.equal(allBlocked.reason, 'subagent-running')
  assert.deepEqual(allBlocked.due, [])
  assert.deepEqual(allBlocked.blocked.map((item) => item.threadId).sort(), ['m-A-1', 'm-B-2'])
  const unlinked = harness.internals.reviewGate(agent, board, new Set())
  assert.equal(unlinked.ok, true)
  assert.deepEqual(unlinked.due.map((item) => item.threadId).sort(), ['m-A-1', 'm-B-2'])
  assert.deepEqual(unlinked.blocked, [])
})

test('主会话归档的问答不算待回复:建串后空闲不提醒;用户后来在信箱里追加消息才进入待回复提醒', async () => {
  const harness = createHarness()
  const session = harness.addSession('s-1')
  harness.attach(session, 'idle')
  const tool = harness.mailbox.tools.find((item) => item.name === TOOL_CREATE)
  assert.ok(tool !== undefined, '缺工具 ' + TOOL_CREATE)
  const created = await tool.execute({
    items: [{ user_text: '为什么报 502', reply_text: '网关超时。\n先查上游。' }],
  }, { agent: { session } })
  assert.equal(created.created, true)
  assert.equal(created.thread.unreplied, false)
  await harness.emit('agent/status', { agent: harness.agents.get('s-1'), status: 'idle' })
  assert.equal(harness.delivered.length, 0, '归档串最后一条是主会话回复,不触发未回复提醒')
  assert.equal(harness.internals.queuedReviewCount('s-1'), 0)
  // 用户以后在信箱里继续回复(append-message 的等价写入):这时才按现有规则变待回复
  const next = appendMessage(harness.internals.boardOf(session), {
    threadId: created.threadId,
    role: 'user',
    text: '我还有一个追问',
    at: Date.now(),
  })
  harness.internals.commit(session, next.board)
  await harness.emit('agent/status', { agent: harness.agents.get('s-1'), status: 'idle' })
  assert.equal(harness.delivered.length, 1)
  const text = harness.delivered[0].message.content[0].text
  assert.match(text, /未回复提醒/u)
  assert.match(text, /我还有一个追问/u)
  assert.equal(text.includes(created.threadId), true)
})

// ── 第三十轮(2026-12-17,方案3):指派代理名单压住未回复提醒;与旧 label 取并集 ─────────────────

test('第三十轮·提醒:串的指派名单里任一代理 running → 该串不催;别的待回复串照常催;停下后恢复;清空后恢复;不误动待回复计数', async () => {
  const harness = createHarness()
  await flush()
  const session = harness.addSession('s-1')
  const currentId = 'm-NEW-1111'
  const otherId = 'm-OTHER-2222'
  harness.seed(session, { threads: [
    { ...unrepliedThread(currentId), subject: '续跑老代理的新串' },
    { ...unrepliedThread(otherId), subject: '另一条待回复的串' },
  ] })
  const agent = harness.attach(session, 'idle')
  const assign = harness.mailbox.tools.find((item) => item.name === TOOL_ASSIGN)
  const reply = harness.mailbox.tools.find((item) => item.name === TOOL_REPLY)
  assert.ok(assign !== undefined, '缺工具 ' + TOOL_ASSIGN)
  // 根因现场:老代理 label 里还是旧串 [mailbox=m-OLD-9999],现在被续跑去回 currentId
  const rows = [
    { kind: 'child', id: 'session-child-old', path: 'helper-1', mode: 'continuable', depth: 1, activity: 'running', label: '[mailbox=m-OLD-9999] 老串(冻结 label)' },
  ]
  harness.subagents.children = rows
  const pushReview = () => harness.internals.pushReview(session, harness.agents, harness.subagents)
  // 未绑定:两个串都到期照催(当时的误报)
  const unbound = await pushReview()
  assert.equal(unbound.pushed, true)
  assert.equal(harness.delivered.length, 1)
  assert.match(harness.delivered[0].message.content[0].text, /续跑老代理的新串/)
  // 续跑前 / 派活时绑定
  const bound = await assign.execute({ threadId: currentId, agents: ['helper-1'] }, { agent: { session } })
  assert.deepEqual(bound.assignedAgents, ['helper-1'])
  // 绑定只是归属元数据:待回复派生状态 / 计数 / due 快照不变
  const assignedBoard = harness.internals.boardOf(session)
  assert.equal(assignedBoard.threads.find((thread) => thread.id === currentId).unreplied, undefined, 'unreplied 仍是派生态不落库')
  const reviewDue = (await import('../lib/mailbox.js')).reviewNow(assignedBoard).due.map((item) => item.threadId)
  assert.deepEqual([...reviewDue].sort(), [currentId, otherId].sort(), '提醒快照仍认为两条都待回复,压住只发生在闸门')
  const summarizeNow = (await import('../lib/mailbox.js')).summarize(assignedBoard)
  assert.equal(summarizeNow.unreplied, 2, '待回复计数不因指派名单改变')
  // 再推:currentId 被压,otherId 照常催
  const partial = await pushReview()
  assert.equal(partial.pushed, true)
  assert.deepEqual(partial.blockedThreadIds, [currentId])
  assert.equal(harness.delivered.length, 2)
  const partialText = harness.delivered[1].message.content[0].text
  assert.equal(partialText.includes(currentId), false, '被压住的串不能出现在提醒正文里')
  assert.match(partialText, /另一条待回复的串/)
  assert.equal(harness.internals.queuedReviewCount(session.id), 0, '还有 ready 串时不算全部被压')
  // 把 otherId 回掉,只剩 currentId:全部被指派名单压住 → 不推、进待发队列、不丢
  const replied = await reply.execute({ threadId: otherId, text: '这条已经回了' }, { agent: { session } })
  assert.equal(replied.thread.unreplied, false)
  const allBlocked = await pushReview()
  assert.equal(allBlocked.pushed, false)
  assert.equal(allBlocked.reason, 'subagent-running')
  assert.deepEqual(allBlocked.blockedThreadIds, [currentId])
  assert.equal(harness.delivered.length, 2, '不推提醒')
  assert.equal(harness.internals.queuedReviewCount(session.id), 1, '被压的提醒进待发队列,不丢')
  // 多代理:追加 helper-2;helper-1 停下但 helper-2 仍 running → 仍压住
  await assign.execute({ threadId: currentId, agents: ['helper-2'], mode: 'add' }, { agent: { session } })
  rows[0].activity = 'inactive'
  rows.push({ kind: 'child', id: 'session-child-helper', path: 'helper-2', mode: 'continuable', depth: 1, activity: 'running', label: '续跑帮手' })
  const stillBlocked = await pushReview()
  assert.equal(stillBlocked.pushed, false)
  assert.equal(stillBlocked.reason, 'subagent-running')
  assert.equal(harness.delivered.length, 2)
  // 最后一个 running 代理停下 → 恢复提醒
  rows[1].activity = 'inactive'
  const recovered = await pushReview()
  assert.equal(recovered.pushed, true, '名单里的人都不在 running → 恢复到期')
  assert.equal(recovered.blockedThreadIds, undefined)
  assert.equal(harness.delivered.length, 3)
  assert.match(harness.delivered[2].message.content[0].text, /续跑老代理的新串/)
  // 清空名单后,即便 helper-1 再次 running 也不再压住(旧 label 指向别的串)
  await assign.execute({ threadId: currentId, agents: [] }, { agent: { session } })
  rows[0].activity = 'running'
  const afterClear = await pushReview()
  assert.equal(afterClear.pushed, true, '清空后恢复提醒')
  assert.equal(harness.delivered.length, 4)
  assert.match(harness.delivered[3].message.content[0].text, /续跑老代理的新串/)
})

test('第三十轮·提醒:与旧 label 逻辑取并集;嵌套名 a/b 与 Session id 兜底命中;清空指派不丢旧 label 压制', async () => {
  const harness = createHarness()
  await flush()
  const session = harness.addSession('s-1')
  const labeledId = 'm-LABEL-1111'
  const nestedId = 'm-NEST-2222'
  const byId = 'm-ID-3333'
  harness.seed(session, { threads: [
    { ...unrepliedThread(labeledId), subject: '旧 label 压住的串' },
    { ...unrepliedThread(nestedId), subject: '嵌套代理串' },
    { ...unrepliedThread(byId), subject: '无名代理串' },
  ] })
  harness.attach(session, 'idle')
  const assign = harness.mailbox.tools.find((item) => item.name === TOOL_ASSIGN)
  const sessionUuid = 'session-abcdef12-3456-7890-abcd-ef1234567890'
  await assign.execute({ threadId: nestedId, agents: ['a/b'] }, { agent: { session } })
  await assign.execute({ threadId: byId, agents: [sessionUuid] }, { agent: { session } })
  const rows = [
    { kind: 'child', id: 'child-labeled', path: 'unassigned-old-agent', activity: 'running', label: '[mailbox=' + labeledId + '] 旧方式' },
    { kind: 'child', id: 'child-nested', path: 'a/b', activity: 'running', label: '续跑嵌套代理' },
    { kind: 'child', id: sessionUuid, activity: 'running', label: '历史无名' },
  ]
  harness.subagents.children = rows
  const pushReview = () => harness.internals.pushReview(session, harness.agents, harness.subagents)
  const all = await pushReview()
  assert.equal(all.pushed, false, '三条都各有在跑的归属')
  assert.deepEqual([...all.blockedThreadIds].sort(), [labeledId, nestedId, byId].sort())
  assert.equal(harness.delivered.length, 0)
  // 清空 nested 的名单:旧 label 仍压 labeled;nested 立刻恢复到期
  await assign.execute({ threadId: nestedId, agents: [] }, { agent: { session } })
  const partial = await pushReview()
  assert.equal(partial.pushed, true)
  assert.match(harness.delivered[0].message.content[0].text, /嵌套代理串/)
  assert.equal(harness.delivered[0].message.content[0].text.includes(labeledId), false)
  assert.equal(harness.delivered[0].message.content[0].text.includes(byId), false)
  assert.deepEqual([...partial.blockedThreadIds].sort(), [labeledId, byId].sort(), '清空指派名单不影响旧 label 压制')
  // 停掉 labeled 的旧 label 子代理 → 只剩 byId 被压
  rows[0].activity = 'inactive'
  const next = await pushReview()
  assert.equal(next.pushed, true)
  assert.match(harness.delivered[1].message.content[0].text, /旧 label 压住的串/)
  assert.deepEqual(next.blockedThreadIds, [byId])
})

test('第三十轮·提醒:活体补充(durable 行 activity 滞后按同 child id 的 path 补,行未投影时用 namesOf);别的树不算', async () => {
  const harness = createHarness()
  await flush()
  const session = harness.addSession('s-1')
  harness.attach(session, 'idle')
  const ids = { live: 'm-LIVE-1111', named: 'm-NAME-2222', foreign: 'm-FORN-3333' }
  harness.seed(session, { threads: [
    { ...unrepliedThread(ids.live), subject: '活体补齐' },
    { ...unrepliedThread(ids.named), subject: 'namesOf 补齐' },
    { ...unrepliedThread(ids.foreign), subject: '别的树' },
  ] })
  const assign = harness.mailbox.tools.find((item) => item.name === TOOL_ASSIGN)
  await assign.execute({ threadId: ids.live, agents: ['live-agent'] }, { agent: { session } })
  await assign.execute({ threadId: ids.named, agents: ['wake-agent'] }, { agent: { session } })
  await assign.execute({ threadId: ids.foreign, agents: ['other-tree-agent'] }, { agent: { session } })
  const board = harness.internals.boardOf(session)
  const rows = [{ kind: 'child', id: 'child-live', path: 'live-agent', activity: 'inactive', label: '行还滞后' }]
  const liveCandidate = { id: 'child-live', status: 'running', session: { id: 'child-live', header: { origin: 'subagent', parentSession: session.id } } }
  const brandNew = { id: 'child-brand-new', status: 'running', session: { id: 'child-brand-new', header: { origin: 'subagent', parentSession: session.id } } }
  const foreign = { id: 'child-foreign', status: 'running', session: { id: 'child-foreign', header: { origin: 'subagent', parentSession: 'session-other-root' } } }
  const subagents = {
    children: rows,
    listDescendants: async () => rows,
    namesOf(candidate) {
      if (candidate.id === 'child-brand-new') return { self: 'wake-agent', parent: 'lead' }
      if (candidate.id === 'child-foreign') return { self: 'other-tree-agent', parent: 'lead' }
      throw new Error('unexpected namesOf')
    },
  }
  const registry = { list: () => [liveCandidate, brandNew, foreign], get: () => undefined }
  const running = await harness.internals.runningThreadIdsOf(subagents, session.id, registry, board)
  assert.equal(running.has(ids.live), true)
  assert.equal(running.has(ids.named), true)
  assert.equal(running.has(ids.foreign), false, '别的会话树的活体代理不算本树在跑')
  // 旧调用方式不带 board:只按旧 label 算,不因指派名单压住
  const labelOnly = await harness.internals.runningThreadIdsOf(subagents, session.id, registry)
  assert.equal(labelOnly.has(ids.live), false)
  assert.equal(labelOnly.has(ids.named), false)
})

test('第三十轮·提醒:主会话归档串不欠回复不提醒;指派名单照常保存;用户后来追加追问 + 代理 running 时压住,停下后恢复提醒', async () => {
  const harness = createHarness()
  await flush()
  const session = harness.addSession('s-1')
  harness.attach(session, 'idle')
  const create = harness.mailbox.tools.find((item) => item.name === TOOL_CREATE)
  const assign = harness.mailbox.tools.find((item) => item.name === TOOL_ASSIGN)
  const created = await create.execute({ items: [{ user_text: '为什么报 502', reply_text: '网关超时。' }], title: '归档的 502 问答' }, { agent: { session } })
  assert.equal(created.created, true)
  assert.equal(created.thread.unreplied, false)
  const assigned = await assign.execute({ threadId: created.threadId, agents: ['helper-1'] }, { agent: { session } })
  assert.deepEqual(assigned.assignedAgents, ['helper-1'])
  assert.match(assigned.summary, /当前不欠回复/)
  const rows = [{ kind: 'child', id: 'child-arch', path: 'helper-1', activity: 'running', label: '续跑归档串' }]
  harness.subagents.children = rows
  const pushReview = () => harness.internals.pushReview(session, harness.agents, harness.subagents)
  const quiet = await pushReview()
  assert.equal(quiet.pushed, false)
  assert.equal(quiet.reason, 'nothing-due', '归档串末条是回复,本来就不催')
  assert.equal(harness.delivered.length, 0)
  assert.equal(harness.internals.queuedReviewCount(session.id), 0)
  // 用户之后在信箱里追加追问:按正常规则变待回复;此时代理正在跑 → 压住不催
  const appended = appendMessage(harness.internals.boardOf(session), { threadId: created.threadId, role: 'user', text: '那要怎么修?', at: 1733769999999 })
  assert.deepEqual(appended.thread.assignedAgents, ['helper-1'], '追加用户消息保留指派名单')
  harness.internals.commit(session, appended.board)
  const blocked = await pushReview()
  assert.equal(blocked.pushed, false)
  assert.equal(blocked.reason, 'subagent-running')
  assert.deepEqual(blocked.blockedThreadIds, [created.threadId])
  assert.equal(harness.delivered.length, 0)
  // 代理停下但仍在名单里 → 恢复提醒(名单不自动清,按 running 判定)
  rows[0].activity = 'inactive'
  const recovered = await pushReview()
  assert.equal(recovered.pushed, true)
  assert.equal(harness.delivered.length, 1)
  assert.match(harness.delivered[0].message.content[0].text, /那要怎么修\?/)
})
