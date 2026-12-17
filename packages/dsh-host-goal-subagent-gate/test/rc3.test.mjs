/**
 * dsh-host-goal-subagent-gate / test/rc3.test.mjs
 *
 * **rc.3 形态回归**:官方 `@deepseek-ai/dsh-agent` 0.2.2-rc.3 删掉了 `isOwnedBy(id, owner)`,
 * `enter(agent, owner)` 改为 `enter(agent)`,entry 不再有 owner 字段。
 *
 * 本文件用**rc.3 形态的假宿主**驱动真实插件,固定三件事:
 *   1. isOwnedBy 缺失**不再**把 canAgents 判成 false、不再强制 observeOnly(旧实现在这里整场失效);
 *   2. 归属改由「插件 owner 表(主) + 会话父链(兜底)」判定后,门控照常:在飞子代理压住、结算/摘除放行、
 *      孙代理仍算在飞(判据本身不变);
 *   3. 日志分得清两种失败:**能力缺失**(origin=subagent 但读不到父链)是 warn,
 *      **确实不归属**(根代理 / 父代理已摘除)只记 debug,都不静默。
 *
 * 假宿主严格按 rc.3 的公开面造:
 *   · `agents` 只有 get / list,**没有 isOwnedBy**;
 *   · 登记活代理的 `enter(agent)` **只收一个参数**(rc.3 的签名),entry 里**没有 owner 字段**;
 *   · 归属信息只存在于会话头 `session.header`:子代理是 `{ parentSession, origin: 'subagent' }`
 *     ——与 `dsh-subagent` 建孩子时写的 `childSessionMeta()` 同源(`parentSession: parentHeader.id`,
 *     `origin: "subagent"`),也是 `SubagentRuntime.liveLineage()` / `runningDescendants()` 读的那条链。
 *
 * ⚠ 本目录不进运行副本(package.json 的 files 白名单不含 test),从源码目录跑。
 */

import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'

const PLUGIN = new URL('../lib/index.js', import.meta.url)
let seq = 0
/** 每次拿一个**全新的模块实例**(CLAIMS / RELEASED / ABORTED / OWNERS 是模块作用域,用例之间必须隔离)。 */
const loadPlugin = () => import(`${PLUGIN.href}?rc3=${++seq}`)

/** 本插件双写日志(ctx.logger + console):把 console 收起来,别把用例输出刷满。 */
const consoleLines = []
let savedConsole = null
beforeEach(() => {
  consoleLines.length = 0
  savedConsole = { log: console.log, warn: console.warn, error: console.error }
  const capture = (...args) => consoleLines.push(args.join(' '))
  console.log = capture
  console.warn = capture
  console.error = capture
})
afterEach(() => {
  if (savedConsole !== null) Object.assign(console, savedConsole)
  savedConsole = null
})

/**
 * rc.3 形态的假宿主。
 *
 * 与 `test/plugin.test.mjs` 的假宿主差别只有"归属能力的形状":
 *   · `ctx.agents` **没有 isOwnedBy**(rc.3 删了它);
 *   · `enter(agent)` **只收一个参数**(rc.3 的签名),entry 是 `{ agent }`、**没有 owner**;
 *   · 子代理的归属只写在 `agent.session.header`(`parentSession` + `origin: 'subagent'`)。
 * goals 服务仍按真契约校验(assertLive 同一实例 / expectCurrent id+revision / resume 拒绝 armed)。
 */
function makeRc3Host({ activation = 'armed', phase = 'active', revision = 3, goalId = 'goal-1', roundsStarted = 0, maxGoalRounds = 25 } = {}) {
  const listeners = new Map()
  const logs = []
  const calls = []
  const cleanups = []
  /** rc.3:注册表 entry 只有 agent —— **没有 owner 字段**,插件想拿也拿不到。 */
  const agents = new Map()
  const state = { activation, phase, revision, goalId, roundsStarted, maxGoalRounds, agentsListThrows: false }

  const emit = (event, ...payload) => {
    for (const hook of [...(listeners.get(event) ?? [])]) hook.cb(...payload)
  }
  const setActivation = (next) => {
    if (state.activation === next) return
    state.activation = next
    emit('goal/activation-changed', {
      sessionId: 'p1',
      goal: { id: state.goalId, revision: state.revision, activation: next },
    })
  }
  const view = () => ({
    id: state.goalId, revision: state.revision, objective: 'obj', phase: state.phase,
    maxGoalRounds: state.maxGoalRounds, roundsStarted: state.roundsStarted,
    createdAt: 0, updatedAt: 0, activation: state.activation,
  })

  const goals = {
    assertLive(agent) {
      if (agent === null || typeof agent !== 'object' || agents.get(agent.id)?.agent !== agent) {
        throw new Error(`agent "${agent?.id}" is not live in this registry`)
      }
    },
    expectCurrent(ref) {
      if (ref?.id !== state.goalId || ref?.revision !== state.revision) {
        throw new Error(`stale goal ref "${ref?.id}" revision ${ref?.revision}`)
      }
    },
    get(agent) {
      goals.assertLive(agent)
      return state.goalId === undefined ? undefined : view()
    },
    disarm(agent) {
      calls.push(`disarm:${agent.id}`)
      goals.assertLive(agent)
      setActivation('disarmed')
      return view()
    },
    resume(agent, ref) {
      calls.push(`resume:${agent.id}:${ref?.id}:rev${ref?.revision}`)
      goals.assertLive(agent)
      goals.expectCurrent(ref)
      if (state.phase === 'active' && state.activation === 'armed') throw new Error('already active and armed')
      if (state.roundsStarted >= state.maxGoalRounds) throw new Error('round limit')
      state.phase = 'active'
      state.revision += 1
      setActivation('armed')
    },
    block(agent, ref, reason) {
      calls.push(`block:${agent.id}:${reason.code}`)
      goals.assertLive(agent)
      goals.expectCurrent(ref)
      state.phase = 'blocked'
      state.revision += 1
      setActivation('disarmed')
    },
  }

  const ctx = {
    logger() {
      const push = (level) => (message) => logs.push(`${level}|${message}`)
      return { info: push('info'), warn: push('warn'), error: push('error'), debug: push('debug') }
    },
    goals,
    agents: {
      get: (id) => agents.get(id)?.agent,
      list: () => {
        if (state.agentsListThrows) throw new Error('agents registry unavailable')
        return [...agents.values()].map((e) => e.agent)
      },
      // ⚠ rc.3:刻意**没有** isOwnedBy
    },
    on(event, cb, options) {
      const hooks = listeners.get(event) ?? []
      if (options?.prepend) hooks.unshift({ cb, options })
      else hooks.push({ cb, options })
      listeners.set(event, hooks)
      return () => {}
    },
    effect(fn) {
      const cleanup = fn()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
      return () => {}
    },
  }

  return {
    ctx, logs, calls, state, emit, listeners,
    text: () => logs.join('\n'),
    runCleanups() { for (const fn of cleanups.splice(0)) fn() },
    /**
     * rc.3 形态登记一个活代理。
     * @param {string} id 代理 id(=== session id,真不变量)。
     * @param {string} [parentId] 父代理 id;给了就写 `header.parentSession`(默认连 `origin='subagent'` 一起写)。
     * @param {{status?:string, pending?:boolean, origin?:string, parentSession?:string}} [over]
     *   `origin='subagent'` + 不给 parentSession ⇒ 模拟"父链读不到"的能力缺失形态。
     * @returns {{id:string, session:object, status:string, inbox:object}} 代理实例。
     */
    enter(id, parentId, over = {}) {
      const { status = 'idle', pending = false } = over
      const parentSession = over.parentSession !== undefined ? over.parentSession : parentId
      const origin = over.origin !== undefined ? over.origin : (parentSession === undefined ? undefined : 'subagent')
      const header = { id }
      if (parentSession !== undefined) header.parentSession = parentSession
      if (origin !== undefined) header.origin = origin
      const agent = {
        id,
        session: { id, header },
        status,
        inbox: { nextTurn: pending ? [{ id: `${id}-pending-turn` }] : [], nextStep: [] },
      }
      agents.set(id, { agent }) // rc.3 的 entry:没有 owner
      return agent
    },
    removeAgent(id) { const entry = agents.get(id); agents.delete(id); return entry?.agent },
    setStatus(agent, status) {
      if (agent.status === status) return
      agent.status = status
      emit('agent/status', { agent, status })
    },
    emitStatus(agent, status) { emit('agent/status', { agent, status }) },
    breakAgentsList(broken) { state.agentsListThrows = broken === true },
  }
}

test('rc.3 装载自检:isOwnedBy 缺失 ⇒ 不再强制 observeOnly,并明确打"能力缺失"', async () => {
  const host = makeRc3Host()
  host.enter('p1')
  const mod = await loadPlugin()
  mod.apply(host.ctx, {})

  // ① 归属能力缺失要说清楚(这是 warn,不是静默)
  assert.match(host.text(), /归属能力缺失\(rc\.3 形态\):ctx\.agents\.isOwnedBy 不存在/)
  assert.match(host.text(), /改用本插件的 owner 表 \+ 会话父链/)
  assert.match(host.text(), /不因此降级 observeOnly/)
  // ② 自检行如实标注归属来源,且 agents 服务仍判"可用"
  assert.match(host.text(), /自检:goals 服务=可用 agents 服务=可用 归属判定=owner 表 \+ 父链\(isOwnedBy 缺失\)/)
  // ③ 关键:不再写"强制 observeOnly"这一行
  assert.ok(!host.text().includes('强制 observeOnly'), `rc.3 仍被强制 observeOnly:${host.text()}`)
  // ④ 引擎确实在跑:看门狗挂上、扫描完成
  assert.match(host.text(), /看门狗已挂:每 30000ms/)
  assert.match(host.text(), /装载扫描完成:活代理 1 个/)
})

test('rc.3 门控仍生效:父链子代理在跑 + 父代理 idle ⇒ disarm(旧实现在这里静默 observeOnly)', async () => {
  const host = makeRc3Host()
  const p1 = host.enter('p1')
  const mod = await loadPlugin()
  mod.apply(host.ctx, {})

  // 子代理只靠会话头登记归属:parentSession=p1、origin=subagent;注册表 entry 里没有 owner
  host.enter('c1', 'p1', { status: 'running' })
  host.setStatus(p1, 'running')
  host.setStatus(p1, 'idle')

  assert.deepEqual(host.calls, ['disarm:p1'], 'rc.3:父链判定必须仍然压住门(旧实现 canAgents=false ⇒ observeOnly ⇒ 不压)')
  assert.equal(host.state.activation, 'disarmed')
  assert.match(host.text(), /disarm\[agent\/status:idle\] agent=p1 goal=goal-1 rev=3 在飞子代理=1/)
  assert.equal(mod.__internals.CLAIMS.size, 1, '必须有 claim,否则没人负责放行')
  assert.equal(mod.__internals.OWNERS.get('c1'), 'p1', 'owner 表要学到父链给出的归属')
})

test('rc.3 fork 不是孩子:origin=fork 的会话即使 parentSession 指向父代理也不得压门', async () => {
  const host = makeRc3Host()
  const p1 = host.enter('p1')
  const mod = await loadPlugin()
  mod.apply(host.ctx, {})

  // fork 与 subagent 的唯一差别是 origin:fork 是独立会话,不是委派出来的孩子。
  // 这条分支必须有用例钉住 —— 去掉 lineageParentOf 里的 origin 判据时,本用例应转红。
  host.enter('f1', 'p1', { status: 'running', origin: 'fork' })
  host.setStatus(p1, 'running')
  host.setStatus(p1, 'idle')

  assert.deepEqual(host.calls, [], 'rc.3:fork 不得被当成孩子(否则源会话被无谓 disarm)')
  assert.equal(host.state.activation, 'armed')
  assert.equal(mod.__internals.CLAIMS.size, 0)
  assert.equal(mod.__internals.OWNERS.has('f1'), false, 'fork 不应写进归属缓存')
  assert.match(host.text(), /确实不归属 agent=f1:无父链、也不在 owner 表/)

  // 对照:同一个 parentSession 的 subagent 仍然压门(证明不是"有 parentSession 就一律不认")
  host.enter('c1', 'p1', { status: 'running' })
  host.setStatus(p1, 'running')
  host.setStatus(p1, 'idle')
  assert.deepEqual(host.calls, ['disarm:p1'], 'rc.3:subagent 仍压门')
})

test('rc.3 生命周期:孩子还在跑 ⇒ hold;摘除 ⇒ resume;孙代理仍算在飞', async () => {
  const host = makeRc3Host()
  const p1 = host.enter('p1')
  const mod = await loadPlugin()
  mod.apply(host.ctx, {})

  host.enter('c1', 'p1', { status: 'running' })
  host.setStatus(p1, 'running')
  host.setStatus(p1, 'idle')
  assert.deepEqual(host.calls, ['disarm:p1'])

  // 孩子结算事件,但它仍在跑 ⇒ hold(claim 不交还)
  host.emit('subagent/end', { runId: 'r1', provider: 'spawn', id: 'c1', local: true, stopReason: 'completed' })
  assert.deepEqual(host.calls, ['disarm:p1'], 'rc.3:孩子还在飞 ⇒ hold')

  // 摘除 ⇒ 放行
  const c1 = host.removeAgent('c1')
  host.emit('agent/disposed', { agent: c1 })
  assert.deepEqual(host.calls, ['disarm:p1', 'resume:p1:goal-1:rev3'])
  assert.match(host.text(), /re-arm\[agent\/disposed:c1\] agent=p1 goal=goal-1 rev=3 在飞子代理=0 依据=children-settled/)
  assert.equal(mod.__internals.CLAIMS.size, 0)

  // 孙代理:孩子自己 idle,但名下还有在跑的孙子 ⇒ 孩子仍算在飞(判据没变)
  host.enter('c2', 'p1', { status: 'idle' })
  host.enter('g1', 'c2', { status: 'running' })
  host.setStatus(p1, 'running')
  host.setStatus(p1, 'idle')
  assert.deepEqual(host.calls, ['disarm:p1', 'resume:p1:goal-1:rev3', 'disarm:p1'], 'rc.3:父链两层的孙代理仍压门')
  assert.equal(mod.__internals.OWNERS.get('g1'), 'c2')
})

test('rc.3 归属:能力缺失(origin=subagent 但无父链)走 warn;确实不归属(根代理)只记 debug', async () => {
  const host = makeRc3Host()
  const p1 = host.enter('p1') // 根代理:确实不归属任何人
  host.enter('orphan', undefined, { status: 'running', origin: 'subagent' }) // 是子代理,但父链读不到
  const mod = await loadPlugin()
  mod.apply(host.ctx, {})

  assert.match(
    host.text(),
    /归属未知\(能力缺失\) agent=orphan:会话头 origin=subagent 但读不到可用父链 ⇒ 这个孩子不会压任何父代理的门;这不是"确实不归属"/,
  )
  assert.match(host.text(), /确实不归属 agent=p1:无父链、也不在 owner 表/)
  // 能力缺失**不改变**判定方向:孤儿孩子不归给任何人,也不把门无故打开或按住
  assert.deepEqual(host.calls, [])

  // 真孩子一来,门控照常(证明"能力缺失"没有被当成"整场失灵")
  host.enter('c1', 'p1', { status: 'running' })
  host.setStatus(p1, 'running')
  host.setStatus(p1, 'idle')
  assert.deepEqual(host.calls, ['disarm:p1'])
  assert.equal(mod.__internals.CLAIMS.size, 1)
})

test('rc.3 判据不变:已结算仍驻留的孩子不压门;活代理表读不到仍然不判定', async () => {
  const host = makeRc3Host()
  const p1 = host.enter('p1')
  const mod = await loadPlugin()
  mod.apply(host.ctx, {})

  // 孩子已结算(status=idle、inbox 空、名下无后代)⇒ 不压门
  host.enter('c1', 'p1', { status: 'idle' })
  host.setStatus(p1, 'running')
  host.setStatus(p1, 'idle')
  assert.deepEqual(host.calls, [], 'rc.3:结算后的孩子不再压门')
  assert.match(host.text(), /不压住\[agent\/status:idle\] agent=p1 goal=goal-1:名下 1 个子代理都已结算/)

  // M2:活代理表读不到 ⇒ 本 tick 不判定
  host.enter('c2', 'p1', { status: 'running' })
  host.breakAgentsList(true)
  host.setStatus(p1, 'running')
  host.setStatus(p1, 'idle')
  assert.deepEqual(host.calls, [], 'rc.3:读不到活代理表时不得动手')
  host.breakAgentsList(false)
  host.setStatus(p1, 'running')
  host.setStatus(p1, 'idle')
  assert.deepEqual(host.calls, ['disarm:p1'])
})
