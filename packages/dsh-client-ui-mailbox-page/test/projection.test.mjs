/**
 * mailbox 会话投影单元的单测。
 *
 * 投影是「模型/页面写进会话日志 → 客户端 useProjection('mailbox') 读到」的唯一通道,
 * 所以它的三条契约必须钉住:
 *   1. key 固定是 'mailbox'(客户端按它订阅,写错就永远收不到帧);
 *   2. 折叠 = 最后一条赢(记录带的是整块快照,不是增量);
 *   3. **与信箱无关的事件必须返回同一个引用**(注册表靠 Object.is 跳过下游工作,
 *      每次返回新对象会让整个 Web 客户端每来一个事件就重渲染一次)。
 *
 * 跑法:`node --test test/projection.test.mjs`。
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { RECORD_TYPE, createThread, emptyBoard } from '../lib/mailbox.js'
import { PROJECTION_KEY, createMailboxProjection } from '../lib/projection.js'

test('key 是 mailbox,且每次注册给一份新对象(注册表按 key 共享单元)', () => {
  assert.equal(PROJECTION_KEY, 'mailbox')
  const first = createMailboxProjection()
  const second = createMailboxProjection()
  assert.equal(first.key, 'mailbox')
  assert.notEqual(first, second)
  assert.equal(first.stateVersion, 1)
})

test('init 是空信箱,且不共享引用', () => {
  const projection = createMailboxProjection()
  const a = projection.init()
  const b = projection.init()
  assert.deepEqual(a, { threads: [] })
  assert.notEqual(a, b)
  assert.notEqual(a.threads, b.threads)
})

test('无关事件返回同一个引用(不制造无谓的帧)', () => {
  const projection = createMailboxProjection()
  const state = projection.init()
  assert.equal(projection.apply(state, null), state)
  assert.equal(projection.apply(state, 'x'), state)
  assert.equal(projection.apply(state, {}), state)
  // 类型对但ignorable不是 true:宿主会在提交前标记,没标记的不认
  assert.equal(projection.apply(state, { type: RECORD_TYPE, data: { threads: [] } }), state)
  assert.equal(projection.apply(state, { ignorable: true, type: 'plugin:other/x', data: {} }), state)
})

test('折叠 = 最后一条赢:每条记录都是整块快照', () => {
  const projection = createMailboxProjection()
  const first = createThread(emptyBoard(), { text: '第一个串', at: 1000 })
  const second = createThread(first.board, { text: '第二个串', at: 2000 })

  const one = projection.apply(projection.init(), { ignorable: true, type: RECORD_TYPE, data: first.board })
  assert.equal(one.threads.length, 1)
  assert.equal(one.threads[0].subject, '第一个串')

  const two = projection.apply(one, { ignorable: true, type: RECORD_TYPE, data: second.board })
  assert.equal(two.threads.length, 2)
  assert.equal(two.threads[1].subject, '第二个串')
  // 记录里的数组顺序是创建序(排序只发生在读取层)
  assert.deepEqual(two.threads.map((thread) => thread.id), [first.thread.id, second.thread.id])
})

test('脏记录折成空板而不是抛错(坏数据不该把整页打挂)', () => {
  const projection = createMailboxProjection()
  const state = projection.apply(projection.init(), { ignorable: true, type: RECORD_TYPE, data: 'nope' })
  assert.deepEqual(state, { threads: [] })
})

test('wire:视图就是宿主状态本身(同一引用),且不进会话列表摘要', () => {
  const projection = createMailboxProjection()
  const state = { threads: [] }
  assert.equal(projection.wire.view(state), state)
  assert.equal(projection.wire.summary, false)
  assert.equal(typeof projection.wire.viewSchema.parse, 'function')
  assert.equal(projection.wire.viewSchema.parse('任意'), '任意')
  assert.equal(typeof projection.stateSchema.parse, 'function')
})
