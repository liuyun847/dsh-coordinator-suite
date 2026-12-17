/**
 * dsh-client-ui-taskboard-page 的加载、布局、交互单测。
 *
 * 客户端包**没有构建步骤**:宿主把包内 lib/client.js 原样当 bundle 经 /plugins 发给浏览器,
 * 浏览器用 window.__ModuleLoader__ 执行它。所以这里的"能构建/加载"= 在假模块表下真执行这份
 * bundle,断言它注册的插槽坐标(conversation.view + id taskboard + order 5 + label 任务;
 * 第八轮另加 conversation.session.header.actions + id taskboard-waiting + order 30)、
 * 第四轮的两列布局 / 默认展开与收起记忆 / 无状态按钮 / 已完成输入框 / 「任务看板-待决策-N」胶囊
 * 第十七轮:创建任务表单(去图片/待决策、任务标签、粘贴提示、textarea 自动增高)与自动折叠
 * (第十二轮起该胶囊还能点:点一下 store.actions.setView('taskboard') 切到「任务」页签)。
 *
 * 跑法:node --test test/
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
const BUNDLE = join(HERE, '..', 'lib', 'client.js')

/** 假的 react:createElement + useState(可被下面的小渲染器替换成有状态的版本)。 */
function fakeReact() {
  const calls = []
  return {
    calls,
    createElement(type, props, ...children) {
      const element = { type, props: props ?? {}, children: children.flat(Infinity).filter((child) => child !== null && child !== undefined) }
      calls.push(element)
      return element
    },
    useState(initial) {
      return [typeof initial === 'function' ? initial() : initial, () => {}]
    },
  }
}

/** 在深度优先遍历里找元素。 */
function findAll(node, predicate, out = []) {
  if (node === null || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const entry of node) findAll(entry, predicate, out)
    return out
  }
  if (predicate(node)) out.push(node)
  for (const child of node.children ?? []) findAll(child, predicate, out)
  return out
}

/** 取元素树里的全部文本。 */
function textOf(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return (node.children ?? []).map(textOf).join('')
}

let cached

/**
 * 在假模块表下执行 bundle,拿到 factory 产出(ESM 只执行一次,结果缓存)。
 * @returns {Promise<{exports: object, spec: object, react: object}>} 结果。
 */
async function loadBundle() {
  if (cached !== undefined) return cached
  const react = fakeReact()
  let spec
  globalThis.window = {
    __ModuleLoader__: {
      load(candidate) {
        spec = candidate
      },
    },
  }
  await import(new URL('../lib/client.js', import.meta.url).href)
  assert.ok(spec !== undefined, 'bundle 没有调用 window.__ModuleLoader__.load')
  const exports = spec.factory((name) => {
    assert.equal(name, 'react')
    return react
  })
  cached = { exports, spec, react }
  return cached
}

// 2026-12-09:草稿图片缓存是模块级状态(切页签要靠它),用例之间必须清掉,否则上一个用例贴的图会"漏"到下一个用例。
test.beforeEach(async () => {
  const { exports } = await loadBundle()
  exports.__internals.clearDraftImages()
})

/** 假 localStorage(只实现页面用到的三个方法)。 */
function fakeStorage() {
  const map = new Map()
  return {
    get length() { return map.size },
    key(index) { return [...map.keys()][index] ?? null },
    getItem(key) { return map.has(String(key)) ? map.get(String(key)) : null },
    setItem(key, value) { map.set(String(key), String(value)) },
    removeItem(key) { map.delete(String(key)) },
    clear() { map.clear() },
    dump() { return Object.fromEntries(map) },
  }
}

/**
 * 装一个假 localStorage 并跑一段断言,结束后还原。
 * @param {(storage: object) => Promise<void>|void} run 断言体。
 * @returns {Promise<object>} 该 storage(便于事后检查)。
 */
async function withStorage(run) {
  const storage = fakeStorage()
  const previous = globalThis.window.localStorage
  globalThis.window.localStorage = storage
  try {
    await run(storage)
  } finally {
    globalThis.window.localStorage = previous
  }
  return storage
}

/** 装一个假 fetch,记录请求并回一个成功响应。 */
async function withFetch(run, responseBody) {
  const seen = []
  const original = globalThis.fetch
  const body = responseBody ?? { ok: true, view: { tasks: [] } }
  globalThis.fetch = (url, init) => {
    seen.push({ url, init })
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }))
  }
  try {
    await run()
    await new Promise((resolve) => setImmediate(resolve))
  } finally {
    globalThis.fetch = original
  }
  return seen
}

/** 让微任务跑干净。 */
async function flush() {
  await new Promise((resolve) => setImmediate(resolve))
}

/**
 * 一个够用的小渲染器:把假 react 的 useState 换成**有状态**版本,setter 触发同步重渲染。
 * 这样能测"输入 → 点按钮 → 状态更新"的整条链路(不需要真 React)。
 * @param {object} react 假 react 模块。
 * @param {Function} Page 组件。
 * @param {object} props 组件 props。
 * @returns {{tree: () => object, setState: Function}} 当前树读取器。
 */
function mount(react, Page, props) {
  const baseUseState = react.useState
  const states = []
  let current
  function render() {
    let cursor = 0
    const original = react.useState
    react.useState = (initial) => {
      const index = cursor
      cursor += 1
      if (states.length <= index) states[index] = typeof initial === 'function' ? initial() : initial
      return [states[index], (value) => {
        states[index] = typeof value === 'function' ? value(states[index]) : value
        render()
      }]
    }
    try {
      current = Page(props)
    } finally {
      react.useState = original
    }
    return current
  }
  render()
  return {
    tree: () => current,
    rerender: render,
    states,
    baseUseState,
  }
}

/**
 * 点开一张默认折叠的归档卡片(按任务 id);返回同一个 mounted。
 * @param {object} mounted mount() 的返回值。
 * @param {string} taskId 任务 id。
 * @returns {object} 同一个 mounted。
 */
function expandTaskCard(mounted, taskId) {
  const card = findAll(mounted.tree(), (node) => node.props && node.props['data-task-id'] === taskId)[0]
  assert.ok(card, '找得到任务卡 ' + taskId)
  const row = findAll(card, (node) => node.type === 'div' && node.props && node.props.role === 'button')[0]
  assert.ok(row, '任务 ' + taskId + ' 有可点的行')
  row.props.onClick()
  return mounted
}

/**
 * 协调者会话的 props(投影 agentPreset = coordinator,默认展示完整看板)。
 * @param {object} view taskboard 投影值。
 * @param {string} [sessionId] 会话 id。
 * @returns {object} props。
 */
function coordProps(view, sessionId = 's1') {
  return {
    sessionId,
    useProjection: (key) => (key === 'agentPreset' ? 'coordinator' : view),
  }
}

/** 一份覆盖三档状态、子任务与两类决策项的视图。 */
function sampleView() {
  return {
    tasks: [
      {
        id: 't-1',
        title: '进行中的',
        status: 'doing',
        updatedAt: 300,
        subtasks: [
          { id: 's-1', status: 'doing', line: '写代码' },
          { id: 's-2', status: 'suspended', line: '等接口' },
        ],
        decisions: [
          { id: 'd-1', subtaskId: 's-1', text: '放哪一页?', status: 'open', conclusion: '', options: [{ label: '第四页', value: 'p4' }] },
          { id: 'd-2', subtaskId: 's-2', text: '要通知吗?', status: 'open', conclusion: '', options: [] },
        ],
      },
      { id: 't-2', title: '挂起的', status: 'suspended', updatedAt: 200, subtasks: [], decisions: [] },
      {
        id: 't-3',
        title: '完成的',
        status: 'done',
        updatedAt: 100,
        subtasks: [{ id: 's-9', status: 'done', line: '收尾' }],
        decisions: [{ id: 'd-9', subtaskId: 's-9', text: '定了吗?', status: 'settled', conclusion: '定了', options: [] }],
      },
    ],
  }
}

test('bundle 能被假模块表加载,并导出 apply / inject', async () => {
  const { exports, spec } = await loadBundle()
  assert.equal(spec.id, 'dsh-client-ui-taskboard-page', '模块 id 必须等于包名')
  assert.equal(typeof spec.factory, 'function')
  assert.equal(typeof exports.apply, 'function')
  assert.deepEqual(exports.inject, ['slots'])
})

test('注册:conversation.view 页签(taskboard/5/任务)+ 会话头胶囊(header.actions/taskboard-waiting/30)', async () => {
  const { exports } = await loadBundle()
  const registered = []
  const injected = []
  const slots = {
    inject(name, callback) {
      injected.push(name)
      callback()
    },
    register(options, component) {
      registered.push({ options, component })
      return () => {}
    },
  }
  exports.apply({ get: (name) => (name === 'slots' ? slots : undefined) })
  assert.deepEqual(injected, ['conversation.view', 'conversation.session.header.actions'])
  assert.equal(registered.length, 2)
  const tab = registered.find((entry) => entry.options.name === 'conversation.view')
  assert.equal(tab.options.id, 'taskboard')
  assert.equal(tab.options.order, 5)
  assert.equal(tab.options.label, '任务')
  assert.equal(typeof tab.component, 'function')
  const header = registered.find((entry) => entry.options.name === 'conversation.session.header.actions')
  assert.equal(header.options.id, 'taskboard-waiting')
  assert.equal(header.options.order, 30)
  assert.equal(header.options.label, undefined, '胶囊文案由组件自己渲染,不走 label')
  assert.equal(typeof header.component, 'function')
  assert.equal(exports.__internals.ROUTE, '/api/taskboard/write')
  assert.equal(exports.__internals.PROJECTION_KEY, 'taskboard')
  assert.equal(exports.__internals.HEADER_SLOT, 'conversation.session.header.actions')
  assert.equal(exports.__internals.HEADER_SLOT_ID, 'taskboard-waiting')
  assert.equal(exports.__internals.HEADER_SLOT_ORDER, 30)
  assert.equal(exports.__internals.PAGE_HEADER, 'x-taskboard-client')
  assert.equal(exports.__internals.PAGE_MARKER, 'page')
})

test('待决策胶囊:数 open 决策项 → 「任务看板-待决策-2」;拿不到会话 store 时退回只读 span', async () => {
  const { exports } = await loadBundle()
  const view = sampleView()
  const tree = exports.__internals.WaitingCapsule({ useProjection: (key) => (key === 'taskboard' ? view : undefined) })
  assert.equal(tree.type, 'span')
  assert.equal(textOf(tree), '任务看板-待决策-2')
  assert.equal(tree.props['aria-label'], '任务看板-待决策-2')
  assert.equal(tree.props['data-taskboard-waiting'], '2')
  assert.equal(tree.props.role, 'status')
  assert.match(tree.props.title, /有 2 项待你拍板/)
  assert.match(tree.props.title, /「任务」页签/)
  assert.equal(tree.props.onClick, undefined)
  assert.equal(tree.props.onKeyDown, undefined)
  assert.equal(tree.props.style.pointerEvents, undefined)
})

test('待决策胶囊:拿到会话 store 的 actions 就渲染成可点按钮 —— 点一下 setView(任务),文案与计数不变', async () => {
  const { exports } = await loadBundle()
  const view = sampleView()
  const calls = []
  const actions = { setView: (id) => calls.push(id) }
  const tree = exports.__internals.WaitingCapsule({ useProjection: () => view, actions })
  assert.equal(tree.type, 'button')
  assert.equal(tree.props.type, 'button', '原生 button:Enter/Space 由浏览器给出')
  assert.equal(textOf(tree), '任务看板-待决策-2')
  assert.equal(tree.props['data-taskboard-waiting'], '2')
  assert.equal(tree.props['data-taskboard-waiting-jump'], '')
  assert.equal(tree.props['aria-label'], '任务看板-待决策-2，打开「任务」页签')
  assert.match(tree.props.title, /查看任务看板/)
  assert.equal(tree.props.style.cursor, 'pointer', '悬停要是手型')
  assert.ok(parseInt(tree.props.style.minHeight, 10) >= 32, '可点区域高度 ≥32px')
  assert.ok(parseInt(tree.props.style.minWidth, 10) >= 32, '可点区域宽度 ≥32px')
  assert.equal(tree.props.onKeyDown, undefined, '不自己拦键,免得 Enter/Space 触发两次')
  tree.props.onClick()
  assert.deepEqual(calls, ['taskboard'], '只写页签选中态,不动看板数据')
  // 点完还是同一枚胶囊:N 只跟投影走
  const again = exports.__internals.WaitingCapsule({ useProjection: () => view, actions })
  assert.equal(textOf(again), '任务看板-待决策-2')
  assert.equal(again.props['data-taskboard-waiting'], '2')
})

test('注册:会话头座位带 ui-conversation 的会话 store 句柄(从 slots.entries 的 options.store 读)', async () => {
  const { exports } = await loadBundle()
  const store = { create: () => ({ actions: {} }) }
  const registered = []
  const slots = {
    entries(name) {
      return name === 'conversation.session.header' ? [{ store, options: { name } }] : []
    },
    inject(name, callback) { callback() },
    register(options, component) { registered.push({ options, component }); return () => {} },
  }
  exports.apply({ get: (name) => (name === 'slots' ? slots : undefined) })
  const header = registered.find((entry) => entry.options.name === 'conversation.session.header.actions')
  assert.equal(header.options.store, store, '要把会话 store 句柄一起注册进去,组件才拿到 actions')
  const tab = registered.find((entry) => entry.options.name === 'conversation.view')
  assert.equal(tab.options.store, undefined, '页签座位自己不挂 store')
})

test('会话 store 句柄探测:header 缺席就从 conversation.session 找;没有 store 的注册项跳过;读不到就给 undefined', async () => {
  const { exports } = await loadBundle()
  const probe = exports.__internals.conversationStoreHandle
  assert.equal(probe(undefined), undefined)
  assert.equal(probe({}), undefined)
  assert.equal(probe({ entries() { return undefined } }), undefined)
  const store = { create: () => ({ actions: {} }) }
  const onlySession = {
    entries(name) {
      if (name === 'conversation.session.header') return [{ options: { name } }]
      if (name === 'conversation.session') return [{ options: { name } }, { store, options: { name } }]
      return []
    },
  }
  assert.equal(probe(onlySession), store, 'header 没有就往下找会话的')
  const throwing = { entries() { throw new Error('slot 还没声明') } }
  assert.equal(probe(throwing), undefined, '读注册表抛错时按拿不到处理,不把座位带崩')
})

test('待决策胶囊:N=0 与投影缺失时整个不渲染(返回 null,不占位)', async () => {
  const { exports } = await loadBundle()
  const Capsule = exports.__internals.WaitingCapsule
  assert.equal(Capsule({ useProjection: () => undefined }), null)
  assert.equal(Capsule({}), null)
  assert.equal(Capsule({ useProjection: () => ({ tasks: [] }) }), null)
  assert.equal(Capsule({ useProjection: () => ({ tasks: [{ decisions: [{ status: 'settled' }] }] }) }), null)
})

test('待决策胶囊口径(第十四轮):N = 进行中任务的 open 之和;答完一项重渲染 2→1', async () => {
  const { exports } = await loadBundle()
  const { WaitingCapsule, openDecisionTotal, openDecisionTotalOfDoing, TaskboardPage } = exports.__internals
  const view = sampleView()
  // sampleView:doing t-1 带 2 条 open;suspended t-2 不带;done t-3 只有 settled
  assert.equal(view.tasks.reduce((sum, task) => sum + (task.decisions ?? []).filter((item) => item.status === 'open').length, 0), 2)
  assert.equal(openDecisionTotal(view.tasks), 2)
  assert.equal(openDecisionTotalOfDoing(view.tasks), 2)
  await withStorage(async () => {
    const page = TaskboardPage(coordProps(view))
    assert.match(textOf(page), /未决 2/)
    assert.equal(textOf(WaitingCapsule({ useProjection: () => view })), '任务看板-待决策-2')
  })
  // 模拟答完 d-1 后宿主写回、投影帧到达:同一组任务里少一条 open,下一次渲染就少一。
  const answered = {
    tasks: view.tasks.map((task) => ({
      ...task,
      decisions: (task.decisions ?? []).map((item) => (item.id === 'd-1' ? { ...item, status: 'settled', conclusion: '第四页' } : item)),
    })),
  }
  assert.equal(openDecisionTotal(answered.tasks), 1)
  assert.equal(openDecisionTotalOfDoing(answered.tasks), 1)
  const after = WaitingCapsule({ useProjection: () => answered })
  assert.equal(textOf(after), '任务看板-待决策-1')
  assert.equal(after.props['data-taskboard-waiting'], '1')
})

test('待决策胶囊口径(第十四轮):非 doing 任务的未决项不计入 —— 1 进行中带 2 + 1 挂起带 1 ⇒ 胶囊 2(不是 3)', async () => {
  const { exports } = await loadBundle()
  const { WaitingCapsule, openDecisionTotal, openDecisionTotalOfDoing, TaskboardPage } = exports.__internals
  const view = {
    tasks: [
      {
        id: 't-doing', title: '进行中的任务', status: 'doing', updatedAt: 300,
        subtasks: [{ id: 's-doing', status: 'doing', line: '在做' }],
        decisions: [
          { id: 'd-a', subtaskId: 's-doing', text: '进行中任务的未决 1', status: 'open', conclusion: '', options: [] },
          { id: 'd-b', subtaskId: 's-doing', text: '进行中任务的未决 2', status: 'open', conclusion: '', options: [] },
        ],
      },
      {
        id: 't-susp', title: '挂起的任务', status: 'suspended', updatedAt: 200,
        subtasks: [{ id: 's-susp', status: 'done', line: '先放着' }],
        decisions: [{ id: 'd-c', subtaskId: 's-susp', text: '挂起任务里的未决(不算)', status: 'open', conclusion: '', options: [] }],
        suspend: { kind: 'infeasible', reason: '等上游', decisionId: '', at: 1 },
      },
    ],
  }
  // 纯函数:整板 3、进行中 2
  assert.equal(openDecisionTotal(view.tasks), 3, '页头整板口径仍是 3')
  assert.equal(openDecisionTotalOfDoing(view.tasks), 2, '胶囊口径只数 doing 的 2 条')
  // 胶囊只看 doing:文案与 data 属性都是 2
  const capsule = WaitingCapsule({ useProjection: () => view })
  assert.equal(textOf(capsule), '任务看板-待决策-2')
  assert.equal(capsule.props['data-taskboard-waiting'], '2', '必须是 2,不是 3')
  assert.match(capsule.props.title, /进行中的任务有 2 项待你拍板/)
  // 页头仍显示整板的「未决 3」—— 两个口径故意不同,并已写进注释/README
  await withStorage(async () => {
    const page = TaskboardPage(coordProps(view))
    assert.match(textOf(page), /未决 3/, '页头保持整板口径')
    assert.match(textOf(page), /挂起 1/)
    assert.equal(textOf(page).includes('挂起 1(已归档)'), false, '挂起已不再叫「已归档」')
  })
  // 把挂起任务改成进行中:同样的 3 条 open 全部变成"进行中",胶囊才变成 3
  const promoted = { tasks: view.tasks.map((task) => (task.id === 't-susp' ? { ...task, status: 'doing', suspend: undefined } : task)) }
  assert.equal(openDecisionTotalOfDoing(promoted.tasks), 3)
  assert.equal(textOf(WaitingCapsule({ useProjection: () => promoted })), '任务看板-待决策-3')
})

test('openDecisionTotalOfDoing:空板 / 非数组 / 缺 status 都按 0;done 也不计', async () => {
  const { exports } = await loadBundle()
  const { openDecisionTotalOfDoing } = exports.__internals
  assert.equal(openDecisionTotalOfDoing(undefined), 0)
  assert.equal(openDecisionTotalOfDoing(null), 0)
  assert.equal(openDecisionTotalOfDoing([]), 0)
  assert.equal(openDecisionTotalOfDoing([{ status: 'done', decisions: [{ status: 'open' }] }]), 0)
  assert.equal(openDecisionTotalOfDoing([{ decisions: [{ status: 'open' }] }]), 0, '没有 status 的脏数据不算 doing')
  assert.equal(openDecisionTotalOfDoing([{ status: 'doing', decisions: [{ status: 'open' }, { status: 'settled' }] }]), 1)
})

test('默认折叠(第十七轮):进行中 / 挂起展开;已完成 / 已归档默认折叠,行上写「展开」', async () => {
  const { exports } = await loadBundle()
  await withStorage(async () => {
    const tree = exports.__internals.TaskboardPage(coordProps(sampleView()))
    const details = findAll(tree, (node) => node.props && node.props['data-task-detail'] !== undefined)
    assert.equal(details.length, 2, '进行中 t-1 与挂起 t-2 都展开')
    const rows = findAll(tree, (node) => node.props && node.props['data-task-expanded'] !== undefined)
    assert.deepEqual(rows.map((node) => node.props['data-task-expanded']), ['1', '1', '0'], '挂起不是「已完成」,不默认折叠;完成 t-3 折叠')
    assert.equal(textOf(tree).includes('收起'), true, '进行中/挂起卡片有「收起」')
    assert.equal(textOf(tree).includes('展开'), true, '完成卡片有「展开」')
    // 历史卡片默认不渲染详情;折叠时也不显示「已完成」卡片底部的追加输入框
    assert.equal(findAll(tree, (node) => node.props && node.props['data-task-id'] === 't-3')[0].props['data-task-expanded'], '0')
    assert.equal(findAll(tree, (node) => node.props && node.props['data-task-id'] === 't-3').length, 1)
    const bars = findAll(tree, (node) => node.props && node.props['data-task-append'] !== undefined)
    assert.deepEqual(bars.map((node) => node.props['data-task-append']), ['t-1'], '进行中展开卡片有追加输入框;折叠的完成卡片没有')
  })
})

test('收起记忆:主面板任务按任务 id 记在 localStorage;历史卡片默认折叠不写存储', async () => {
  const { exports } = await loadBundle()
  await withStorage(async (storage) => {
    const internals = exports.__internals
    internals.writeCollapsed('s1', { 't-1': true })
    storage.setItem(internals.COLLAPSED_KEY_PREFIX + 's1', JSON.stringify(['t-1']))
    const tree = internals.TaskboardPage(coordProps(sampleView()))
    const details = findAll(tree, (node) => node.props && node.props['data-task-detail'] !== undefined)
    assert.equal(details.length, 1, 't-1 被记忆收起;挂起 t-2 仍默认展开,完成 t-3 默认折叠')
    const collapsedCard = findAll(tree, (node) => node.props && node.props['data-task-id'] === 't-1')[0]
    assert.equal(collapsedCard.props['data-task-expanded'], '0')
    assert.equal(textOf(collapsedCard).includes('展开'), true)
    // 换一个会话:进行中的收起记忆按会话隔离
    const other = internals.TaskboardPage(coordProps(sampleView(), 's2'))
    assert.equal(findAll(other, (node) => node.props && node.props['data-task-detail'] !== undefined).length, 2, '别的会话展开进行中 t-1 与挂起 t-2')
  })
})

test('点一下卡片就收起并写进 localStorage;再渲染(模拟刷新)仍是收起', async () => {
  const { exports } = await loadBundle()
  await withStorage(async (storage) => {
    const internals = exports.__internals
    const tree = internals.TaskboardPage(coordProps(sampleView()))
    const row = findAll(tree, (node) => node.type === 'div' && node.props.role === 'button' && textOf(node).includes('进行中的'))[0]
    assert.ok(row, '找得到任务行')
    row.props.onClick()
    const raw = storage.getItem(internals.COLLAPSED_KEY_PREFIX + 's1')
    assert.equal(raw, JSON.stringify(['t-1']))
    const again = internals.TaskboardPage(coordProps(sampleView()))
    assert.equal(findAll(again, (node) => node.props && node.props['data-task-detail'] !== undefined).length, 1, 't-1 收起后仍有挂起 t-2 展开')
    // 再点一下展开:记录被删掉
    const rowAgain = findAll(again, (node) => node.type === 'div' && node.props.role === 'button' && textOf(node).includes('进行中的'))[0]
    rowAgain.props.onClick()
    assert.equal(storage.getItem(internals.COLLAPSED_KEY_PREFIX + 's1'), '[]')
  })
})

test('收起状态的纯函数:读/写/翻转;坏 JSON 与取不到 storage 时退化不抛错', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  assert.deepEqual(internals.readCollapsed('s1'), {}, '没有 storage 时读成空 = 全部展开')
  await withStorage(async (storage) => {
    internals.writeCollapsed('s1', { a: true, b: false })
    assert.equal(storage.getItem(internals.COLLAPSED_KEY_PREFIX + 's1'), JSON.stringify(['a']))
    assert.deepEqual(internals.readCollapsed('s1'), { a: true })
    assert.deepEqual(internals.toggleCollapsed({ a: true }, 'a'), {})
    assert.deepEqual(internals.toggleCollapsed({ a: true }, 'b'), { a: true, b: true })
    assert.deepEqual(internals.toggleCollapsed(undefined, 'c'), { c: true })
    storage.setItem(internals.COLLAPSED_KEY_PREFIX + 's1', '{not json')
    assert.deepEqual(internals.readCollapsed('s1'), {})
  })
})

test('收起记忆按会话隔离:state 里是别的会话的记录时,重新读本会话那一份', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  await withStorage(async () => {
    internals.writeCollapsed('s2', { 't-9': true })
    // state 里记的是 s1 的记录,当前是 s2 → 不能把 s1 的收起状态带过来
    assert.deepEqual(internals.collapsedMapFor('s2', { sessionId: 's1', map: { 't-1': true } }), { 't-9': true })
    // 同一会话 → 直接用 state 里那份(不重复读盘)
    const same = { 't-1': true }
    assert.equal(internals.collapsedMapFor('s1', { sessionId: 's1', map: same }), same)
    // state 还没有 → 读本地存储
    assert.deepEqual(internals.collapsedMapFor('s3', undefined), {})
  })
})

test('两列布局(第十一轮):主面板 进行中·挂起(权重 3)、历史 已完成·已归档(done,权重 2),列内按 updatedAt 倒序', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  const view = sampleView()
  view.tasks.push({ id: 't-4', title: '最新的进行中', status: 'doing', updatedAt: 400, subtasks: [], decisions: [] })
  const plan = internals.columnPlan(view.tasks)
  assert.deepEqual(plan.map((column) => column.key), ['active', 'archived'])
  assert.deepEqual(plan.map((column) => column.weight), [3, 2])
  assert.deepEqual(plan.map((column) => column.label), ['进行中 · 待处理挂起', '已完成 · 已归档'])
  // 2026-11-21:挂起(t-2)留在主面板,历史只放完成(t-3)
  assert.deepEqual(plan[0].tasks.map((task) => task.id), ['t-4', 't-1', 't-2'])
  assert.deepEqual(plan[1].tasks.map((task) => task.id), ['t-3'])
  assert.deepEqual(plan[0].counts, { doing: 2, suspended: 1, done: 0 })
  assert.deepEqual(plan[1].counts, { doing: 0, suspended: 0, done: 1 })
  await withStorage(async () => {
    const tree = internals.TaskboardPage(coordProps(view))
    const columns = findAll(tree, (node) => node.props && node.props['data-task-column'] !== undefined)
    assert.deepEqual(columns.map((node) => node.props['data-task-column']), ['active', 'archived'])
    assert.deepEqual(columns.map((node) => node.props['data-task-column-weight']), ['3', '2'])
    assert.equal(columns[0].props.style.flex, '3 1 0')
    assert.equal(columns[1].props.style.flex, '2 1 0')
    assert.deepEqual(columns.map((node) => node.props['data-task-column-total']), ['3', '1'])
    assert.equal(textOf(columns[0].children[0].children[0]), '进行中 · 待处理挂起', '主面板标题要涵盖挂起')
    assert.equal(columns[0].children[0].children[1].props['data-task-column-count'], 'active')
    assert.equal(textOf(columns[0].children[0].children[1]), '3')
    // 历史列不再收挂起,只留「已完成 · 已归档」
    assert.equal(textOf(columns[1].children[0]).includes('已完成 · 已归档'), true)
    assert.equal(textOf(columns[1].children[0]).includes('挂起 1'), false)
    const wrapper = findAll(tree, (node) => node.props && node.props['data-taskboard-columns'] !== undefined)[0]
    assert.equal(wrapper.props['data-taskboard-layout'], 'tabbed', '两列都在 DOM,但用分页切换可见列')
    assert.equal(wrapper.props.style.flexDirection, undefined)
    const leftIds = findAll(columns[0], (node) => node.props && node.props['data-task-id'] !== undefined).map((node) => node.props['data-task-id'])
    assert.deepEqual(leftIds, ['t-4', 't-1', 't-2'])
    const rightIds = findAll(columns[1], (node) => node.props && node.props['data-task-id'] !== undefined).map((node) => node.props['data-task-id'])
    assert.deepEqual(rightIds, ['t-3'])
    // 挂起卡片在主面板,并保留自己的状态属性
    const suspended = findAll(columns[0], (node) => node.props && node.props['data-task-id'] === 't-2')[0]
    assert.equal(suspended.props['data-task-state'], 'suspended')
  })
})

test('窄屏(<900px)退化为单列:同样的两列内容,纵向排列且不再按 3:2 分宽', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  const previous = globalThis.window.innerWidth
  globalThis.window.innerWidth = 800
  try {
    assert.equal(internals.isNarrowViewport(), true)
    await withStorage(async () => {
      const tree = internals.TaskboardPage(coordProps(sampleView()))
      const wrapper = findAll(tree, (node) => node.props && node.props['data-taskboard-columns'] !== undefined)[0]
      assert.equal(wrapper.props['data-taskboard-layout'], 'single')
      assert.equal(wrapper.props.style.flexDirection, 'column')
      const columns = findAll(tree, (node) => node.props && node.props['data-task-column'] !== undefined)
      assert.equal(columns.length, 2)
      // 第十四轮:窄屏列不再按 3:2 分宽,也不做列内滚动(flex:0 0 auto,整块内容区滚)
      for (const column of columns) assert.equal(column.props.style.flex, '0 0 auto')
      for (const column of columns) {
        const list = findAll(column, (node) => node.props && node.props['data-taskboard-column-list'] !== undefined)[0]
        if (list) assert.equal(list.props['data-taskboard-column-scroll'], '0', '窄屏列表不自己滚')
      }
    })
  } finally {
    globalThis.window.innerWidth = previous
  }
  globalThis.window.innerWidth = 1280
  assert.equal(internals.isNarrowViewport(), false)
  globalThis.window.innerWidth = previous
})

test('空列也渲染(计数 0),不是空白页', async () => {
  const { exports } = await loadBundle()
  await withStorage(async () => {
    const tree = exports.__internals.TaskboardPage(coordProps({ tasks: [{ id: 't-1', title: '只有进行中', status: 'doing', updatedAt: 1, subtasks: [], decisions: [] }] }))
    const columns = findAll(tree, (node) => node.props && node.props['data-task-column'] !== undefined)
    assert.deepEqual(columns.map((node) => node.props['data-task-column-total']), ['1', '0'])
    assert.equal(textOf(columns[1]).includes('还没有已完成或已归档的任务'), true)
    assert.equal(textOf(tree).includes('还没有任务'), false)
  })
})

test('分页:默认主面板显示进行中+挂起;历史分页只显示已完成/已归档;切换不发请求', async () => {
  const { exports, react } = await loadBundle()
  await withStorage(async () => {
    const mounted = mount(react, exports.__internals.TaskboardPage, coordProps(sampleView()))
    let tree = mounted.tree()
    assert.equal(findAll(tree, (node) => node.props && node.props['data-taskboard-page'] !== undefined)[0].props['data-taskboard-panel'], 'active')
    const tabs = findAll(tree, (node) => node.props && node.props['data-taskboard-panel-tab'] !== undefined)
    assert.deepEqual(tabs.map((node) => node.props['data-taskboard-panel-tab']), ['active', 'history'])
    const panelCounts = findAll(tree, (node) => node.props && node.props['data-taskboard-panel-count'] !== undefined)
    assert.deepEqual(panelCounts.map((node) => node.props['data-taskboard-panel-count']), ['active', 'history'])
    assert.deepEqual(panelCounts.map((node) => textOf(node)), ['2', '1'])
    assert.deepEqual(tabs.map((node) => textOf(node)), ['进行中 · 待处理挂起2', '已完成 · 已归档1'])
    assert.deepEqual(tabs.map((node) => node.props['aria-selected']), [true, false])

    let columns = findAll(tree, (node) => node.props && node.props['data-task-column'] !== undefined)
    assert.deepEqual(columns.map((node) => node.props['data-taskboard-panel-visible']), ['1', '0'], '默认只显示进行中列')
    assert.equal(columns[0].props.style.display, 'flex', '可见列保留自己的 flex 布局')
    assert.equal(columns[1].props.style.display, 'none', '历史列藏在分页里')
    assert.deepEqual(findAll(columns[0], (node) => node.props && node.props['data-task-id'] !== undefined).map((node) => node.props['data-task-id']), ['t-1', 't-2'])
    assert.deepEqual(findAll(columns[1], (node) => node.props && node.props['data-task-id'] !== undefined).map((node) => node.props['data-task-id']), ['t-3'])

    const historyTab = tabs[1]
    const seen = await withFetch(async () => {
      historyTab.props.onClick()
      await flush()
    })
    assert.equal(seen.length, 0, '切分页只改前端显示,不重新拉投影')
    tree = mounted.tree()
    assert.equal(findAll(tree, (node) => node.props && node.props['data-taskboard-page'] !== undefined)[0].props['data-taskboard-panel'], 'history')
    columns = findAll(tree, (node) => node.props && node.props['data-task-column'] !== undefined)
    assert.deepEqual(columns.map((node) => node.props['data-taskboard-panel-visible']), ['0', '1'], '历史分页只显示已完成/已归档列')
    assert.equal(columns[0].props.style.display, 'none')
    assert.equal(columns[1].props.style.display, 'flex')
    assert.equal(findAll(tree, (node) => node.props && node.props['data-taskboard-panel-tab'] === 'history')[0].props['aria-selected'], true)
    // 历史卡片能展开
    expandTaskCard(mounted, 't-3')
    const done = findAll(mounted.tree(), (node) => node.props && node.props['data-task-id'] === 't-3')[0]
    assert.equal(done.props['data-task-expanded'], '1')
    assert.ok(findAll(done, (node) => node.props && node.props['data-task-detail'] !== undefined).length === 1)
  })
})

test('分页空态:主面板没有进行中/挂起、历史分页没有已完成/已归档时各有提示', async () => {
  const { exports, react } = await loadBundle()
  await withStorage(async () => {
    const onlyDone = mount(react, exports.__internals.TaskboardPage, coordProps({ tasks: [{ id: 't-done', title: '只有完成', status: 'done', updatedAt: 1, subtasks: [], decisions: [] }] }))
    let columns = findAll(onlyDone.tree(), (node) => node.props && node.props['data-task-column'] !== undefined)
    assert.deepEqual(columns.map((node) => node.props['data-task-column-total']), ['0', '1'])
    assert.match(textOf(columns[0]), /没有进行中或待处理的挂起/)

    const onlyDoing = mount(react, exports.__internals.TaskboardPage, coordProps({ tasks: [{ id: 't-doing', title: '只有进行中', status: 'doing', updatedAt: 1, subtasks: [], decisions: [] }] }))
    const historyTab = findAll(onlyDoing.tree(), (node) => node.props && node.props['data-taskboard-panel-tab'] === 'history')[0]
    historyTab.props.onClick()
    columns = findAll(onlyDoing.tree(), (node) => node.props && node.props['data-task-column'] !== undefined)
    assert.deepEqual(columns.map((node) => node.props['data-task-column-total']), ['1', '0'])
    assert.match(textOf(columns[1]), /还没有已完成或已归档的任务/)
  })
})

test('挂起分流:理由仍有效的挂起留主面板;decision 已答/作废的挂起进历史,并标「理由已失效」', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  const view = {
    tasks: [
      { id: 't-doing', title: '进行中', status: 'doing', updatedAt: 500, subtasks: [], decisions: [] },
      {
        id: 't-susp-open', title: '等决策的挂起', status: 'suspended', updatedAt: 400,
        subtasks: [{ id: 's-open', status: 'suspended', line: '等答案' }],
        decisions: [{ id: 'd-open', subtaskId: 's-open', text: '选哪条?', status: 'open', conclusion: '', options: [] }],
        suspend: { kind: 'decision', reason: '', decisionId: 'd-open', at: 1 },
      },
      {
        id: 't-susp-voided', title: '决策已作废的挂起', status: 'suspended', updatedAt: 300,
        subtasks: [{ id: 's-voided', status: 'suspended', line: '旧问题' }],
        decisions: [{ id: 'd-voided', subtaskId: 's-voided', text: '已经答过?', status: 'settled', conclusion: '已作废:方案取消', settledBy: 'model', options: [] }],
        suspend: { kind: 'decision', reason: '', decisionId: 'd-voided', at: 2 },
      },
      { id: 't-inf', title: '不可行挂起', status: 'suspended', updatedAt: 200, subtasks: [], decisions: [], suspend: { kind: 'infeasible', reason: '上游未发布', decisionId: '', at: 3 } },
      { id: 't-done', title: '完成', status: 'done', updatedAt: 100, subtasks: [], decisions: [] },
    ],
  }
  assert.equal(internals.isVoidedSuspendTask(view.tasks[1]), false, '指向 open 决策的挂起仍有效')
  assert.equal(internals.isVoidedSuspendTask(view.tasks[2]), true, '指向 settled 决策的挂起已失效')
  assert.equal(internals.isVoidedSuspendTask(view.tasks[3]), false, 'infeasible 永远算有效')
  const plan = internals.columnPlan(view.tasks)
  assert.deepEqual(plan.map((column) => column.total), [3, 2])
  assert.deepEqual(plan[0].tasks.map((task) => task.id), ['t-doing', 't-susp-open', 't-inf'])
  assert.deepEqual(plan[1].tasks.map((task) => task.id), ['t-susp-voided', 't-done'])
  assert.deepEqual(plan[1].counts, { doing: 0, suspended: 1, done: 1 })
  await withStorage(async () => {
    const tree = internals.TaskboardPage(coordProps(view))
    const tabs = findAll(tree, (node) => node.props && node.props['data-taskboard-panel-tab'] !== undefined)
    assert.deepEqual(tabs.map((node) => textOf(node)), ['进行中 · 待处理挂起3', '已完成 · 已归档2'])
    const voided = findAll(tree, (node) => node.props && node.props['data-task-id'] === 't-susp-voided')[0]
    assert.equal(voided.props['data-task-voided-suspend'], '1')
    assert.equal(voided.props['data-task-state'], 'suspended')
    assert.equal(voided.props['data-task-expanded'], '0', '失效挂起在历史里按历史卡片默认折叠')
    assert.ok(findAll(voided, (node) => node.props && node.props['data-task-voided-badge'] !== undefined).length === 1)
    assert.equal(textOf(voided).includes('理由已失效'), true)
    const open = findAll(tree, (node) => node.props && node.props['data-task-id'] === 't-susp-open')[0]
    assert.equal(open.props['data-task-voided-suspend'], undefined)
    assert.equal(open.props['data-task-expanded'], '1', '仍有效的挂起在主面板默认展开')
  })
})

test('任务级归档 / 删除:无 blocker 一键发 complete-task;删除必须二次确认,确认后才发 delete-task', async () => {
  const { exports, react } = await loadBundle()
  const view = { tasks: [{ id: 't-act', title: '可操作的任务', status: 'doing', updatedAt: 1, subtasks: [], decisions: [] }] }
  await withStorage(async () => {
    const mounted = mount(react, exports.__internals.TaskboardPage, coordProps(view))
    const complete = findAll(mounted.tree(), (node) => node.props && node.props['data-task-complete'] === 't-act')[0]
    assert.ok(complete, '展开态有归档按钮')
    assert.equal(textOf(complete), '归档', '按钮文案已由「标完成」改成「归档」')
    const completeSeen = await withFetch(async () => {
      complete.props.onClick()
      await flush()
    }, { ok: true, changed: true, view: { tasks: [] } })
    assert.equal(completeSeen.length, 1)
    assert.deepEqual(JSON.parse(completeSeen[0].init.body), { sessionId: 's1', op: 'complete-task', taskId: 't-act' })
    assert.match(textOf(mounted.tree()), /已归档「可操作的任务」/)

    // 第一次点删除只进入确认态,不发请求
    let deleteButton = findAll(mounted.tree(), (node) => node.props && node.props['data-task-delete'] === 't-act')[0]
    const accidental = await withFetch(async () => {
      deleteButton.props.onClick()
      await flush()
    }, { ok: true, deleted: true, view: { tasks: [] } })
    assert.equal(accidental.length, 0, '只点删除不能直接删')
    const confirm = findAll(mounted.tree(), (node) => node.props && node.props['data-task-delete-confirm'] === 't-act')[0]
    assert.ok(confirm, '出现确定删除')
    assert.match(textOf(findAll(mounted.tree(), (node) => node.props && node.props['data-task-actions'] === 't-act')[0]), /不可恢复/)
    // 取消后回到普通删除按钮
    findAll(mounted.tree(), (node) => node.props && node.props['data-task-delete-cancel'] === 't-act')[0].props.onClick()
    assert.equal(findAll(mounted.tree(), (node) => node.props && node.props['data-task-delete-confirm'] === 't-act').length, 0)
    // 再点删除并确认,才发 delete-task
    deleteButton = findAll(mounted.tree(), (node) => node.props && node.props['data-task-delete'] === 't-act')[0]
    deleteButton.props.onClick()
    const confirmNow = findAll(mounted.tree(), (node) => node.props && node.props['data-task-delete-confirm'] === 't-act')[0]
    const deleteSeen = await withFetch(async () => {
      confirmNow.props.onClick()
      await flush()
    }, { ok: true, deleted: true, view: { tasks: [] } })
    assert.equal(deleteSeen.length, 1)
    assert.deepEqual(JSON.parse(deleteSeen[0].init.body), { sessionId: 's1', op: 'delete-task', taskId: 't-act' })
    assert.match(textOf(mounted.tree()), /已删除任务「可操作的任务」/)
  })
})

test('归档确认(2026-11-30):有未完成项时点「归档」只进确认态(0 请求),取消回到普通归档;确认后带 force:true', async () => {
  const { exports, react } = await loadBundle()
  const internals = exports.__internals
  const view = {
    tasks: [{
      id: 't-blocked',
      title: '还有活没干完',
      status: 'doing',
      updatedAt: 1,
      subtasks: [
        { id: 's-doing', status: 'doing', line: '还在做的' },
        { id: 's-susp', status: 'suspended', line: '挂起的', suspend: { kind: 'infeasible', reason: '等上游' } },
        // 挂起理由指向已答决策项 ⇒ 宿主按完成算,确认计数里不能算它
        { id: 's-voided', status: 'suspended', line: '理由失效的', suspend: { kind: 'decision', decisionId: 'd-settled' } },
      ],
      decisions: [
        { id: 'd-open', subtaskId: 's-doing', text: '还没定的?', status: 'open', conclusion: '', options: [] },
        { id: 'd-settled', subtaskId: 's-voided', text: '已经答了?', status: 'settled', conclusion: '答了', options: [] },
      ],
    }],
  }
  // 纯函数口径:2 条没完成(s-doing / s-susp,失效那条不算)+ 1 项未定
  assert.deepEqual(internals.archiveBlockerOf(view.tasks[0]), { open: 1, unfinished: 2, total: 3 })
  assert.equal(internals.voidedSuspendReasonOf(view.tasks[0], view.tasks[0].subtasks[2]).voided, true)
  assert.equal(internals.isVoidedSuspendTask(view.tasks[0]), false, '任务级口径不受子任务影响')

  await withStorage(async () => {
    const mounted = mount(react, internals.TaskboardPage, coordProps(view))
    const first = findAll(mounted.tree(), (node) => node.props && node.props['data-task-complete'] === 't-blocked')[0]
    assert.ok(first, '有归档按钮')
    assert.equal(textOf(first), '归档')
    // 第一次点:只进确认态,发 0 个请求
    const accidental = await withFetch(async () => {
      first.props.onClick()
      await flush()
    }, { ok: true, changed: true, view: { tasks: [] } })
    assert.equal(accidental.length, 0, '有未完成项时点归档不能直接发请求')
    const confirm = findAll(mounted.tree(), (node) => node.props && node.props['data-task-archive-confirm'] === 't-blocked')[0]
    assert.ok(confirm, '出现「仍要归档」')
    assert.equal(textOf(confirm), '仍要归档')
    const actionsText = textOf(findAll(mounted.tree(), (node) => node.props && node.props['data-task-actions'] === 't-blocked')[0])
    assert.match(actionsText, /还有 1 项未定、2 条子任务没完成,仍要归档吗\?/, '确认文案要说清还有多少没完成')
    // 确认态里普通归档按钮让位,避免重复点
    assert.equal(findAll(mounted.tree(), (node) => node.props && node.props['data-task-complete'] === 't-blocked').length, 0)
    // 取消 → 回到普通归档按钮,依然 0 请求
    findAll(mounted.tree(), (node) => node.props && node.props['data-task-archive-cancel'] === 't-blocked')[0].props.onClick()
    assert.equal(findAll(mounted.tree(), (node) => node.props && node.props['data-task-archive-confirm'] === 't-blocked').length, 0)
    assert.ok(findAll(mounted.tree(), (node) => node.props && node.props['data-task-complete'] === 't-blocked')[0], '取消后回到归档')
    // 再点归档 → 确认 → 这次带 force:true 发出去
    findAll(mounted.tree(), (node) => node.props && node.props['data-task-complete'] === 't-blocked')[0].props.onClick()
    const confirmNow = findAll(mounted.tree(), (node) => node.props && node.props['data-task-archive-confirm'] === 't-blocked')[0]
    const seen = await withFetch(async () => {
      confirmNow.props.onClick()
      await flush()
    }, { ok: true, changed: true, forced: true, view: { tasks: [] } })
    assert.equal(seen.length, 1)
    assert.deepEqual(JSON.parse(seen[0].init.body), { sessionId: 's1', op: 'complete-task', taskId: 't-blocked', force: true })
    assert.match(textOf(mounted.tree()), /已归档\(越过完成闸门\)「还有活没干完」/)
    assert.equal(findAll(mounted.tree(), (node) => node.props && node.props['data-task-archive-confirm'] === 't-blocked').length, 0, '成功后收起确认态')
  })
})

test('归档确认(2026-11-30):没有未完成项时一键直接归档,不弹确认也不带 force', async () => {
  const { exports, react } = await loadBundle()
  const internals = exports.__internals
  const view = {
    tasks: [{
      id: 't-clean',
      title: '都做完了',
      status: 'doing',
      updatedAt: 1,
      subtasks: [{ id: 's-ok', status: 'done', line: '完成了' }],
      decisions: [{ id: 'd-ok', subtaskId: 's-ok', text: '定了?', status: 'settled', conclusion: '定了', options: [] }],
    }],
  }
  assert.deepEqual(internals.archiveBlockerOf(view.tasks[0]), { open: 0, unfinished: 0, total: 0 })
  await withStorage(async () => {
    const mounted = mount(react, internals.TaskboardPage, coordProps(view))
    const button = findAll(mounted.tree(), (node) => node.props && node.props['data-task-complete'] === 't-clean')[0]
    const seen = await withFetch(async () => {
      button.props.onClick()
      await flush()
    }, { ok: true, changed: true, view: { tasks: [] } })
    assert.equal(seen.length, 1, '无 blocker 时一次点击就发请求')
    assert.deepEqual(JSON.parse(seen[0].init.body), { sessionId: 's1', op: 'complete-task', taskId: 't-clean' }, '不带 force')
    assert.equal(findAll(mounted.tree(), (node) => node.props && node.props['data-task-archive-confirm'] === 't-clean').length, 0)
  })
})

test('关键回归:历史分页追加已完成任务 → reopened 后自动回主面板,任务出现在进行中列', async () => {
  const { exports, react } = await loadBundle()
  const view = {
    tasks: [{ id: 't-done', title: '完成待追加', status: 'done', updatedAt: 1, subtasks: [], decisions: [] }],
  }
  await withStorage(async () => {
    const mounted = mount(react, exports.__internals.TaskboardPage, coordProps(view))
    const historyTab = findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-panel-tab'] === 'history')[0]
    historyTab.props.onClick()
    expandTaskCard(mounted, 't-done')
    let input = findAll(mounted.tree(), (node) => node.props && node.props['data-append-input'] === 't-done')[0]
    assert.ok(input, '历史卡片追加输入框存在')
    input.props.onChange({ target: { value: '历史分页追加一句话' } })
    const submit = findAll(mounted.tree(), (node) => node.props && node.props['data-append-submit'] === 't-done')[0]
    const seen = await withFetch(async () => {
      submit.props.onClick()
      await flush()
    }, { ok: true, created: true, reopened: true, view: { tasks: [] } })
    assert.equal(seen.length, 1)
    assert.equal(JSON.parse(seen[0].init.body).op, 'append-subtask')
    // 宿主回执 reopened → 面板先切回 active
    assert.equal(findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-page'] !== undefined)[0].props['data-taskboard-panel'], 'active')
    assert.match(textOf(mounted.tree()), /任务回到进行中/)
    // 模拟宿主投影更新:任务回到 doing;主面板应出现它,历史列变空
    view.tasks[0].status = 'doing'
    mounted.rerender()
    const columns = findAll(mounted.tree(), (node) => node.props && node.props['data-task-column'] !== undefined)
    assert.deepEqual(columns.map((node) => node.props['data-task-column-total']), ['1', '0'])
    assert.deepEqual(findAll(columns[0], (node) => node.props && node.props['data-task-id'] !== undefined).map((node) => node.props['data-task-id']), ['t-done'])
    assert.equal(columns[1].props.style.display, 'none', '历史分页回到隐藏状态')
  })
})

test('没有通用改状态入口:只剩「挂起」这一个往下的出口,改回进行中 / 改完成的按钮都不存在', async () => {
  const { exports, react } = await loadBundle()
  await withStorage(async () => {
    const mounted = mount(react, exports.__internals.TaskboardPage, coordProps(sampleView()))
    // t-2 挂起默认展开;t-3 完成默认折叠,点开后再检查详情里的只读状态文字
    expandTaskCard(mounted, 't-3')
    const tree = mounted.tree()
    const buttons = findAll(tree, (node) => node.type === 'button')
    // 第四轮口径仍在:没有任何 data-task-status / 状态选择器
    assert.equal(buttons.some((button) => button.props['data-task-status'] !== undefined), false)
    assert.equal(findAll(tree, (node) => node.props && node.props['data-task-status'] !== undefined).length, 0)
    // 第七轮:唯一的状态按钮是「挂起」,且只挂在 doing 条目上、带 data-*-shelve 标记
    const statusLabels = ['待办', '进行中', '待答', '完成', '搁置', '已完成', '恢复', '退回']
    assert.equal(buttons.some((button) => statusLabels.includes(textOf(button))), false, '除挂起外的状态不能是按钮')
    const shelveButtons = buttons.filter((button) => textOf(button) === '挂起' || textOf(button) === '取消挂起')
    assert.equal(shelveButtons.length > 0, true, 'doing 条目上有挂起按钮')
    for (const button of shelveButtons) {
      const marked = button.props['data-task-shelve'] !== undefined || button.props['data-subtask-shelve'] !== undefined
      assert.equal(marked, true, '挂起按钮必须带 data-*-shelve 标记')
    }
    // 只给 doing:t-2 挂起、t-3 完成 → 只有 t-1 的任务行有挂起按钮
    assert.deepEqual(shelveButtons.filter((button) => button.props['data-task-shelve'] !== undefined).map((button) => button.props['data-task-shelve']), ['t-1'])
    assert.deepEqual(shelveButtons.filter((button) => button.props['data-subtask-shelve'] !== undefined).map((button) => button.props['data-subtask-shelve']), ['s-1'])
    // 详情里有只读状态文字
    const readonly = findAll(tree, (node) => node.props && node.props['data-task-state-readonly'] !== undefined)
    assert.equal(readonly.length, 3)
    assert.equal(textOf(readonly[0]).includes('进行中'), true)
    assert.equal(findAll(tree, (node) => node.props && node.props['data-task-state-readonly'] !== undefined && node.type === 'button').length, 0)
    // 纯逻辑层也没有 statusChoices / setStatus / resume 这类入口
    assert.equal(exports.__internals.statusChoices, undefined)
    assert.equal(exports.__internals.setStatus, undefined)
    assert.equal(exports.__internals.resumeTask, undefined)
  })
  const source = readFileSync(BUNDLE, 'utf8')
  assert.equal(source.includes('data-task-status'), false)
  assert.equal(source.includes("op: 'set-status'"), false)
  assert.equal(source.includes('STATUS_CHOICES'), false)
  // 人侧唯一的写状态 op 是 shelve(理由必填)
  assert.equal(source.includes("op: 'shelve'"), true)
  assert.equal(source.includes('data-shelve-confirm'), true)
})

test('子任务渲染:每条 = 状态 + 一句话;它自己的待决策项缩进渲染在子任务行下', async () => {
  const { exports, react } = await loadBundle()
  await withStorage(async () => {
    const mounted = mount(react, exports.__internals.TaskboardPage, coordProps(sampleView()))
    expandTaskCard(mounted, 't-3')
    const tree = mounted.tree()
    const subtasks = findAll(tree, (node) => node.props && node.props['data-subtask-id'] !== undefined)
    // 第二十一轮:显示顺序 = 待回答 → 进行中 → 挂起 → 完成,组内新的在上。
    // t-1 的 s-1(doing + 未答 d-1)与 s-2(suspended + 未答 d-2)都算「待回答」,同组里下标大的在前;
    // t-3 的 s-9 是 done 且身上没有未答项,落最后一组。
    assert.deepEqual(subtasks.map((node) => node.props['data-subtask-id']), ['s-2', 's-1', 's-9'])
    assert.deepEqual(subtasks.map((node) => node.props['data-subtask-status']), ['suspended', 'doing', 'done'])
    assert.equal(textOf(subtasks[0]).includes('等接口'), true)
    assert.equal(textOf(subtasks[1]).includes('写代码'), true)
    // 每条子任务下面有一个缩进的决策项块,里面只放它自己的决策项
    const blocks = findAll(tree, (node) => node.props && node.props['data-subtask-decisions'] !== undefined)
    assert.deepEqual(blocks.map((node) => node.props['data-subtask-decisions']), ['s-2', 's-1', 's-9'])
    const idsIn = (node) => findAll(node, (child) => child.props && child.props['data-decision-id'] !== undefined)
      .map((child) => child.props['data-decision-id'])
    // 显示顺序变了(第二十一轮),但"决策项跟着自己的子任务走"这条不变:s-2 → d-2,s-1 → d-1,s-9 → d-9
    assert.deepEqual(idsIn(blocks[0]), ['d-2'])
    assert.deepEqual(idsIn(blocks[1]), ['d-1'])
    assert.deepEqual(idsIn(blocks[2]), ['d-9'])
    // 决策项块必须是子任务那一行的子孙(缩进 = 归属),不是独立一块
    assert.equal(idsIn(subtasks[1]).includes('d-2'), false)
    assert.equal(textOf(subtasks[0]).includes('要通知吗?'), true)
    // 第五轮:没有"任务级待决策项"那一块了
    assert.equal(textOf(tree).includes('任务级待决策项'), false)
    // 已定项显示结论
    assert.equal(textOf(tree).includes('→ 定了'), true)
  })
})

test('新增的进行中子任务不进入自动折叠规则(只有 done 子任务才折叠)', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  await withStorage(async () => {
    const view = {
      tasks: [{
        id: 't-add', title: '刚加了子任务', status: 'doing', updatedAt: 20,
        subtasks: [
          { id: 's-new', status: 'doing', line: '新加的一步' },
          { id: 's-done', status: 'done', line: '早先完成的' },
        ],
        decisions: [],
      }],
    }
    const tree = internals.TaskboardPage(coordProps(view))
    const items = findAll(tree, (node) => node.props && node.props['data-subtask-id'] !== undefined)
    const added = items.find((node) => node.props['data-subtask-id'] === 's-new')
    assert.equal(added.props['data-subtask-expanded'], undefined, 'doing 子任务没有折叠属性')
    assert.equal(textOf(added).includes('新加的一步'), true)
    assert.equal(findAll(added, (node) => node.props && node.props['data-subtask-toggle'] !== undefined).length, 0, 'doing 子任务没有展开按钮')
    const done = items.find((node) => node.props['data-subtask-id'] === 's-done')
    assert.equal(done.props['data-subtask-expanded'], '0', 'done 子任务仍默认折叠')
  })
})

test('任务头部只显示汇总计数:未决 N · 已定 M;决策项正文不出现在行里', async () => {
  const { exports } = await loadBundle()
  await withStorage(async () => {
    const tree = exports.__internals.TaskboardPage(coordProps(sampleView()))
    const card = findAll(tree, (node) => node.props && node.props['data-task-id'] === 't-1')[0]
    const head = findAll(card, (node) => node.type === 'div' && node.props && node.props.role === 'button')[0]
    assert.ok(head, '任务行存在')
    const headText = textOf(head)
    assert.equal(headText.includes('未决 2 · 已定 0'), true, headText)
    assert.equal(headText.includes('放哪一页?'), false, '行里不罗列决策项正文')
    assert.equal(headText.includes('要通知吗?'), false)
    const counts = findAll(head, (node) => node.props && node.props['data-task-decision-counts'] !== undefined)
    assert.deepEqual(counts.map((node) => node.props['data-task-decision-counts']), ['2/0'])
    assert.deepEqual(counts.map((node) => node.props['data-task-open-badge']), ['2'])
    // 已完成卡片:0 未决 / 1 已定
    const doneHead = findAll(tree, (node) => node.props && node.props['data-task-decision-counts'] === '0/1')
    assert.equal(doneHead.length, 1)
    assert.equal(textOf(doneHead[0]), '已定 1')
    // 页头总计数也把已定算进去
    assert.equal(textOf(tree).includes('未决 2 · 已定 1'), true, textOf(tree).slice(0, 200))
  })
})

test('待决策项选项:点按钮即作答,body 带选项 label / optionValue 与页面标记头', async () => {
  const { exports, react } = await loadBundle()
  await withStorage(async () => {
    const mounted = mount(react, exports.__internals.TaskboardPage, coordProps(sampleView(), 'session-42'))
    const button = findAll(mounted.tree(), (node) => node.type === 'button' && node.props['data-decision-option'] === 'p4')[0]
    assert.ok(button)
    const seen = await withFetch(async () => {
      button.props.onClick()
      await flush()
    })
    assert.equal(seen.length, 1)
    assert.equal(seen[0].url, '/api/taskboard/write')
    assert.equal(seen[0].init.headers['x-taskboard-client'], 'page')
    assert.deepEqual(JSON.parse(seen[0].init.body), {
      sessionId: 'session-42',
      op: 'answer-decision',
      taskId: 't-1',
      decisionId: 'd-1',
      conclusion: '第四页',
      optionValue: 'p4',
    })
  })
})

test('待决策项自由作答:输入框写结论 → 「定了」只带 conclusion,不带 optionValue', async () => {
  const { exports, react } = await loadBundle()
  await withStorage(async () => {
    const mounted = mount(react, exports.__internals.TaskboardPage, coordProps(sampleView(), 'session-42'))
    const input = findAll(mounted.tree(), (node) => node.type === 'input' && node.props.placeholder === '写下结论…')[0]
    assert.ok(input)
    input.props.onChange({ target: { value: '我自己定的' } })
    const decisionBox = findAll(mounted.tree(), (node) => node.props && node.props['data-decision-id'] === 'd-2')[0]
    const settle = findAll(decisionBox, (node) => node.type === 'button' && textOf(node) === '定了')[0]
    const seen = await withFetch(async () => {
      settle.props.onClick()
      await flush()
    })
    assert.equal(seen.length, 1)
    const body = JSON.parse(seen[0].init.body)
    assert.equal(body.op, 'answer-decision')
    assert.equal(body.decisionId, 'd-2')
    assert.equal(body.conclusion, '我自己定的')
    assert.equal('optionValue' in body, false)
  })
})

test('子任务追加框:textarea 多行自动增高;Enter 换行不提交,Shift+Enter 提交', async () => {
  const { exports, react } = await loadBundle()
  await withStorage(async () => {
    const mounted = mount(react, exports.__internals.TaskboardPage, coordProps(sampleView(), 'session-42'))
    let input = findAll(mounted.tree(), (node) => node.props && node.props['data-append-input'] === 't-1')[0]
    assert.equal(input.type, 'textarea', '不再用单行 input')
    assert.equal(input.props.rows, 1)
    const node = {
      _value: '',
      style: {},
      get value() { return this._value },
      set value(next) { this._value = next },
      get scrollHeight() { return this._value.length > 0 ? 132 : 30 },
    }
    input.props.ref(node)
    assert.equal(node.style.height, '32px', '空内容按最小高度')
    node.value = '第一行\n第二行\n第三行\n第四行\n第五行'
    input.props.onChange({ target: node })
    assert.equal(node.style.height, '134px', '5 行后随内容长高(scrollHeight + 2px)')
    input = findAll(mounted.tree(), (node2) => node2.props && node2.props['data-append-input'] === 't-1')[0]
    let prevented = 0
    const seen = await withFetch(async () => {
      input.props.onKeyDown({ key: 'Enter', shiftKey: false, preventDefault() { prevented += 1 } })
      await flush()
      input = findAll(mounted.tree(), (node2) => node2.props && node2.props['data-append-input'] === 't-1')[0]
      input.props.onKeyDown({ key: 'Enter', shiftKey: true, preventDefault() { prevented += 1 } })
      await flush()
    }, { ok: true, created: true, reopened: false, view: { tasks: [] } })
    assert.equal(prevented, 1, '只有 Shift+Enter 被拦下并提交')
    assert.equal(seen.length, 1)
    assert.deepEqual(JSON.parse(seen[0].init.body), {
      sessionId: 'session-42',
      op: 'append-subtask',
      taskId: 't-1',
      text: '第一行\n第二行\n第三行\n第四行\n第五行',
    })
  })
})

test('已完成卡片底部输入框:写一句话点「追加」→ op=append-subtask(不带 subtaskId) + 回执说任务回到进行中', async () => {
  const { exports, react } = await loadBundle()
  await withStorage(async () => {
    const mounted = mount(react, exports.__internals.TaskboardPage, coordProps(sampleView(), 'session-42'))
    expandTaskCard(mounted, 't-3')
    const input = findAll(mounted.tree(), (node) => node.type === 'textarea' && node.props['data-append-input'] === 't-3')[0]
    assert.ok(input, '已完成卡片展开后有输入框')
    assert.match(input.props.placeholder, /进行中/)
    input.props.onChange({ target: { value: '还要补一条' } })
    const submit = findAll(mounted.tree(), (node) => node.type === 'button' && node.props['data-append-submit'] === 't-3')[0]
    const seen = await withFetch(async () => {
      submit.props.onClick()
      await flush()
    }, { ok: true, created: true, reopened: true, view: { tasks: [] } })
    assert.equal(seen.length, 1)
    assert.deepEqual(JSON.parse(seen[0].init.body), {
      sessionId: 'session-42',
      op: 'append-subtask',
      taskId: 't-3',
      text: '还要补一条',
    })
    assert.match(textOf(mounted.tree()), /已追加一条「进行中」子任务,任务回到进行中/)
  })
})

test('同一输入框的第二用法:点一条子任务当目标 → body 带 subtaskId(给已有子任务补说明)', async () => {
  const { exports, react } = await loadBundle()
  await withStorage(async () => {
    const mounted = mount(react, exports.__internals.TaskboardPage, coordProps(sampleView(), 'session-42'))
    expandTaskCard(mounted, 't-3')
    const chip = findAll(mounted.tree(), (node) => node.type === 'button' && node.props['data-append-target'] === 's-9')[0]
    assert.ok(chip, '已完成卡片展开后能选子任务')
    chip.props.onClick()
    const active = findAll(mounted.tree(), (node) => node.props && node.props['data-append-target'] === 's-9' && node.props['data-append-target-active'] === '1')
    assert.equal(active.length, 1, '选中的子任务高亮')
    const input = findAll(mounted.tree(), (node) => node.type === 'textarea' && node.props['data-append-input'] === 't-3')[0]
    assert.match(input.props.placeholder, /补一句说明/)
    input.props.onChange({ target: { value: '补一句' } })
    const submit = findAll(mounted.tree(), (node) => node.type === 'button' && node.props['data-append-submit'] === 't-3')[0]
    const seen = await withFetch(async () => {
      submit.props.onClick()
      await flush()
    })
    const body = JSON.parse(seen[0].init.body)
    assert.equal(body.op, 'append-subtask')
    assert.equal(body.subtaskId, 's-9')
    assert.equal(body.text, '补一句')
  })
})

test('进行中任务追加子任务:op=append-subtask 不带 subtaskId,回执不误报「任务回到进行中」', async () => {
  const { exports, react } = await loadBundle()
  await withStorage(async () => {
    const mounted = mount(react, exports.__internals.TaskboardPage, coordProps(sampleView(), 'session-42'))
    const input = findAll(mounted.tree(), (node) => node.props && node.props['data-append-input'] === 't-1')[0]
    assert.ok(input, '进行中任务展开后有追加输入框')
    assert.match(input.props.placeholder, /新增一条「进行中」子任务/)
    assert.doesNotMatch(input.props.placeholder, /任务回到进行中/)
    input.props.onChange({ target: { value: '做下一步' } })
    const submit = findAll(mounted.tree(), (node) => node.type === 'button' && node.props['data-append-submit'] === 't-1')[0]
    const seen = await withFetch(async () => {
      submit.props.onClick()
      await flush()
    }, { ok: true, created: true, reopened: false, view: { tasks: [] } })
    assert.equal(seen.length, 1)
    assert.deepEqual(JSON.parse(seen[0].init.body), {
      sessionId: 'session-42',
      op: 'append-subtask',
      taskId: 't-1',
      text: '做下一步',
    })
    assert.match(textOf(mounted.tree()), /已追加一条「进行中」子任务/)
    assert.doesNotMatch(textOf(mounted.tree()), /任务回到进行中/, '本来就是 doing,不能误报状态变化')
  })
})

test('进行中/已完成卡片带输入框,挂起卡片没有;折叠时不显示,展开后才出现', async () => {
  const { exports, react } = await loadBundle()
  await withStorage(async () => {
    const before = exports.__internals.TaskboardPage(coordProps(sampleView()))
    const beforeBars = findAll(before, (node) => node.props && node.props['data-task-append'] !== undefined)
    assert.deepEqual(beforeBars.map((node) => node.props['data-task-append']), ['t-1'], '进行中卡片默认展开,带输入框;完成卡片折叠时不显示')
    const mounted = mount(react, exports.__internals.TaskboardPage, coordProps(sampleView()))
    expandTaskCard(mounted, 't-3')
    const bars = findAll(mounted.tree(), (node) => node.props && node.props['data-task-append'] !== undefined)
    assert.deepEqual(bars.map((node) => node.props['data-task-append']), ['t-1', 't-3'], '进行中 + 展开的已完成都有;挂起 t-2 没有')
  })
})

test('新建任务:POST op=create-task,子任务每行一条、待决策项支持 "问题 | 选项" 与 #n 归属', async () => {
  const { exports } = await loadBundle()
  const seen = await withFetch(async () => {
    await exports.__internals.createTask('session-42', {
      title: '新任务',
      subtasks: '第一步\n第二步\n',
      decisions: '放哪一页? | 第四页 | 第五页\n#2 挂到第二条 | A | B\n随便问问',
    })
  })
  assert.equal(seen.length, 1)
  assert.equal(seen[0].url, '/api/taskboard/write')
  assert.equal(seen[0].init.method, 'POST')
  assert.equal(seen[0].init.credentials, 'same-origin')
  assert.deepEqual(JSON.parse(seen[0].init.body), {
    sessionId: 'session-42',
    op: 'create-task',
    title: '新任务',
    subtasks: ['第一步', '第二步'],
    decisions: [
      { text: '放哪一页?', options: [{ label: '第四页', value: '第四页' }, { label: '第五页', value: '第五页' }] },
      { text: '挂到第二条', options: [{ label: 'A', value: 'A' }, { label: 'B', value: 'B' }], subtaskIndex: 1 },
      { text: '随便问问' },
    ],
  })
  // 纯函数:不写 #n 就不带 subtaskIndex(宿主会挂到「待定事项」);#0 当没写
  assert.deepEqual(exports.__internals.parseDecisionLines('#0 问题'), [{ text: '#0 问题' }])
})

test('创建任务 UI(第十七轮):无图片/待决策字段,标签「任务」,多行输入框上方有粘贴提示', async () => {
  const { exports, react } = await loadBundle()
  const internals = exports.__internals
  await withStorage(async () => {
    const mounted = mount(react, internals.TaskboardPage, coordProps(sampleView(), 'session-42'))
    findAll(mounted.tree(), (node) => node.type === 'button' && textOf(node) === '新建任务')[0].props.onClick()
    const form = findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-form'] !== undefined)[0]
    const body = findAll(form, (node) => node.props && node.props['data-taskboard-form-body'] !== undefined)[0]
    const title = findAll(form, (node) => node.props && node.props['data-taskboard-form-title'] !== undefined)[0]
    assert.equal(title.type, 'textarea', '标题输入框改成多行 textarea')
    assert.equal(title.props.rows, 2)
    assert.equal(title.props.style.resize, 'none', '不再手动拖高,由内容自动撑开')
    assert.equal(title.props.style.overflow, 'hidden', '输入框内不出现滚动条')
    // 图片、待决策项两个字段整体移除
    assert.equal(findAll(form, (node) => node.props && node.props['data-taskboard-form-paste'] !== undefined).length, 0, '没有独立贴图区')
    assert.equal(findAll(form, (node) => node.props && node.props['data-taskboard-form-decisions'] !== undefined).length, 0, '没有待决策项输入框')
    const labels = findAll(form, (node) => node.type === 'label').map((node) => textOf(node))
    // 第十八轮:标签明确"写多长都行 + 标题由模型生成",不再让人以为这里要起标题
    assert.equal(labels.some((label) => label.startsWith('任务')), true, '标签以「任务」开头')
    assert.equal(labels.some((label) => label.includes('不限长度') || label.includes('写多长都行')), true, '标签说明输入不限长度')
    assert.equal(labels.some((label) => label.includes('模型')), true, '标签说明标题由模型生成')
    // 关键:输入框没有任何长度限制(maxLength / maxlength 都不该出现)
    assert.equal(title.props.maxLength, undefined, '输入框不设 maxLength')
    assert.equal(title.props.maxlength, undefined, '输入框不设 maxlength')
    assert.equal(labels.some((label) => label.includes('待决策项')), false)
    assert.equal(labels.some((label) => label.includes('图片')), false)
    // 提示在输入框**上方**(同一父容器的子项顺序在前),文案说明可直接粘贴图片
    const hint = findAll(form, (node) => node.props && node.props['data-taskboard-form-paste-hint'] !== undefined)[0]
    assert.ok(hint, '任务输入框上方有粘贴图片提示')
    assert.match(textOf(hint), /可直接把图片粘贴进来/)
    assert.match(textOf(hint), /Ctrl\+V/)
    const hintIndex = body.children.indexOf(hint)
    const titleIndex = body.children.indexOf(title)
    assert.equal(hintIndex >= 0 && titleIndex >= 0 && hintIndex < titleIndex, true, '提示排在输入框前面(视觉上在上方)')
    // 自动增高纯函数:先归零再按 scrollHeight 写回 px;无节点时安静返回
    const node = { style: {}, scrollHeight: 88 }
    internals.autoGrowTextarea(node)
    assert.equal(node.style.height, '90px', 'scrollHeight + 2px 边框')
    assert.equal(node.scrollHeight, 88)
    assert.doesNotThrow(() => internals.autoGrowTextarea(undefined))
    // 卡片明确按内容拉伸(不被列内 flex 压扁)
    assert.equal(internals.styles.task.flex, '0 0 auto')
    assert.equal(internals.styles.task.alignSelf, 'stretch')
  })
})

test('自动折叠(第十七轮):进行中任务里「完成」子任务与「模型作废」决策项默认收起,点开看全', async () => {
  const { exports, react } = await loadBundle()
  const internals = exports.__internals
  const view = {
    tasks: [{
      id: 't-fold', title: '进行中的折叠', status: 'doing', updatedAt: 10,
      subtasks: [
        { id: 's-done', status: 'done', line: '已完成的子任务', artifacts: [{ path: 'out/report.md', note: '报告' }] },
        { id: 's-doing', status: 'doing', line: '还在做的子任务' },
      ],
      decisions: [
        { id: 'd-obsolete', subtaskId: 's-done', text: '旧问题还做吗?', status: 'settled', conclusion: '已作废:不做了', settledBy: 'model', options: [], detail: '背景:需求已取消。' },
        { id: 'd-open', subtaskId: 's-doing', text: '新问题?', status: 'open', conclusion: '', options: [] },
      ],
    }],
  }
  await withStorage(async () => {
    const mounted = mount(react, internals.TaskboardPage, coordProps(view, 's-fold'))
    let tree = mounted.tree()
    // 任务本身是进行中:默认展开
    assert.equal(findAll(tree, (node) => node.props && node.props['data-task-id'] === 't-fold')[0].props['data-task-expanded'], '1')
    // 「完成」子任务默认折叠:只剩行 + 展开按钮,产物 / 决策项都不渲染
    let doneBlock = findAll(tree, (node) => node.props && node.props['data-subtask-id'] === 's-done')[0]
    assert.equal(doneBlock.props['data-subtask-expanded'], '0')
    assert.equal(findAll(doneBlock, (node) => node.props && node.props['data-subtask-artifacts'] !== undefined).length, 0)
    assert.equal(findAll(doneBlock, (node) => node.props && node.props['data-decision-id'] !== undefined).length, 0)
    assert.equal(textOf(doneBlock).includes('含 1 项待决策'), true, '折叠时给一行隐藏条数提示')
    // 进行中 / 挂起的子任务不受影响(没有 data-subtask-expanded)
    assert.equal(findAll(tree, (node) => node.props && node.props['data-subtask-id'] === 's-doing')[0].props['data-subtask-expanded'], undefined)
    assert.equal(findAll(tree, (node) => node.props && node.props['data-decision-id'] === 'd-open').length, 1, '未决项照常显示')
    // 点「展开」:产物与作废决策项出现;作废项本身仍默认折叠(只留标记 + 问句)
    findAll(mounted.tree(), (node) => node.props && node.props['data-subtask-toggle'] === 's-done')[0].props.onClick()
    tree = mounted.tree()
    doneBlock = findAll(tree, (node) => node.props && node.props['data-subtask-id'] === 's-done')[0]
    assert.equal(doneBlock.props['data-subtask-expanded'], '1')
    assert.equal(findAll(doneBlock, (node) => node.props && node.props['data-subtask-artifacts'] !== undefined).length, 1, '展开后产物回来')
    const obsolete = findAll(doneBlock, (node) => node.props && node.props['data-decision-id'] === 'd-obsolete')[0]
    assert.ok(obsolete, '展开后作废决策项出现')
    assert.equal(obsolete.props['data-decision-expanded'], '0', '作废决策项默认折叠')
    assert.match(textOf(obsolete), /模型作废/)
    assert.equal(textOf(obsolete).includes('已作废:不做了'), false, '折叠时不显示结论')
    assert.equal(findAll(obsolete, (node) => node.props && node.props['data-decision-detail'] !== undefined).length, 0, '折叠时不显示背景')
    // 点作废项的「展开」:结论 + 背景 + 收起按钮都回来
    findAll(mounted.tree(), (node) => node.props && node.props['data-decision-toggle'] !== undefined && node.props['data-decision-toggle'] === 'expand')[0].props.onClick()
    tree = mounted.tree()
    const opened = findAll(tree, (node) => node.props && node.props['data-decision-id'] === 'd-obsolete')[0]
    assert.equal(opened.props['data-decision-expanded'], '1')
    assert.match(textOf(opened), /→ 已作废:不做了/)
    assert.equal(findAll(opened, (node) => node.props && node.props['data-decision-detail'] === 'd-obsolete').length, 1)
    assert.equal(findAll(opened, (node) => node.type === 'button' && node.props['data-decision-toggle'] === 'collapse').length, 1, '再点可收起')
  })
})

test('交互:列表行摘要取第一条「进行中」子任务;未决徽标只在 >0 时出现', async () => {
  const { exports } = await loadBundle()
  await withStorage(async () => {
    const tree = exports.__internals.TaskboardPage(coordProps(sampleView()))
    const row = findAll(tree, (node) => node.props && node.props['data-task-id'] === 't-1')[0]
    assert.equal(textOf(row).includes('进行中 · 写代码'), true)
    assert.equal(textOf(row).includes('挂起 · 等接口'), false, '行摘要只给一条')
    const badges = findAll(tree, (node) => node.props && node.props['data-task-open-badge'] !== undefined)
    assert.deepEqual(badges.map((node) => node.props['data-task-open-badge']), ['2', '0'])
    assert.equal(textOf(badges[0]), '未决 2 · 已定 0')
  })
})

test('空看板 / 投影缺失:给引导文案,不报错', async () => {
  const { exports } = await loadBundle()
  await withStorage(async () => {
    const Page = exports.__internals.TaskboardPage
    assert.equal(textOf(Page(coordProps(undefined))).includes('还没有任务'), true)
    assert.equal(textOf(Page(coordProps({ tasks: [] }))).includes('还没有任务'), true)
    assert.equal(findAll(Page(coordProps({ tasks: [] })), (node) => node.props && node.props['data-task-column'] !== undefined).length, 2)
  })
})

test('预设分级:非协调者会话不渲染任务与新建入口,只给一行提示', async () => {
  const { exports } = await loadBundle()
  await withStorage(async () => {
    const tree = exports.__internals.TaskboardPage({
      sessionId: 's-standard',
      useProjection: (key) => (key === 'agentPreset' ? 'standard' : sampleView()),
      useSessions: (selector) => selector({ byId: { 's-standard': { projectionValues: { agentPreset: 'standard' } } } }),
    })
    const text = textOf(tree)
    assert.equal(text.includes('本会话未使用协调者预设'), true)
    assert.equal(text.includes('进行中的'), false)
    assert.equal(findAll(tree, (node) => node.props && node.props['data-task-column'] !== undefined).length, 0)
    assert.equal(findAll(tree, (node) => node.type === 'button').some((button) => textOf(button) === '新建任务'), false)
  })
})

test('预设分级:协调者会话正常渲染(useSessions 读得到 coordinator)', async () => {
  const { exports } = await loadBundle()
  await withStorage(async () => {
    const tree = exports.__internals.TaskboardPage({
      sessionId: 's-coord',
      useProjection: (key) => (key === 'agentPreset' ? 'coordinator' : sampleView()),
      useSessions: (selector) => selector({ byId: { 's-coord': { projectionValues: { agentPreset: 'coordinator' } } } }),
    })
    assert.equal(textOf(tree).includes('进行中的'), true)
    assert.equal(textOf(tree).includes('本会话未使用协调者预设'), false)
    assert.equal(findAll(tree, (node) => node.type === 'button').some((button) => textOf(button) === '新建任务'), true)
  })
})

test('postWrite 把 404 / 403 折成可读错误(宿主没启用或不是页面请求时不炸)', async () => {
  const { exports } = await loadBundle()
  const original = globalThis.fetch
  try {
    globalThis.fetch = () => Promise.resolve(new Response('not found', { status: 404 }))
    const notFound = await exports.__internals.postWrite({ sessionId: 's', op: 'create-task', title: 'x' })
    assert.equal(notFound.ok, false)
    assert.equal(notFound.status, 404)
    assert.equal(notFound.error.includes('/api/taskboard/write'), true)
    globalThis.fetch = () => Promise.resolve(new Response(JSON.stringify({ ok: false, code: 'TASKBOARD_PAGE_ONLY', error: '只接受页面请求:缺少 x-taskboard-client: page 头' }), { status: 403, headers: { 'content-type': 'application/json' } }))
    const denied = await exports.__internals.appendLine('s', { taskId: 't', text: 'x' })
    assert.equal(denied.ok, false)
    assert.equal(denied.status, 403)
    assert.match(denied.error, /只接受页面请求/)
  } finally {
    globalThis.fetch = original
  }
})

test('package.json 的 dsh.client 声明与 files 白名单齐全(宿主据此提供 bundle)', async () => {
  const manifest = JSON.parse(readFileSync(join(HERE, '..', 'package.json'), 'utf8'))
  assert.equal(manifest.name, 'dsh-client-ui-taskboard-page')
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.deepEqual(manifest.dsh.client.inject, ['@deepseek-ai/dsh-client-runtime'])
  assert.equal(manifest.exports['./client'].default, './lib/client.js')
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  assert.ok(manifest.files.includes('lib/client.js'))
  assert.ok(manifest.files.includes('cordis.patch.yml'))
  const source = readFileSync(BUNDLE, 'utf8')
  assert.equal(source.includes("var SLOT = 'conversation.view'"), true)
  assert.equal(source.includes("var SLOT_ID = 'taskboard'"), true)
  assert.equal(source.includes('var SLOT_ORDER = 5\n'), true)
  assert.equal(source.includes("var NARROW_BREAKPOINT = 900"), true)
  assert.equal(source.includes("dsh.taskboard.collapsed:"), true)
})

// ── 第六轮:挂起条目显示挂起原因(设计说明 §16.6) ───────────────────────────

/** 一份带两类挂起理由的视图:任务 t-s1 理由是不可行原因,t-s2 理由是待决策项,子任务 s-s3 单独挂起。 */
function suspendView() {
  return {
    tasks: [
      {
        id: 't-s1',
        title: '做不下去的',
        status: 'suspended',
        updatedAt: 300,
        subtasks: [{ id: 's-s1', status: 'suspended', line: '等上游', suspend: { kind: 'infeasible', reason: '依赖的上游功能未发布', decisionId: '', at: 9 } }],
        decisions: [],
        suspend: { kind: 'infeasible', reason: '依赖的上游功能未发布', decisionId: '', at: 9 },
      },
      {
        id: 't-s2',
        title: '等拍板的',
        status: 'suspended',
        updatedAt: 200,
        subtasks: [
          { id: 's-s2', status: 'suspended', line: '写代码', suspend: { kind: '', reason: '', decisionId: '', at: 0 } },
          { id: 's-s3', status: 'suspended', line: '等接口', suspend: { kind: 'decision', reason: '', decisionId: 'd-s1', at: 8 } },
        ],
        decisions: [
          { id: 'd-s1', subtaskId: 's-s3', text: '接口要等多久?', status: 'open', conclusion: '', options: [{ label: '一天', value: '1d' }] },
        ],
        suspend: { kind: 'decision', reason: '', decisionId: 'd-s1', at: 8 },
      },
    ],
  }
}

test('挂起原因①:挂起任务的行上有徽标、详情里有完整原因(infeasible 类)', async () => {
  const { exports, react } = await loadBundle()
  await withStorage(async () => {
    const mounted = mount(react, exports.__internals.TaskboardPage, coordProps(suspendView()))
    const tree = mounted.tree()
    const badges = findAll(tree, (node) => node.props && node.props['data-task-suspend-badge'] !== undefined)
    assert.deepEqual(badges.map((node) => node.props['data-task-suspend-badge']), ['t-s1', 't-s2'])
    assert.deepEqual(badges.map((node) => node.props['data-task-suspend-kind']), ['infeasible', 'decision'])
    assert.equal(textOf(badges[0]), '挂起:依赖的上游功能未发布')
    // 详情里一行完整原因(不截断)
    const lines = findAll(tree, (node) => node.props && node.props['data-task-suspend-reason'] !== undefined)
    assert.deepEqual(lines.map((node) => node.props['data-task-suspend-reason']), ['t-s1', 't-s2'])
    assert.equal(textOf(lines[0]), '挂起原因:依赖的上游功能未发布')
    // 挂起子任务也显示一行
    // 第二十一轮:顺序按显示组 —— 先按卡片顺序(t-s1 的 s-s1 在前),卡内再按 待回答 → 进行中 → 挂起 → 完成:
    // t-s2 里 s-s3(挂起 + 未答 d-s1)归「待回答」,s-s2(挂起、无未答项)留在挂起组 ⇒ s-s3 先于 s-s2。
    const subLines = findAll(tree, (node) => node.props && node.props['data-subtask-suspend-reason'] !== undefined)
    assert.deepEqual(subLines.map((node) => node.props['data-subtask-suspend-reason']), ['s-s1', 's-s3', 's-s2'])
    assert.equal(textOf(subLines[0]), '挂起原因:依赖的上游功能未发布')
    // 没有理由的挂起子任务(s-s2)不留白:一行"未填原因"兜底
    assert.equal(textOf(subLines[2]), '挂起原因:（未填原因）')
  })
})

test('挂起原因②:decision 类翻成它指向的那条待决策项原文(问题 + 是否已答)', async () => {
  const { exports, react } = await loadBundle()
  await withStorage(async () => {
    const mounted = mount(react, exports.__internals.TaskboardPage, coordProps(suspendView()))
    const tree = mounted.tree()
    const badges = findAll(tree, (node) => node.props && node.props['data-task-suspend-badge'] !== undefined)
    assert.equal(textOf(badges[1]).includes('接口要等多久?'), true, textOf(badges[1]))
    assert.equal(textOf(badges[1]).includes('待你拍板'), true, textOf(badges[1]))
    // 子任务级的 decision 类理由同样指向那条问题
    const subLine = findAll(tree, (node) => node.props && node.props['data-subtask-suspend-reason'] === 's-s3')[0]
    assert.equal(textOf(subLine).includes('等「接口要等多久?」(待你拍板)'), true, textOf(subLine))
    // 页面仍然没有任何改状态的控件(第六轮没有放松第四轮的口径)
    assert.equal(findAll(tree, (node) => node.props && node.props['data-task-status'] !== undefined).length, 0)
  })
})

test('挂起原因③:纯函数 suspendTextOf 覆盖"已答 / 找不到 / 空原因"三种边角', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  const task = suspendView().tasks[1]
  assert.equal(internals.suspendTextOf(task, task.suspend), '等「接口要等多久?」(待你拍板)')
  const settled = {
    ...task,
    decisions: [{ ...task.decisions[0], status: 'settled', conclusion: '一周' }],
  }
  assert.equal(internals.suspendTextOf(settled, settled.suspend), '等「接口要等多久?」(已答:一周)')
  assert.equal(internals.suspendTextOf(task, { kind: 'decision', decisionId: 'd-missing' }), '等一条待决策项(已不在板上)')
  assert.equal(internals.suspendTextOf(task, { kind: 'infeasible', reason: '   ' }), '（未填原因）')
  assert.equal(internals.suspendTextOf(task, undefined), '')
  assert.equal(internals.suspendKindOf({ kind: 'decision' }), 'decision')
  assert.equal(internals.suspendKindOf(undefined), '')
  assert.equal(internals.shortSuspendText('一二三四五六七八九十一二三四五六七八九十一二三四五', 5), '一二三四五…')
})

// ── 第七轮:页头三档筛选(设计说明 §17.4) ───────────────────────────────────

/** 一份能同时命中三档的视图:等你 / 等模型 / 完成,另加一条混合卡片。 */
function filterView() {
  return {
    tasks: [
      {
        id: 't-user',
        title: '等你的',
        status: 'doing',
        updatedAt: 400,
        subtasks: [{ id: 's-u', status: 'doing', line: '做 U' }],
        decisions: [{ id: 'd-u', subtaskId: 's-u', text: '放哪一页?', status: 'open', conclusion: '', options: [] }],
      },
      {
        id: 't-model',
        title: '等模型的',
        status: 'doing',
        updatedAt: 300,
        subtasks: [{ id: 's-m', status: 'doing', line: '做 M' }],
        decisions: [],
      },
      {
        id: 't-mix',
        title: '混合的',
        status: 'doing',
        updatedAt: 200,
        subtasks: [
          { id: 's-a', status: 'doing', line: '做 A' },
          { id: 's-b', status: 'doing', line: '等 B' },
        ],
        decisions: [{ id: 'd-m', subtaskId: 's-b', text: 'B 怎么定?', status: 'open', conclusion: '', options: [] }],
      },
      { id: 't-done', title: '完成的', status: 'done', updatedAt: 100, subtasks: [], decisions: [] },
      { id: 't-susp', title: '挂起的', status: 'suspended', updatedAt: 50, subtasks: [], decisions: [], suspend: { kind: 'infeasible', reason: '等上游', decisionId: '', at: 1 } },
    ],
  }
}

test('筛选①:三档过滤与计数(纯函数) —— 全部 = 总数,等我 / 等模型按卡片命中,混合卡片两边都算', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  const tasks = filterView().tasks
  assert.deepEqual(internals.filterCounts(tasks), { all: 5, user: 2, model: 2 })
  assert.deepEqual(internals.filterTasks(tasks, 'all').map((task) => task.id), ['t-user', 't-model', 't-mix', 't-done', 't-susp'])
  assert.deepEqual(internals.filterTasks(tasks, 'user').map((task) => task.id), ['t-user', 't-mix'])
  assert.deepEqual(internals.filterTasks(tasks, 'model').map((task) => task.id), ['t-model', 't-mix'])
  // 坏值 / 空值一律当「全部」
  assert.equal(internals.normalizeFilter('nope'), 'all')
  assert.equal(internals.normalizeFilter(undefined), 'all')
  assert.deepEqual(internals.filterTasks(tasks, 'nope').length, 5)
  // waiter 派生口径:有未答项 = 等你;没有未答项且 doing = 等模型;非 doing 没有 waiter
  assert.equal(internals.waiterOfTaskEntry(tasks[0]), 'user')
  assert.equal(internals.waiterOfTaskEntry(tasks[1]), 'model')
  assert.equal(internals.waiterOfTaskEntry(tasks[3]), '')
  assert.equal(internals.waiterOfSubtask(tasks[2], tasks[2].subtasks[0]), 'model')
  assert.equal(internals.waiterOfSubtask(tasks[2], tasks[2].subtasks[1]), 'user')
  assert.deepEqual(internals.waiterSetOfTask(tasks[2]), { user: true, model: true })
  assert.deepEqual(internals.waiterSetOfTask(tasks[4]), { user: false, model: false })
})

test('筛选②:页头三片带计数,默认「全部」;点「等我」只留等你卡片并写进 localStorage,刷新后仍是等我', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  await withStorage(async (storage) => {
    const tree = internals.TaskboardPage(coordProps(filterView(), 's-filter'))
    const chips = findAll(tree, (node) => node.props && node.props['data-taskboard-filter-chip'] !== undefined)
    assert.deepEqual(chips.map((node) => node.props['data-taskboard-filter-chip']), ['all', 'user', 'model'])
    assert.deepEqual(chips.map((node) => textOf(node.children[0])), ['全部', '等我', '等模型'])
    assert.deepEqual(chips.map((node) => textOf(node.children[1])), ['5', '2', '2'], '三片各带计数')
    // 默认全部:三列卡片都在(按两列布局)
    assert.deepEqual(findAll(tree, (node) => node.props && node.props['data-taskboard-filter-active'] === '1').map((node) => node.props['data-taskboard-filter-chip']), ['all'])
    // 2026-11-21:主面板 = doing + 挂起,历史 = 完成;各自按 updatedAt 倒序
    assert.deepEqual(findAll(tree, (node) => node.props && node.props['data-task-id'] !== undefined).map((node) => node.props['data-task-id']), ['t-user', 't-model', 't-mix', 't-susp', 't-done'], '主面板 doing+挂起在前,历史完成在后')
    // 点「等我」
    const userChip = chips[1]
    userChip.props.onClick()
    const filtered = internals.TaskboardPage(coordProps(filterView(), 's-filter'))
    assert.deepEqual(findAll(filtered, (node) => node.props && node.props['data-taskboard-filter-active'] === '1').map((node) => node.props['data-taskboard-filter-chip']), ['user'])
    assert.deepEqual(findAll(filtered, (node) => node.props && node.props['data-task-id'] !== undefined).map((node) => node.props['data-task-id']), ['t-user', 't-mix'])
    assert.equal(storage.getItem(internals.FILTER_KEY_PREFIX + 's-filter'), 'user', '选择按会话记在 localStorage')
    // 模拟刷新(重新渲染):仍是「等我」
    assert.deepEqual(findAll(internals.TaskboardPage(coordProps(filterView(), 's-filter')), (node) => node.props && node.props['data-taskboard-filter-active'] === '1').map((node) => node.props['data-taskboard-filter-chip']), ['user'])
    // 另一个会话不继承:默认回到「全部」
    assert.deepEqual(findAll(internals.TaskboardPage(coordProps(filterView(), 's-other')), (node) => node.props && node.props['data-taskboard-filter-active'] === '1').map((node) => node.props['data-taskboard-filter-chip']), ['all'])
    // 坏值读成全部
    storage.setItem(internals.FILTER_KEY_PREFIX + 's-bad', 'nope')
    assert.equal(internals.readFilter('s-bad'), 'all')
  })
})

test('筛选③:筛选后空列给空态文案(不是"板上没有"),两列布局与计数不变', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  await withStorage(async (storage) => {
    storage.setItem(internals.FILTER_KEY_PREFIX + 's-empty', 'user')
    const tree = internals.TaskboardPage(coordProps({ tasks: filterView().tasks.filter((task) => task.id === 't-model') }, 's-empty'))
    const columns = findAll(tree, (node) => node.props && node.props['data-task-column'] !== undefined)
    assert.deepEqual(columns.map((node) => node.props['data-task-column']), ['active', 'archived'])
    assert.deepEqual(columns.map((node) => node.props['data-task-column-total']), ['0', '0'])
    const empty = findAll(tree, (node) => node.props && node.props['data-task-column-empty'] !== undefined)
    assert.deepEqual(empty.map((node) => textOf(node)), ['没有「等我」的任务', '「等我」筛选下没有已完成或已归档的任务'])
    // 列头计数照旧按筛选后的内容算
    assert.equal(textOf(columns[0].children[0].children[0]), '进行中 · 待处理挂起', '主面板标题要涵盖挂起')
    assert.equal(textOf(columns[0].children[0].children[1]), '0', '0 张也照常给计数')
    assert.equal(textOf(columns[1].children[0]).includes('已完成 · 已归档'), true)
  })
})

// ── 第七轮:waiter 徽标 / 子任务产物 / 人侧挂起(设计说明 §17) ─────────────

test('waiter 徽标:任务行给整卡并集、子任务行给自己那档;非 doing 条目不显示', async () => {
  const { exports } = await loadBundle()
  await withStorage(async () => {
    const tree = exports.__internals.TaskboardPage(coordProps(filterView()))
    const byTask = {}
    for (const node of findAll(tree, (n) => n.props && n.props['data-task-id'] !== undefined)) {
      byTask[node.props['data-task-id']] = findAll(node, (child) => child.props && child.props['data-task-waiter'] !== undefined)
        .map((child) => child.props['data-task-waiter'])
    }
    assert.deepEqual(byTask['t-user'], ['user'])
    assert.deepEqual(byTask['t-model'], ['model'])
    assert.deepEqual(byTask['t-mix'], ['user', 'model'])
    assert.deepEqual(byTask['t-done'], [], '完成的任务谁也不等')
    assert.deepEqual(byTask['t-susp'], [], '挂起的任务谁也不等')
    // 子任务行:做 A = 等模型,等 B = 等你;徽标文字对得上
    const pairs = findAll(tree, (node) => node.props && node.props['data-subtask-id'] !== undefined).map((item) => [
      item.props['data-subtask-id'],
      findAll(item, (node) => node.props && node.props['data-subtask-waiter'] !== undefined)
        .map((node) => node.props['data-subtask-waiter'] + ':' + textOf(node)),
    ])
    // 第二十一轮:子任务行序 = 显示顺序。这几个子任务分属四张卡,按卡片出现顺序收集:
    // t-mix 里 s-b(doing + 未答 d-m)归「待回答」,s-a(doing 无未答)归「进行中」⇒ 卡内 s-b 在前;
    // t-user 只有 s-u(待回答)、t-model 只有 s-m(进行中)。
    assert.deepEqual(pairs, [['s-u', ['user:等你']], ['s-m', ['model:等模型']], ['s-b', ['user:等你']], ['s-a', ['model:等模型']]])
  })
})

test('产物①:子任务行下渲染「产物」列表(等宽字体 + 可点复制),没有产物就不渲染', async () => {
  const { exports, react } = await loadBundle()
  const internals = exports.__internals
  const view = {
    tasks: [{
      id: 't-art',
      title: '带产物的',
      status: 'doing',
      updatedAt: 1,
      subtasks: [
        { id: 's-art', status: 'doing', line: '写报告', artifacts: [{ path: 'X:\\fixtures\\报告.md', note: '主报告' }, { path: 'src/a.js', note: '' }] },
        { id: 's-none', status: 'doing', line: '没产物' },
      ],
      decisions: [],
    }],
  }
  // 纯函数口径:坏条目丢弃、按 path 去重
  assert.deepEqual(internals.artifactListOf(view.tasks[0].subtasks[0]).map((item) => item.path), ['X:\\fixtures\\报告.md', 'src/a.js'])
  assert.deepEqual(internals.artifactListOf(view.tasks[0].subtasks[1]), [])
  await withStorage(async () => {
    const mounted = mount(react, internals.TaskboardPage, coordProps(view, 's-art'))
    const block = findAll(mounted.tree(), (node) => node.props && node.props['data-subtask-artifacts'] !== undefined)
    assert.deepEqual(block.map((node) => node.props['data-subtask-artifacts']), ['s-art'], '没产物的子任务不渲染这一块')
    const paths = findAll(block[0], (node) => node.props && node.props['data-artifact-path'] !== undefined)
    assert.deepEqual(paths.map((node) => node.props['data-artifact-path']), ['X:\\fixtures\\报告.md', 'src/a.js'])
    assert.equal(paths[0].props.style.fontFamily.includes('monospace'), true, '路径用等宽字体')
    assert.equal(textOf(block[0]).includes('主报告'), true)
    assert.equal(findAll(block[0], (node) => node.type === 'button' && node.props['data-artifact-copy'] !== undefined).length, 2, '每条产物有复制按钮')
    // 点路径 → 复制(用假剪贴板接住)
    const copied = []
    const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
    Object.defineProperty(globalThis, 'navigator', {
      value: { clipboard: { writeText: (text) => { copied.push(text); return Promise.resolve() } } },
      configurable: true,
      writable: true,
    })
    try {
      paths[0].props.onClick()
      await flush()
      assert.deepEqual(copied, ['X:\\fixtures\\报告.md'])
      assert.match(textOf(mounted.tree()), /已复制路径:X:\\fixtures\\报告\.md/)
    } finally {
      if (originalNavigator === undefined) delete globalThis.navigator
      else Object.defineProperty(globalThis, 'navigator', originalNavigator)
    }
  })
})

test('挂起①:点「挂起」弹出理由输入层;空理由 / 3 个字本地拒发;4 个字 → op=shelve 带理由', async () => {
  const { exports, react } = await loadBundle()
  const internals = exports.__internals
  await withStorage(async () => {
    const mounted = mount(react, internals.TaskboardPage, coordProps(sampleView(), 'session-42'))
    const button = findAll(mounted.tree(), (node) => node.type === 'button' && node.props['data-task-shelve'] === 't-1')[0]
    assert.ok(button, 'doing 任务行上有挂起按钮')
    button.props.onClick({ stopPropagation() {} })
    const form = findAll(mounted.tree(), (node) => node.props && node.props['data-shelve-form'] === 't:t-1')[0]
    assert.ok(form, '点了就弹出输入层')
    assert.equal(textOf(form).includes('理由必填'), true)
    const confirm = findAll(form, (node) => node.type === 'button' && node.props['data-shelve-confirm'] === 't:t-1')[0]
    // 空理由:本地就挡住,一个请求都不发
    const none = await withFetch(async () => {
      confirm.props.onClick()
      await flush()
    })
    assert.equal(none.length, 0, '空理由不发请求')
    assert.match(textOf(mounted.tree()), /挂起必须给理由/)
    // 3 个字:仍然挡住
    const input = findAll(mounted.tree(), (node) => node.props && node.props['data-shelve-input'] === 't:t-1')[0]
    input.props.onChange({ target: { value: '三个字' } })
    const stillBlocked = await withFetch(async () => {
      findAll(mounted.tree(), (node) => node.type === 'button' && node.props['data-shelve-confirm'] === 't:t-1')[0].props.onClick()
      await flush()
    })
    assert.equal(stillBlocked.length, 0, '理由太短不发请求')
    assert.match(textOf(mounted.tree()), /至少写 4 个字/)
    // 4 个字:发 op=shelve,带 taskId + reason
    const typed = findAll(mounted.tree(), (node) => node.props && node.props['data-shelve-input'] === 't:t-1')[0]
    typed.props.onChange({ target: { value: '等上游发布' } })
    const seen = await withFetch(async () => {
      findAll(mounted.tree(), (node) => node.type === 'button' && node.props['data-shelve-confirm'] === 't:t-1')[0].props.onClick()
      await flush()
    })
    assert.equal(seen.length, 1)
    assert.equal(seen[0].url, '/api/taskboard/write')
    assert.equal(seen[0].init.headers['x-taskboard-client'], 'page')
    assert.deepEqual(JSON.parse(seen[0].init.body), {
      sessionId: 'session-42',
      op: 'shelve',
      taskId: 't-1',
      reason: '等上游发布',
    })
    assert.match(textOf(mounted.tree()), /已挂起这个任务/)
  })
})

test('挂起②:子任务行也有挂起按钮,body 带 subtaskId;宿主拒绝时把错误显示在输入层里', async () => {
  const { exports, react } = await loadBundle()
  const internals = exports.__internals
  await withStorage(async () => {
    const mounted = mount(react, internals.TaskboardPage, coordProps(sampleView(), 'session-42'))
    const button = findAll(mounted.tree(), (node) => node.type === 'button' && node.props['data-subtask-shelve'] === 's-1')[0]
    assert.ok(button)
    button.props.onClick({ stopPropagation() {} })
    const input = findAll(mounted.tree(), (node) => node.props && node.props['data-shelve-input'] === 't:t-1/s:s-1')[0]
    assert.ok(input, '子任务的输入层键带 subtaskId')
    input.props.onChange({ target: { value: '这条先不做' } })
    const seen = await withFetch(async () => {
      findAll(mounted.tree(), (node) => node.type === 'button' && node.props['data-shelve-confirm'] === 't:t-1/s:s-1')[0].props.onClick()
      await flush()
    }, { ok: false, code: 'TASKBOARD_SHELVE_NOT_ALLOWED', error: '页面上只能挂起「进行中」的条目' })
    assert.equal(seen.length, 1)
    assert.deepEqual(JSON.parse(seen[0].init.body), {
      sessionId: 'session-42',
      op: 'shelve',
      taskId: 't-1',
      subtaskId: 's-1',
      reason: '这条先不做',
    })
    // 失败时输入层不收起,错误就地显示
    const form = findAll(mounted.tree(), (node) => node.props && node.props['data-shelve-form'] === 't:t-1/s:s-1')[0]
    assert.ok(form, '失败后输入层仍在')
    assert.equal(textOf(form).includes('只能挂起「进行中」'), true)
  })
})


// ── 第八轮:新建任务可贴图(Ctrl+V → 缩略图 → 提交 → 卡片上仍可见) ─────────────────

/**
 * 造一条粘贴事件。
 * @param {Array<object>} files 假 File(type/size/name)。
 * @returns {object} 事件对象。
 */
function pasteEvent(files) {
  const prevented = { count: 0 }
  const event = {
    clipboardData: { items: files.map((file) => ({ kind: 'file', type: file.type, getAsFile: () => file })) },
    preventDefault() { prevented.count += 1 },
  }
  return { event, prevented }
}

/** 假 File:只有贴图代码会读的字段。 */
function fakeImage(name, type, size = 2048) {
  return { name, type, size }
}

/**
 * 假的 fetch:按 URL 前缀路由,回不同的 JSON(贴图 + 写任务两条链)。
 * @param {Function} run 断言体。
 * @param {Array<{match: string, body: object, status?: number}>} routes 路由表。
 * @returns {Promise<Array<{url: string, init: object}>>} 收到的请求。
 */
async function withFetchRoutes(run, routes) {
  const seen = []
  const original = globalThis.fetch
  globalThis.fetch = (url, init) => {
    seen.push({ url, init })
    const hit = routes.find((route) => String(url).startsWith(route.match))
    const body = hit === undefined ? { ok: false, error: 'no route for ' + String(url) } : hit.body
    return Promise.resolve(new Response(JSON.stringify(body), { status: hit?.status ?? 200, headers: { 'content-type': 'application/json' } }))
  }
  try {
    await run()
    await new Promise((resolve) => setImmediate(resolve))
  } finally {
    globalThis.fetch = original
  }
  return seen
}

test('贴图①:表单 Ctrl+V 收图 → 缩略图出现;点 × 移除;提示文案跟着换', async () => {
  const { exports, react } = await loadBundle()
  const internals = exports.__internals
  await withStorage(async () => {
    const mounted = mount(react, internals.TaskboardPage, coordProps(sampleView(), 'session-42'))
    // 点右上角「新建任务」打开表单
    findAll(mounted.tree(), (node) => node.type === 'button' && textOf(node) === '新建任务')[0].props.onClick()
    const form = findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-form'] !== undefined)[0]
    assert.ok(form, '表单已打开')
    assert.match(textOf(form), /Ctrl\+V/)
    const { event, prevented } = pasteEvent([fakeImage('a.png', 'image/png'), fakeImage('b.jpg', 'image/jpeg')])
    form.props.onPaste(event)
    assert.equal(prevented.count, 1, '有图片时拦掉默认粘贴')
    const thumbs = findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-form-image'] !== undefined)
    assert.equal(thumbs.length, 2, '两张缩略图')
    assert.equal(findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-form-images'] !== undefined)[0].props['data-taskboard-form-images'], '2')
    const remove = findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-form-image-remove'] !== undefined)[0]
    remove.props.onClick({ preventDefault() {}, stopPropagation() {} })
    assert.equal(findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-form-image'] !== undefined).length, 1, '移除后剩一张')
    // 纯文本粘贴:不拦、不产生缩略图
    const text = { clipboardData: { items: [{ kind: 'string', type: 'text/plain' }] }, preventDefault() { text.prevented = true } }
    findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-form'] !== undefined)[0].props.onPaste(text)
    assert.notEqual(text.prevented, true, '纯文本不拦默认粘贴')
  })
})

test('贴图⑥:点缩略图开灯箱;data URL / 普通 URL 都能显示;左右切换 / 遮罩与 Esc 关闭', async () => {
  const { exports, react } = await loadBundle()
  const internals = exports.__internals
  const originalCreate = URL.createObjectURL
  const originalRevoke = URL.revokeObjectURL
  URL.createObjectURL = (file) => file.name === 'data.png' ? 'data:image/png;base64,AAAA' : 'https://example.test/photo.jpg'
  URL.revokeObjectURL = () => {}
  try {
    await withStorage(async () => {
      const mounted = mount(react, internals.TaskboardPage, coordProps(sampleView(), 'session-42'))
      findAll(mounted.tree(), (node) => node.type === 'button' && textOf(node) === '新建任务')[0].props.onClick()
      const form = findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-form'] !== undefined)[0]
      form.props.onPaste(pasteEvent([fakeImage('data.png', 'image/png'), fakeImage('normal.jpg', 'image/jpeg')]).event)
      const thumbs = findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-form-thumb-open'] !== undefined)
      assert.equal(thumbs.length, 2)
      assert.equal(thumbs[0].props.style.cursor, 'zoom-in', '缩略图给可点击暗示')
      thumbs[0].props.onClick()
      let box = findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-lightbox'] !== undefined)[0]
      assert.ok(box, '灯箱打开')
      assert.equal(box.props['data-lightbox-index'], '0')
      assert.equal(box.props['data-lightbox-count'], '2')
      assert.equal(findAll(box, (node) => node.props && node.props['data-lightbox-image'] !== undefined)[0].props.src, 'data:image/png;base64,AAAA', 'data URL 直接显示')
      const next = findAll(mounted.tree(), (node) => node.props && node.props['data-lightbox-next'] !== undefined)[0]
      next.props.onClick({ stopPropagation() {} })
      box = findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-lightbox'] !== undefined)[0]
      assert.equal(box.props['data-lightbox-index'], '1')
      assert.equal(findAll(box, (node) => node.props && node.props['data-lightbox-image'] !== undefined)[0].props.src, 'https://example.test/photo.jpg', '普通 URL 也能显示')
      findAll(mounted.tree(), (node) => node.props && node.props['data-lightbox-prev'] !== undefined)[0].props.onClick({ stopPropagation() {} })
      assert.equal(findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-lightbox'] !== undefined)[0].props['data-lightbox-index'], '0')
      // 遮罩点击关闭
      box = findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-lightbox'] !== undefined)[0]
      box.props.onClick()
      assert.equal(findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-lightbox'] !== undefined).length, 0, '点遮罩关闭')
      // 再点第二张,用 Esc / 关闭按钮验证
      findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-form-thumb-open'] !== undefined)[1].props.onClick()
      box = findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-lightbox'] !== undefined)[0]
      box.props.onKeyDown({ key: 'Escape', preventDefault() {} })
      assert.equal(findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-lightbox'] !== undefined).length, 0, 'Esc 关闭')
    })
  } finally {
    URL.createObjectURL = originalCreate
    URL.revokeObjectURL = originalRevoke
  }
})

test('贴图②:格式不支持 / 超过 8MB / 超过 6 张 —— 都给明确中文提示,不静默', async () => {
  const { exports, react } = await loadBundle()
  const internals = exports.__internals
  await withStorage(async () => {
    const mounted = mount(react, internals.TaskboardPage, coordProps(sampleView(), 'session-42'))
    findAll(mounted.tree(), (node) => node.type === 'button' && textOf(node) === '新建任务')[0].props.onClick()
    const openForm = () => findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-form'] !== undefined)[0]
    openForm().props.onPaste(pasteEvent([fakeImage('x.svg', 'image/svg+xml')]).event)
    assert.match(textOf(mounted.tree()), /不支持这种图片格式/)
    assert.equal(findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-form-image'] !== undefined).length, 0)
    openForm().props.onPaste(pasteEvent([fakeImage('big.png', 'image/png', internals.MAX_IMAGE_BYTES + 1)]).event)
    assert.match(textOf(mounted.tree()), /超过 8 MB 上限/)
    const six = []
    for (let index = 0; index < internals.MAX_IMAGES + 1; index += 1) six.push(fakeImage('n' + index + '.png', 'image/png'))
    openForm().props.onPaste(pasteEvent(six).event)
    assert.equal(findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-form-image'] !== undefined).length, internals.MAX_IMAGES)
    assert.match(textOf(mounted.tree()), /最多 6 张图/)
  })
})

test('贴图③:提交时先 POST 图片字节到 /api/taskboard/attachment,再把引用写进 create-task', async () => {
  const { exports, react } = await loadBundle()
  const internals = exports.__internals
  const ref = { attachmentId: 'sha256:' + 'a'.repeat(64), mediaType: 'image/png', bytes: 2048, width: 640, height: 480, name: 'a.png' }
  await withStorage(async () => {
    const mounted = mount(react, internals.TaskboardPage, coordProps(sampleView(), 'session-42'))
    findAll(mounted.tree(), (node) => node.type === 'button' && textOf(node) === '新建任务')[0].props.onClick()
    const title = findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-form-title'] !== undefined)[0]
    assert.equal(title.type, 'textarea', '「任务」输入框是多行 textarea')
    title.props.onChange({ target: { value: '带图的任务' } })
    findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-form'] !== undefined)[0].props.onPaste(pasteEvent([fakeImage('a.png', 'image/png')]).event)
    const seen = await withFetchRoutes(async () => {
      findAll(mounted.tree(), (node) => node.type === 'button' && textOf(node) === '创建')[0].props.onClick()
      await flush()
      await flush()
    }, [
      { match: '/api/taskboard/attachment', body: { ok: true, attachment: ref } },
      { match: '/api/taskboard/write', body: { ok: true, action: 'created', view: { tasks: [] } } },
    ])
    assert.equal(seen.length, 2)
    assert.match(seen[0].url, /^\/api\/taskboard\/attachment\?mediaType=image%2Fpng&name=a\.png&sessionId=session-42$/, '要带 sessionId:宿主按它做每分钟 ≤10 张的限流桶')
    assert.equal(seen[0].init.method, 'POST')
    assert.equal(seen[0].init.headers['content-type'], 'application/octet-stream')
    assert.equal(seen[0].init.headers['x-taskboard-client'], 'page')
    assert.equal(seen[1].url, '/api/taskboard/write')
    const body = JSON.parse(seen[1].init.body)
    assert.equal(body.op, 'create-task')
    // 第十八轮:输入框里的内容作为 **detail(全文)** 提交,不再直接当标题
    assert.equal(body.detail, '带图的任务')
    assert.equal(body.title, '', '有全文时不发 title:标题归宿主那次独立调用生成')
    assert.deepEqual(body.images, [ref], '只带引用,不带字节')
    assert.match(textOf(mounted.tree()), /带 1 张图/)
  })
})

test('贴图④:卡片上渲染缩略图,src 指向取图通道;task.images 为空时不渲染', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  await withStorage(async () => {
    const view = sampleView()
    view.tasks[0].images = [{ attachmentId: 'sha256:' + 'b'.repeat(64), mediaType: 'image/jpeg', bytes: 4096, width: 800, height: 600, name: 'shot.jpg' }]
    const tree = internals.TaskboardPage(coordProps(view))
    const strip = findAll(tree, (node) => node.props && node.props['data-task-images'] !== undefined)
    assert.equal(strip.length, 1, '只有带图的那张卡片有图片条')
    assert.equal(strip[0].props['data-task-image-count'], '1')
    const img = findAll(strip[0], (node) => node.type === 'img')[0]
    assert.match(img.props.src, /^\/api\/taskboard\/attachment\?attachmentId=sha256%3Ab{64}/)
    assert.match(img.props.src, /mediaType=image%2Fjpeg/)
    assert.match(img.props.src, /bytes=4096&width=800&height=600/)
    // 没有 images 字段的老视图:不渲染图片条,也不报错
    const plain = internals.TaskboardPage(coordProps(sampleView()))
    assert.equal(findAll(plain, (node) => node.props && node.props['data-task-images'] !== undefined).length, 0)
  })
})

/** 装一个「假 document」:页面打开灯箱时要记 document.activeElement,关闭时 focus 回去。 */
function withFakeDocument(activeElement, run) {
  const previous = globalThis.document
  // querySelector / getElementById 都给空实现:页面渲染时的侧栏探测在假 document 下要能跑完
  globalThis.document = { activeElement, getElementById: () => null, querySelector: () => null }
  try {
    run()
  } finally {
    if (previous === undefined) delete globalThis.document
    else globalThis.document = previous
  }
}

/** 一条带图的视图(doing,卡片默认展开,图片条直接渲染在卡上)。 */
function viewWithImages(count) {
  const view = sampleView()
  view.tasks[0].images = Array.from({ length: count ?? 1 }, (_, index) => ({
    attachmentId: 'sha256:' + String(index + 1).repeat(64),
    mediaType: 'image/png',
    bytes: 4096 + index,
    width: 800 + index,
    height: 600,
    name: index === 0 ? 'shot.png' : 'second.png',
  }))
  return view
}

/** 取当前树里的灯箱节点(没有就 undefined)。 */
function lightboxOf(tree) {
  return findAll(tree, (node) => node.props && node.props['data-taskboard-lightbox'] !== undefined)[0]
}

test('卡片图片①:缩略图是原生 button(Enter/Space 能开),不再是跳新标签页的链接', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  await withStorage(async () => {
    const tree = internals.TaskboardPage(coordProps(viewWithImages(2)))
    const strip = findAll(tree, (node) => node.props && node.props['data-task-images'] !== undefined)[0]
    const opens = findAll(strip, (node) => node.props && node.props['data-task-image-open'] !== undefined)
    assert.equal(opens.length, 2, '两张图各一个可点缩略图')
    for (const node of opens) {
      assert.equal(node.type, 'button', '原生 button:Enter / Space 由浏览器给出')
      assert.equal(node.props.type, 'button')
      assert.equal(node.props.href, undefined, '不再是链接')
      assert.equal(node.props.target, undefined, '不再跳新标签页')
      assert.equal(node.props.onKeyDown, undefined, '不自己拦键,免得 Enter 触发两次')
      assert.equal(node.props.style.cursor, 'zoom-in', '鼠标上是放大镜,提示能点')
      assert.equal(node.props['data-taskboard-thumb-affordance'], '', '带悬停/聚焦样式钩子')
      assert.match(node.props.title, /点开看原图/)
      assert.match(node.props['aria-label'], /^查看原图 /)
    }
    assert.equal(findAll(strip, (node) => node.type === 'a').length, 0, '图片条里不再有 <a>')
  })
})

test('卡片图片②:点缩略图开灯箱,大图 src 与缩略图是同一个原图地址(没有缩略/缩放参数)', async () => {
  const { exports, react } = await loadBundle()
  const internals = exports.__internals
  await withStorage(async () => {
    const mounted = mount(react, internals.TaskboardPage, coordProps(viewWithImages(2)))
    const strip = findAll(mounted.tree(), (node) => node.props && node.props['data-task-images'] !== undefined)[0]
    const thumbImgs = findAll(strip, (node) => node.type === 'img')
    const thumbImg = thumbImgs[1]
    const second = findAll(mounted.tree(), (node) => node.props && node.props['data-task-image-open'] === '1')[0]
    second.props.onClick()
    const box = lightboxOf(mounted.tree())
    assert.ok(box, '灯箱打开')
    assert.equal(box.props.role, 'dialog')
    assert.equal(box.props['aria-modal'], 'true')
    assert.equal(box.props['aria-label'], '图片预览')
    assert.equal(box.props['data-lightbox-index'], '1', '点第二张就开第二张')
    assert.equal(box.props['data-lightbox-count'], '2')
    const big = findAll(box, (node) => node.props && node.props['data-lightbox-image'] !== undefined)[0]
    assert.match(big.props.src, /^\/api\/taskboard\/attachment\?attachmentId=sha256%3A/, '走宿主的取图通道')
    assert.equal(big.props.src, thumbImg.props.src, '大图与缩略图是同一份原图数据')
    // width / height 是宿主逐项核对的**引用字段**(不是取图参数),所以只排掉真正的缩略/缩放参数
    assert.equal(/[?&](thumb|thumbnail|resize|scale|w|h)=/.test(big.props.src), false, '取图地址没有缩略/缩放参数')
    assert.match(textOf(box), /2 \/ 2/, '标题带上序号与总数')
    // 整条图片条都进了清单:左右切换还能用
    findAll(box, (node) => node.props && node.props['data-lightbox-prev'] !== undefined)[0].props.onClick({ stopPropagation() {} })
    assert.equal(lightboxOf(mounted.tree()).props['data-lightbox-index'], '0')
    assert.equal(findAll(lightboxOf(mounted.tree()), (node) => node.props && node.props['data-lightbox-image'] !== undefined)[0].props.src, thumbImgs[0].props.src, '翻到第一张也是它自己的原图')
  })
})

test('卡片图片③:Esc / 点遮罩 / × 都能关;关闭后焦点还给打开它的那张缩略图', async () => {
  const { exports, react } = await loadBundle()
  const internals = exports.__internals
  await withStorage(async () => {
    const focused = []
    const opener = { focus() { focused.push('opener') } }
    withFakeDocument(opener, () => {
      const mounted = mount(react, internals.TaskboardPage, coordProps(viewWithImages(1)))
      const openThumb = () => findAll(mounted.tree(), (node) => node.props && node.props['data-task-image-open'] !== undefined)[0].props.onClick()
      // Esc
      openThumb()
      assert.ok(lightboxOf(mounted.tree()), '先开着')
      lightboxOf(mounted.tree()).props.onKeyDown({ key: 'Escape', preventDefault() {} })
      assert.equal(lightboxOf(mounted.tree()), undefined, 'Esc 关闭')
      assert.deepEqual(focused, ['opener'], '焦点还给缩略图')
      // 点遮罩(遮罩就是灯箱这层容器的点击)
      openThumb()
      lightboxOf(mounted.tree()).props.onClick()
      assert.equal(lightboxOf(mounted.tree()), undefined, '点遮罩关闭')
      // × 关闭
      openThumb()
      findAll(lightboxOf(mounted.tree()), (node) => node.props && node.props['data-lightbox-close'] !== undefined)[0].props.onClick({ stopPropagation() {} })
      assert.equal(lightboxOf(mounted.tree()), undefined, '× 关闭')
      assert.equal(focused.length, 3, '每次关闭都把焦点还回去')
    })
  })
})

test('卡片图片④:灯箱是 fixed 覆盖层,开着不改页面布局;窄屏按视口收缩', async () => {
  const { exports, react } = await loadBundle()
  const internals = exports.__internals
  await withStorage(async () => {
    const mounted = mount(react, internals.TaskboardPage, coordProps(viewWithImages(1)))
    const styleOf = (node) => JSON.stringify(node.props.style)
    const pick = (tree, key) => findAll(tree, (node) => node.props && node.props[key] !== undefined)[0]
    const rootStyleBefore = styleOf(mounted.tree())
    const scrollStyleBefore = styleOf(pick(mounted.tree(), 'data-taskboard-scroll-area'))
    const columnStyleBefore = styleOf(pick(mounted.tree(), 'data-task-column'))
    pick(mounted.tree(), 'data-task-image-open').props.onClick()
    const root = mounted.tree()
    assert.equal(styleOf(root), rootStyleBefore, '根样式不变')
    assert.equal(styleOf(pick(root, 'data-taskboard-scroll-area')), scrollStyleBefore, '滚动区样式不变')
    assert.equal(styleOf(pick(root, 'data-task-column')), columnStyleBefore, '列样式不变')
    const box = lightboxOf(root)
    assert.equal(box.props.style.position, 'fixed', '覆盖层脱离文档流')
    assert.equal(box.props.style.inset, 0)
    assert.ok(Number(box.props.style.zIndex) >= 1000, '盖在页面与浮层输入框之上')
    assert.equal(root.children[root.children.length - 1], box, '灯箱挂在页面根最后,不受列/表单滚动容器裁剪')
    const big = findAll(box, (node) => node.props && node.props['data-lightbox-image'] !== undefined)[0]
    assert.equal(big.props.style.maxWidth, '92vw', '窄屏按视口收缩,不会横着出格')
    assert.equal(big.props.style.maxHeight, '82vh')
  })
})

test('贴图⑤:imageUrlOf / formatBytes / defaultImageName 三个纯函数', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  assert.equal(internals.formatBytes(0), '0 B')
  assert.equal(internals.formatBytes(1536), '1.5 KB')
  assert.equal(internals.formatBytes(2097152), '2.0 MB')
  assert.equal(internals.defaultImageName('image/jpeg'), '粘贴图片.jpg')
  const url = internals.imageUrlOf({ attachmentId: 'sha256:' + 'c'.repeat(64), mediaType: 'image/png', bytes: 10, width: 2, height: 3, name: 'x y.png' })
  assert.match(url, /attachmentId=sha256%3A/)
  assert.match(url, /name=x%20y\.png$/)
})

test('侧栏收起:内边距按官方 data-sidebar-collapsed + 索引条右边界算,收起 68 / 展开 20', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  const writes = []
  const attrs = new Map()
  const previousDocument = globalThis.document
  const makeRoot = () => ({
    style: { setProperty: (name, value) => writes.push([name, value]) },
    getAttribute: (name) => (attrs.has(name) ? attrs.get(name) : null),
    setAttribute: (name, value) => attrs.set(name, value),
  })
  // 展开态:没有 data-sidebar-collapsed
  globalThis.document = { documentElement: makeRoot(), querySelector: () => null }
  try {
    assert.equal(internals.computePagePadLeft(), internals.BASE_PAD_LEFT)
    // 收起态 + 索引条 56px(实测值):56 + 12 呼吸位
    globalThis.document = {
      documentElement: makeRoot(),
      querySelector: (selector) => {
        if (selector === '[data-sidebar-collapsed]') return {}
        if (selector === '.sr-frame') return { getBoundingClientRect: () => ({ width: 56, right: 56 }) }
        return null
      },
    }
    assert.equal(internals.computePagePadLeft(), 56 + internals.RAIL_GAP)
    assert.equal(internals.syncRailInset(), 68)
    assert.deepEqual(writes[writes.length - 1], [internals.PAD_LEFT_VAR, '68px'])
    assert.equal(attrs.get('data-taskboard-page-pad'), '68')
    assert.equal(attrs.get('data-taskboard-page-rail'), 'collapsed')
    // 浏览器 grid-rail 形态:内容列本来就从 56 起,56 + 12 − 56 = 12 < 20 ⇒ 保持 20(不会平白多出空隙)
    globalThis.document = {
      documentElement: makeRoot(),
      querySelector: (selector) => {
        if (selector === '[data-sidebar-collapsed]') return {}
        if (selector === '.sr-frame') return { getBoundingClientRect: () => ({ width: 56, right: 56 }) }
        if (selector === '[data-taskboard-page]') return { getBoundingClientRect: () => ({ left: 56, width: 800 }) }
        return null
      },
    }
    assert.equal(internals.computePagePadLeft(), internals.BASE_PAD_LEFT, 'grid-rail 形态保持 20(改前改后同为 76 = 56 + 20)')
    // 索引条量不到(插件被停用):退回轨道默认宽 56,仍然让出 68,不会压字
    globalThis.document = {
      documentElement: makeRoot(),
      querySelector: (selector) => (selector === '[data-sidebar-collapsed]' ? {} : null),
    }
    assert.equal(internals.computePagePadLeft(), internals.RAIL_FALLBACK_TRACK + internals.RAIL_GAP)
    // 内联样式确实读变量(内边距不写死 20px)
    const tree = internals.TaskboardPage(coordProps(sampleView()))
    const rootStyle = findAll(tree, (node) => node.props && node.props['data-taskboard-page'] !== undefined)[0].props.style
    assert.match(String(rootStyle.padding), /var\(--taskboard-page-pad-left, 20px\)/)
  } finally {
    globalThis.document = previousDocument
  }
})


// ── 第十轮:新建任务草稿(按会话隔离,退出可恢复) ─────────────────────────

test('草稿⓪:纯函数读写/判空/按会话隔离/坏 JSON 与无 storage 降级', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  assert.equal(internals.draftIsEmpty(internals.emptyDraft()), true, '空草稿 = 没有可恢复内容')
  assert.equal(internals.draftIsEmpty({ title: '  ', subtasks: '\n' }), true, '全空白也算空')
  assert.equal(internals.draftIsEmpty({ title: '有内容' }), false)
  await withStorage(async (storage) => {
    const key = internals.DRAFT_KEY_PREFIX + 's1'
    internals.writeDraft('s1', { title: '   ', subtasks: '' })
    assert.equal(storage.getItem(key), null, '全空白不写键')
    internals.writeDraft('s1', { title: '半成品', subtasks: '第一步' })
    assert.deepEqual(internals.readDraft('s1'), { title: '半成品', subtasks: '第一步' })
    assert.deepEqual(internals.readDraft('s2'), { title: '', subtasks: '' }, '按会话隔离')
    storage.setItem(key, '{坏 JSON')
    assert.deepEqual(internals.readDraft('s1'), { title: '', subtasks: '' }, '坏数据当空,不抛错')
    storage.setItem(key, JSON.stringify({ title: 42, subtasks: null, decisions: '旧草稿里的待决策项' }))
    assert.deepEqual(internals.readDraft('s1'), { title: '', subtasks: '' }, '非字符串字段被丢掉,旧 decisions 字段也被忽略')
    // 旧草稿只有 decisions:不能因为它让表单"有草稿"自动打开(表单已没有这个字段)
    storage.setItem(key, JSON.stringify({ decisions: '要定吗? | 行 | 不行' }))
    assert.deepEqual(internals.readDraft('s1'), { title: '', subtasks: '' })
    assert.equal(internals.draftIsEmpty(internals.readDraft('s1')), true)
    internals.clearDraft('s1')
    assert.equal(storage.getItem(key), null)
  })
  const saved = globalThis.window.localStorage
  delete globalThis.window.localStorage
  try {
    assert.deepEqual(internals.readDraft('s1'), { title: '', subtasks: '' }, '没有 storage 时读成空')
    internals.writeDraft('s1', { title: 'x' })
    internals.clearDraft('s1')
  } finally {
    globalThis.window.localStorage = saved
  }
})

test('草稿①:填一半收起/重新打开 → 自动恢复任务/子任务;提交成功才清空', async () => {
  const { exports, react } = await loadBundle()
  const internals = exports.__internals
  await withStorage(async (storage) => {
    const key = internals.DRAFT_KEY_PREFIX + 'session-42'
    const first = mount(react, internals.TaskboardPage, coordProps(sampleView(), 'session-42'))
    assert.equal(findAll(first.tree(), (node) => node.props && node.props['data-taskboard-form'] !== undefined).length, 0, '没有草稿时表单不自动打开')
    findAll(first.tree(), (node) => node.type === 'button' && textOf(node) === '新建任务')[0].props.onClick()
    const form = () => findAll(first.tree(), (node) => node.props && node.props['data-taskboard-form'] !== undefined)[0]
    assert.ok(form(), '点「新建任务」打开表单')
    findAll(first.tree(), (node) => node.props && node.props['data-taskboard-form-title'] !== undefined)[0]
      .props.onChange({ target: { value: '半成品任务' } })
    findAll(first.tree(), (node) => node.props && node.props['data-taskboard-form-subtasks'] !== undefined)[0]
      .props.onChange({ target: { value: '第一步\n第二步' } })
    assert.deepEqual(JSON.parse(storage.getItem(key)), {
      title: '半成品任务',
      subtasks: '第一步\n第二步',
    })
    assert.equal(form().props['data-taskboard-draft'], 'pending')
    // 点「收起」:表单收起,草稿保留
    findAll(first.tree(), (node) => node.props && node.props['data-taskboard-form-cancel'] !== undefined)[0].props.onClick()
    assert.equal(findAll(first.tree(), (node) => node.props && node.props['data-taskboard-form'] !== undefined).length, 0)
    assert.ok(storage.getItem(key), '收起不等于丢弃')
    // 重新打开:内容原样回来
    findAll(first.tree(), (node) => node.type === 'button' && textOf(node) === '新建任务')[0].props.onClick()
    assert.equal(findAll(first.tree(), (node) => node.props && node.props['data-taskboard-form-title'] !== undefined)[0].props.value, '半成品任务')
    // 模拟退出/刷新(重新挂载):有草稿自动打开并标注已恢复
    const second = mount(react, internals.TaskboardPage, coordProps(sampleView(), 'session-42'))
    const restored = findAll(second.tree(), (node) => node.props && node.props['data-taskboard-form'] !== undefined)[0]
    assert.ok(restored, '有草稿时再次打开页面直接恢复表单')
    assert.equal(restored.props['data-taskboard-draft-restored'], '1')
    assert.match(textOf(restored), /已恢复上次未提交的草稿/)
    assert.equal(findAll(second.tree(), (node) => node.props && node.props['data-taskboard-form-title'] !== undefined)[0].props.value, '半成品任务')
    assert.equal(findAll(second.tree(), (node) => node.props && node.props['data-taskboard-form-subtasks'] !== undefined)[0].props.value, '第一步\n第二步')
    // 提交成功 → 清草稿、收起表单
    await withFetch(async () => {
      findAll(second.tree(), (node) => node.type === 'button' && textOf(node) === '创建')[0].props.onClick()
      await flush()
      await flush()
    })
    assert.equal(storage.getItem(key), null, '提交成功后草稿清空')
    assert.equal(findAll(second.tree(), (node) => node.props && node.props['data-taskboard-form'] !== undefined).length, 0)
  })
})

test('草稿②:丢弃草稿有明确入口,按会话隔离,不误伤别的会话', async () => {
  const { exports, react } = await loadBundle()
  const internals = exports.__internals
  await withStorage(async (storage) => {
    // 会话 A 写一份草稿
    const a = mount(react, internals.TaskboardPage, coordProps(sampleView(), 'session-A'))
    findAll(a.tree(), (node) => node.type === 'button' && textOf(node) === '新建任务')[0].props.onClick()
    findAll(a.tree(), (node) => node.props && node.props['data-taskboard-form-title'] !== undefined)[0]
      .props.onChange({ target: { value: 'A 的草稿' } })
    assert.ok(storage.getItem(internals.DRAFT_KEY_PREFIX + 'session-A'))
    // 会话 B:不该看到 A 的草稿,也不自动打开
    const b = mount(react, internals.TaskboardPage, coordProps(sampleView(), 'session-B'))
    assert.equal(findAll(b.tree(), (node) => node.props && node.props['data-taskboard-form'] !== undefined).length, 0)
    assert.equal(storage.getItem(internals.DRAFT_KEY_PREFIX + 'session-B'), null)
    // 回会话 A:草稿还在,点「丢弃草稿」清掉
    const a2 = mount(react, internals.TaskboardPage, coordProps(sampleView(), 'session-A'))
    assert.equal(findAll(a2.tree(), (node) => node.props && node.props['data-taskboard-form-title'] !== undefined)[0].props.value, 'A 的草稿')
    findAll(a2.tree(), (node) => node.props && node.props['data-taskboard-draft-discard'] !== undefined)[0].props.onClick()
    assert.equal(storage.getItem(internals.DRAFT_KEY_PREFIX + 'session-A'), null)
    assert.equal(findAll(a2.tree(), (node) => node.props && node.props['data-taskboard-form'] !== undefined).length, 0, '丢弃后收起空表单')
    assert.match(textOf(a2.tree()), /已丢弃草稿/)
  })
})

test('草稿③:只输入空白不产生草稿;表单字段值来自草稿而不是写死的初始值', async () => {
  const { exports, react } = await loadBundle()
  const internals = exports.__internals
  await withStorage(async (storage) => {
    const mounted = mount(react, internals.TaskboardPage, coordProps(sampleView(), 'session-42'))
    findAll(mounted.tree(), (node) => node.type === 'button' && textOf(node) === '新建任务')[0].props.onClick()
    findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-form-title'] !== undefined)[0]
      .props.onChange({ target: { value: '   ' } })
    assert.equal(storage.getItem(internals.DRAFT_KEY_PREFIX + 'session-42'), null, '空白不落盘')
    const form = findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-form'] !== undefined)[0]
    assert.equal(form.props['data-taskboard-draft'], 'empty')
    assert.equal(findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-draft-discard'] !== undefined).length, 0, '没有草稿时不显示丢弃入口')
  })
})

// ── 第十轮:视口不往下拉(页面不滚,只有内容区滚) ─────────────────────────

test('视口:根不滚动、头部固定、唯一滚动容器在内容区,移动端同样', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  const S = internals.styles
  assert.equal(S.root.overflow, 'hidden', '页面本身不滚')
  assert.equal(S.root.display, 'flex')
  assert.equal(S.root.flexDirection, 'column')
  assert.equal(S.root.minHeight, 0)
  assert.match(S.root.padding, /--dsh-composer-height/, '底部给浮层输入框让位')
  assert.equal(S.scroll.overflowY, 'auto', '只有内容区滚')
  assert.equal(S.scroll.overflowX, 'hidden')
  assert.equal(S.scroll.flex, '1 1 auto')
  assert.equal(S.scroll.minHeight, 0)
  assert.equal(S.scroll.overscrollBehavior, 'contain')
  // 第十四轮:scroll 同时是两栏面板的定高框;每列列表自己做滚动容器
  assert.equal(S.scroll.display, 'flex')
  assert.equal(S.scroll.flexDirection, 'column')
  assert.equal(S.columns.display, 'flex')
  assert.equal(S.columns.alignItems, 'stretch')
  assert.equal(S.columns.flex, '1 1 auto', 'columns 吃满内容区剩余高度')
  assert.equal(S.columns.minHeight, 0, 'flex 子项必须 min-height:0,否则被内容撑开')
  assert.equal(S.column.minHeight, 0)
  assert.equal(S.columnHead.flex, 'none', '列头固定,不随列表滚')
  assert.equal(S.columnList.flex, '1 1 auto')
  assert.equal(S.columnList.minHeight, 0)
  assert.equal(S.columnList.overflowY, 'auto', '列内列表自己滚')
  assert.match(S.columnList.padding, /16px/, '列表底部留 16px,最后一张卡不贴输入框')
  assert.equal(S.columnsNarrow.flex, '0 0 auto', '窄屏列按内容高排,不参与分高')
  assert.equal(S.form.overflow, 'hidden', '圆角裁剪;表单按内容自动增高')
  assert.equal(S.form.flex, '0 0 auto', '表单按内容高度自动拉伸,不再和列表分摊 flex 收缩')
  assert.equal(S.form.minHeight, 0, '不再保底 132px:卡片高度永远不超过剩余高度框(超矮窗口也不越界)')
  // 第二十二轮:不再写死 calc(100vh - 120px)(没扣页头/分页/筛选、也没扣底部给浮层输入框让的位,
  // 900px 窗口里卡片底边会落到 916px)。改成相对「剩余高度框」的 100%,由布局引擎自己算。
  assert.equal(S.form.maxHeight, '100%', '卡片上限 = 剩余高度框的高度(不含页头与底部让位)')
  assert.equal(S.content.display, 'flex', '表单与内容区共处一层「剩余高度框」')
  assert.equal(S.content.flex, '1 1 auto', '剩余高度框吃掉页头/分页/筛选之后的空间')
  assert.equal(S.content.minHeight, 0, 'flex 子项必须 min-height:0,否则被内容撑开')
  assert.equal(S.content.flexDirection, 'column')
  assert.equal(S.content.overflow, 'visible', '展开表单时超高的任务列表仍由 root 整体滚')
  assert.equal(S.formBody.overflowY, 'auto', '字段区是卡片里唯一的滚动容器')
  assert.equal(S.formActions.flex, 'none', '操作行常驻卡片底边,不跟着字段区滚')
  // 第二十二轮:输入框按内容长高,不许被字段区的 flex 压回去(压回去 + overflow:hidden = 文字消失)
  assert.equal(S.titleInput.flexShrink, 0, '任务输入框不参与 flex 收缩')
  assert.equal(S.titleInput.maxHeight, undefined, '输入框没有任何高度上限')
  assert.equal(S.titleInput.overflow, 'hidden', '输入框自己不出滚动条')
  assert.equal(S.titleInput.resize, 'none', '不让手动拖高')
  assert.equal(S.titleInput.overflowWrap, 'anywhere', '超长单行在框内换行,不靠被藏掉的横向滚动')
  assert.equal(S.header.flex, 'none')
  assert.equal(S.filters.flex, 'none')

  const check = (width) => {
    const previous = globalThis.window.innerWidth
    globalThis.window.innerWidth = width
    try {
      const tree = internals.TaskboardPage(coordProps(sampleView()))
      const root = findAll(tree, (node) => node.props && node.props['data-taskboard-page'] !== undefined)[0]
      assert.equal(root.props['data-taskboard-viewport'], 'fixed')
      assert.equal(root.props['data-conversation-composer-overlay'], '', '要走 ConversationRoot 的浮层布局(否则整页仍会滚)')
      const scrolls = findAll(tree, (node) => node.props && node.props['data-taskboard-scroll'] !== undefined)
      assert.equal(scrolls.length, 1, '只有一个滚动容器')
      assert.equal(findAll(scrolls[0], (node) => node.props && node.props['data-taskboard-columns'] !== undefined).length, 1, '内容区在滚动容器里')
      // 第十四轮:两栏(1280)列表自己滚;窄屏(600)列表不滚,随内容区整体滚
      const lists = findAll(scrolls[0], (node) => node.props && node.props['data-taskboard-column-list'] !== undefined)
      assert.equal(lists.length, 2, '每列一个列表')
      for (const list of lists) {
        assert.equal(list.props['data-taskboard-column-scroll'], width >= 900 ? '1' : '0')
        if (width >= 900) {
          // 收起态用显式 overflow 简写,避免展开态的 overflow:visible 残留
          assert.equal(list.props.style.overflow, 'hidden auto')
          assert.equal(list.props.style.overflowY, 'auto')
          assert.equal(list.props.style.flex, '1 1 auto')
          assert.equal(list.props.style.minHeight, 0)
        } else {
          assert.equal(list.props.style, S.list)
        }
      }
      assert.equal(findAll(scrolls[0], (node) => node.props.style === S.header).length, 0, '头部不在滚动容器里')
      assert.equal(root.children.some((child) => child && child.props && child.props.style === S.header), true, '头部是根的固定子项')
      // 第二十二轮:滚动区不再直接挂 root,而是和表单一起住在「剩余高度框」里(卡片 100% 才有正确基准)
      const contentChild = root.children.find((child) => child && child.props && child.props['data-taskboard-content'] !== undefined)
      assert.ok(contentChild, '剩余高度框是根的固定子项')
      assert.equal(contentChild.props.style, S.content)
      const scrollChild = contentChild.children.find((child) => child && child.props && child.props['data-taskboard-scroll'] !== undefined)
      assert.ok(scrollChild, '滚动区在剩余高度框里')
      assert.equal(scrollChild.props.style.overflowY, 'auto')
      if (width >= 900) assert.equal(scrollChild.props.style.overflow, 'hidden auto')
    } finally {
      globalThis.window.innerWidth = previous
    }
  }
  check(1280)
  check(600)
})

test('列内滚动条:注入一段只作用于列列表的 8px 可见滚动条样式(幂等,无 document 不抛错)', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  assert.match(internals.COLUMN_SCROLLBAR_CSS, /\[data-taskboard-column-scroll="1"\]::-webkit-scrollbar\{width:8px/)
  assert.match(internals.COLUMN_SCROLLBAR_CSS, /scrollbar-width:thin/)
  assert.equal(internals.COLUMN_SCROLLBAR_STYLE_ID, 'dsh-taskboard-column-scrollbar')
  // 单测没有 document:函数必须安静返回,不能把渲染带崩
  assert.doesNotThrow(() => internals.ensureColumnScrollbarStyle())
  // 假 document:插一次;再调不重复插
  const created = []
  const previousDocument = globalThis.document
  globalThis.document = {
    head: { appendChild: (node) => created.push(node) },
    getElementById: (id) => created.find((node) => node.id === id) ?? null,
    createElement: (tag) => ({ tag, id: '', textContent: '' }),
  }
  try {
    internals.ensureColumnScrollbarStyle()
    internals.ensureColumnScrollbarStyle()
    assert.equal(created.length, 1, '同 id 只插一次')
    assert.equal(created[0].tag, 'style')
    assert.equal(created[0].textContent, internals.COLUMN_SCROLLBAR_CSS)
  } finally {
    globalThis.document = previousDocument
  }
})

test('滚动修复:表单展开时整页可滚;收起时恢复两栏列表独立滚动', async () => {
  const { exports, react } = await loadBundle()
  const internals = exports.__internals
  const S = internals.styles
  await withStorage(async () => {
    const mounted = mount(react, internals.TaskboardPage, coordProps(sampleView(), 'session-42'))
    findAll(mounted.tree(), (node) => node.type === 'button' && textOf(node) === '新建任务')[0].props.onClick()
    const root = findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-page'] !== undefined)[0]
    const scroll = findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-scroll'] !== undefined)[0]
    const form = findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-form'] !== undefined)[0]
    // 第二十二轮:表单和内容区一起住在「剩余高度框」里,表单 maxHeight:100% 以这层壳为基准
    const content = findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-content'] !== undefined)[0]
    assert.ok(content, '有剩余高度框')
    assert.equal(content.children.includes(form), true, '表单在剩余高度框里')
    assert.equal(content.children.includes(scroll), true, '内容区也在剩余高度框里')
    assert.equal(root.children.some((child) => child === content), true, '剩余高度框是根的子项')
    assert.equal(form.props.style.flex, '0 0 auto', '表单按内容高度自动拉伸')
    assert.equal(form.props.style.maxHeight, '100%', '卡片上限 = 剩余高度框,不再写死 100vh - 120px')
    assert.equal(root.props.style.overflow, 'hidden auto', '表单展开时 root 自己滚(纵向 auto,横向 hidden)')
    assert.equal(root.props.style.overscrollBehavior, 'contain')
    assert.equal(scroll.props.style.overflow, 'visible', '内容区不再当滚动容器')
    assert.equal(scroll.props.style.flex, '0 0 auto', '内容区按内容自然高度')
    const columns = findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-columns'] !== undefined)[0]
    assert.equal(columns.props.style.flex, '0 0 auto', '两列按内容自然高度')
    const lists = findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-column-list'] !== undefined)
    assert.equal(lists.length, 2)
    for (const list of lists) {
      assert.equal(list.props.style.overflow, 'visible', '展开时列表自己不滚,交给 root')
      assert.equal(list.props['data-taskboard-column-scroll'], '0')
    }
    const body = findAll(form, (node) => node.props && node.props['data-taskboard-form-body'] !== undefined)[0]
    assert.equal(body.props.style.overscrollBehavior, 'auto', '字段区滚到边界要把滚轮传给 root')
    // 收起表单:恢复原来的两栏独立滚动
    findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-form-cancel'] !== undefined)[0].props.onClick()
    const rootClosed = findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-page'] !== undefined)[0]
    const scrollClosed = findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-scroll'] !== undefined)[0]
    assert.equal(rootClosed.props.style, S.root, '收起后 root 回到不滚的固定布局')
    assert.equal(scrollClosed.props.style.overflow, 'hidden auto', '收起后内容区显式恢复纵向滚动')
    assert.equal(scrollClosed.props.style.overflowY, 'auto')
    assert.equal(scrollClosed.props.style.flex, '1 1 auto')
    const listsClosed = findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-column-list'] !== undefined)
    for (const list of listsClosed) {
      assert.equal(list.props.style.overflow, 'hidden auto', '展开→收起后列表不能残留 overflow:visible')
      assert.equal(list.props.style.overflowY, 'auto')
      assert.equal(list.props.style.flex, '1 1 auto')
      assert.equal(list.props['data-taskboard-column-scroll'], '1')
    }
  })
})

// ── 第二十二轮:任务描述输入框不封顶 + 卡片不越出视口 ─────────────────────

test('输入框①:1 行 = 基础两行高;100 行 / 5000 行照内容全高,不封顶', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  const S = internals.styles
  // 基础高度:空输入 / 1 行时 textarea 的 scrollHeight 就是它自己 rows=2 的高度(52px),
  // autoGrowTextarea 再 +2px 补左右边框 ⇒ 54px。CSS 那边还有 min-height:52px 兜底。
  const one = { style: {}, scrollHeight: 52 }
  internals.autoGrowTextarea(one)
  assert.equal(one.style.height, '54px', '1 行 = 基础两行高')
  assert.equal(S.titleInput.minHeight, '52px', 'CSS 兜底高度')
  // 100 行:写一遍全高(22px 行高 + 8px 上下 padding + 2px 边框),比一屏(≈740px)还高 —— 说明没有夹取
  const hundredScroll = 100 * 22 + 8
  const hundred = { style: {}, scrollHeight: hundredScroll }
  internals.autoGrowTextarea(hundred)
  assert.equal(hundred.style.height, String(hundredScroll + 2) + 'px')
  assert.ok(Number.parseFloat(hundred.style.height) > 740, '100 行高度已超过一屏,不能被卡片高度卡住')
  // 5000 行:照写全高,没有任何上限
  const hugeScroll = 5000 * 22 + 8
  const huge = { style: {}, scrollHeight: hugeScroll }
  internals.autoGrowTextarea(huge)
  assert.equal(huge.style.height, String(hugeScroll + 2) + 'px', '输入多少行就写多少行')
  // 先置 auto 再读 scrollHeight:内容变短也要能缩回去(不是只增不减)
  const writes = []
  const spy = {
    scrollHeight: 88,
    style: {
      set height(value) { writes.push(value) },
      get height() { return '2210px' },
    },
  }
  internals.autoGrowTextarea(spy)
  assert.deepEqual(writes, ['auto', '90px'], '先归零再写回')
  // 样式契约:输入框自己没有高度上限,也不参与字段区的 flex 收缩
  assert.equal(S.titleInput.maxHeight, undefined, '输入框没有任何 maxHeight')
  assert.equal(S.titleInput.height, undefined, '不写死 height(高度只由 JS 按内容写)')
  assert.equal(S.titleInput.flexShrink, 0, '不许被字段区的 flex 压回去')
  assert.equal(S.titleInput.overflow, 'hidden', '自己不出现内部滚动条')
  assert.equal(S.formBody.flex, '1 1 auto', '长出来的部分由字段区滚动')
  assert.equal(S.formBody.overflowY, 'auto')
})

test('输入框②:空输入停在基础高度;超长单行靠框内换行,不靠会被藏掉的横向滚动', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  const S = internals.styles
  // 空输入:scrollHeight 至少是自身两行高,高度停在基础值,不会塌成 0(仍能点进去打字)
  const empty = { style: {}, scrollHeight: 52 }
  internals.autoGrowTextarea(empty)
  assert.equal(empty.style.height, '54px')
  // 超长单行(5000 个字符不换行):框内强制换行(overflowWrap:anywhere),浏览器量到的 scrollHeight
  // 就是换行后的真实高度,autoGrow 直接照写;没有 white-space:pre,所以不会"一行到底、横向溢出被裁"。
  assert.equal(S.titleInput.overflowWrap, 'anywhere', '长单词 / 长路径在框内断开')
  assert.equal(S.titleInput.wordBreak, undefined, '不额外改断词规则(anywhere 已足够)')
  assert.equal(S.titleInput.whiteSpace, undefined, '不禁用换行')
  assert.equal(S.titleInput.overflowX, undefined, '不做横向滚动(overflow:hidden 会把它藏掉)')
  const wrappedSingle = { style: {}, scrollHeight: 22 * 8 + 8 }
  internals.autoGrowTextarea(wrappedSingle)
  assert.equal(wrappedSingle.style.height, String(22 * 8 + 8 + 2) + 'px', '单行换行后照实增高')
})

test('卡片几何:900 / 700 / 500 视口里卡片不越界,「创建」按钮始终在视口内', async () => {
  const { exports, react } = await loadBundle()
  const internals = exports.__internals
  const S = internals.styles
  // 说明:单测没有排版引擎,这里做两件事 —— ① 断言样式契约(下面 make 这些算术成立的那几条);
  // ② 按契约算一遍几何数字。真实浏览器像素由 test/form-geometry.manual.mjs 复核(见 README)。
  assert.equal(S.root.display, 'flex')
  assert.equal(S.root.flexDirection, 'column')
  assert.equal(S.root.overflow, 'hidden', '收起态整页不滚')
  assert.equal(S.content.flex, '1 1 auto', '剩余高度框吃掉页头 / 分页 / 筛选之后的空间')
  assert.equal(S.content.minHeight, 0)
  assert.equal(S.content.display, 'flex')
  assert.equal(S.content.flexDirection, 'column')
  assert.equal(S.form.flex, '0 0 auto', '表单不被压缩,也不会被拉伸')
  assert.equal(S.form.maxHeight, '100%', '卡片上限 = 剩余高度框(不是写死的视口比例)')
  assert.equal(S.form.minHeight, 0, '没有下限,超矮窗口也不会顶破视口')
  assert.equal(S.formBody.flex, '1 1 auto', '字段区吸收卡片剩余高度')
  assert.equal(S.formBody.minHeight, 0)
  assert.equal(S.formActions.flex, 'none', '操作行不参与收缩 ⇒ 永远在卡片底边')

  // 数字来自样式:root 上内边距 16px、底部给浮层输入框让位 = composer(兜底 152px) + 8px;
  // 页头 / 分页 / 筛选三段固定区真实 DOM 实测 118px,这里按 110px 算(模型数字,不影响结论)。
  const padTop = Number.parseFloat(S.root.padding)
  const composer = Number(/--dsh-composer-height,\s*(\d+)px/.exec(S.root.padding)[1])
  const padBottom = composer + 8
  const siblings = 110
  const ACTION_ROW = 40
  // 内容高度取自真实渲染:1 行卡片 259px;100 行时字段区内容 2372px(远大于任何视口)。
  const SHORT_CONTENT = 259
  const LONG_CONTENT = 2372 + ACTION_ROW

  // 卡片 = min(内容高度, 剩余高度);内容再长也只是把剩余高度占满,不会越界。
  const geometryAt = (viewportHeight, contentHeight) => {
    const contentBoxBottom = viewportHeight - padBottom
    const cardTop = padTop + siblings
    const available = contentBoxBottom - cardTop
    const cardHeight = Math.min(contentHeight, available)
    const cardBottom = cardTop + cardHeight
    // 「创建」按钮在操作行里,操作行贴卡片底边(styles.formActions 有 8px 下内边距)
    const submitBottom = cardBottom - 8
    return { contentBoxBottom, cardTop, available, cardHeight, cardBottom, submitBottom }
  }

  // 1 行:内容比剩余高度小 ⇒ 卡片就是内容高度,不拉伸、也不缩小
  const one = geometryAt(900, SHORT_CONTENT)
  assert.equal(one.cardHeight, SHORT_CONTENT, '短内容时卡片按内容高度')
  assert.equal(one.cardBottom, one.cardTop + SHORT_CONTENT)

  // 100 行:卡片吃满剩余高度,底边正好停在底部让位线,按钮在视口内还留 8px
  for (const viewport of [900, 700, 500]) {
    const box = geometryAt(viewport, LONG_CONTENT)
    assert.equal(box.cardHeight, box.available, viewport + 'px:长文时卡片吃满剩余高度')
    assert.ok(box.available > ACTION_ROW, viewport + 'px 视口里卡片至少要放得下操作行')
    assert.ok(box.cardBottom <= box.contentBoxBottom, viewport + 'px:卡片底边不越过底部让位线')
    assert.ok(box.cardBottom <= viewport, viewport + 'px:卡片不越出视口')
    assert.ok(box.submitBottom <= viewport - 8, viewport + 'px:「创建」按钮在视口内还留 8px 边距')
    assert.ok(box.submitBottom > box.cardTop, '按钮在卡片内部,不是被挤到卡片外')
  }

  // 回归证据:旧写法 maxHeight:calc(100vh - 120px) 在 900px 视口里给卡片 780px,
  // 而可用只有 900-176-110 = 614px ⇒ 底边 840 > 让位线 740,按钮落到浮层输入框(顶边 748)下面。
  const legacyHeight = Math.min(LONG_CONTENT, 900 - 120)
  const legacyBottom = padTop + siblings + legacyHeight
  assert.ok(legacyBottom > geometryAt(900, LONG_CONTENT).contentBoxBottom, '旧常量确实越界,所以不能再用它')

  // 结构:表单住在剩余高度框里;字段区才滚;操作行在字段区外面(不跟着滚走)
  await withStorage(async () => {
    const mounted = mount(react, internals.TaskboardPage, coordProps(sampleView(), 'session-geom'))
    findAll(mounted.tree(), (node) => node.type === 'button' && textOf(node) === '新建任务')[0].props.onClick()
    const tree = mounted.tree()
    const content = findAll(tree, (node) => node.props && node.props['data-taskboard-content'] !== undefined)[0]
    assert.ok(content, '有剩余高度框')
    const form = findAll(content, (node) => node.props && node.props['data-taskboard-form'] !== undefined)[0]
    assert.ok(form, '表单在剩余高度框里')
    const body = findAll(form, (node) => node.props && node.props['data-taskboard-form-body'] !== undefined)[0]
    const actions = findAll(form, (node) => node.props && node.props['data-taskboard-form-actions'] !== undefined)[0]
    assert.ok(body && actions, '字段区与操作行都在')
    assert.equal(form.children.includes(body), true, '字段区是表单的直接子项')
    assert.equal(form.children.includes(actions), true, '操作行是表单的直接子项(与字段区并列)')
    assert.equal(findAll(body, (node) => node.props && node.props['data-taskboard-form-actions'] !== undefined).length, 0, '操作行不在字段区里 ⇒ 不滚动')
    const title = findAll(form, (node) => node.props && node.props['data-taskboard-form-title'] !== undefined)[0]
    assert.equal(title.props.style.flexShrink, 0, '输入框不被 flex 压回去')
    assert.equal(title.props.style.maxHeight, undefined, '输入框没有 maxHeight')
    const submit = findAll(actions, (node) => node.type === 'button' && textOf(node) === '创建')[0]
    assert.ok(submit, '操作行里有「创建」')
  })
})

// ── 第十轮:字号对齐 DSH 设置 ─────────────────────────────────────────────

test('字号:全部走 DSH 的 --dsh-content-font-size 变量与 delta 行高,不再写死 px', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  const S = internals.styles
  assert.equal(internals.FONT_SIZE, 'var(--dsh-content-font-size, 14px)')
  assert.equal(internals.FONT_SIZE_SECONDARY, 'var(--dsh-content-font-size-secondary, 13px)')
  assert.equal(internals.FONT_SIZE_SMALL, 'calc(var(--dsh-content-font-size-secondary, 13px) - 2px)')
  assert.match(internals.FONT_DELTA, /--dsh-content-font-delta/)
  assert.equal(S.root.fontSize, internals.FONT_SIZE)
  assert.equal(S.counts.fontSize, internals.FONT_SIZE_SECONDARY)
  assert.equal(S.pill.fontSize, internals.FONT_SIZE_SMALL)
  assert.equal(S.option.fontSize, internals.FONT_SIZE_SECONDARY)
  assert.equal(S.input.fontSize, internals.FONT_SIZE)
  assert.match(S.root.lineHeight, /--dsh-content-font-delta/)
  assert.match(S.pill.lineHeight, /--dsh-content-font-delta/)
  assert.equal(S.artifactPath.fontFamily.includes('--dsh-font-family-code'), true, '等宽字体也跟 DSH 代码字体设置')
  // 样式表里任何字号都必须是变量 / calc,不能是裸 px
  const bad = []
  for (const key of Object.keys(S)) {
    const style = S[key]
    if (style === null || typeof style !== 'object' || typeof style.fontSize !== 'string') continue
    if (/^\s*\d+(\.\d+)?px\s*$/.test(style.fontSize)) bad.push(key + '=' + style.fontSize)
  }
  assert.deepEqual(bad, [], '不允许写死字号:' + bad.join(', '))
  // 渲染出的根 / 徽标也带同一套变量
  const tree = internals.TaskboardPage(coordProps(sampleView()))
  const root = findAll(tree, (node) => node.props && node.props['data-taskboard-page'] !== undefined)[0]
  assert.equal(root.props.style.fontSize, internals.FONT_SIZE)
  const pill = findAll(tree, (node) => node.props && node.props.style === S.pill)[0]
  assert.equal(pill.props.style.fontSize, internals.FONT_SIZE_SMALL)
})



test('模型作废:决策项标「模型作废」并与用户作答区分(数据属性 + 文案 + 计数)', async () => {
  const { exports, react } = await loadBundle()
  const internals = exports.__internals
  const view = {
    tasks: [{
      id: 't-model', title: '模型作废了问题', status: 'done', updatedAt: 10,
      subtasks: [{ id: 's-1', status: 'done', line: '做完的那步' }],
      decisions: [
        { id: 'd-m', subtaskId: 's-1', text: '第三页还放吗?', status: 'settled', conclusion: '已作废：第三页已取消', settledBy: 'model', options: [] },
        { id: 'd-u', subtaskId: 's-1', text: '要通知吗?', status: 'settled', conclusion: '要', settledBy: 'user', options: [] },
        { id: 'd-old', subtaskId: 's-1', text: '旧问题?', status: 'settled', conclusion: '旧结论', options: [] },
      ],
    }],
  }
  const mounted = mount(react, internals.TaskboardPage, coordProps(view, 'session-42'))
  expandTaskCard(mounted, 't-model')
  const tree = mounted.tree()
  const items = findAll(tree, (node) => node.props && node.props['data-decision-id'] !== undefined)
  assert.equal(items.length, 3)
  const modelItem = items.find((node) => node.props['data-decision-id'] === 'd-m')
  const userItem = items.find((node) => node.props['data-decision-id'] === 'd-u')
  const legacyItem = items.find((node) => node.props['data-decision-id'] === 'd-old')
  assert.equal(modelItem.props['data-decision-settled-by'], 'model')
  assert.equal(userItem.props['data-decision-settled-by'], 'user')
  assert.equal(legacyItem.props['data-decision-settled-by'], '')
  assert.match(textOf(modelItem), /模型作废/)
  assert.doesNotMatch(textOf(userItem), /模型作废/)
  assert.doesNotMatch(textOf(legacyItem), /模型作废/)
  assert.equal(textOf(modelItem).includes('已作废：第三页已取消'), true, '结论保留来源前缀')
  const modelMark = findAll(modelItem, (node) => node.props && node.props['data-decision-mark'] === 'model')[0]
  assert.equal(modelMark.props.style.color, internals.styles.conclusionModel.color)
  // 卡片头部与页头计数都单列"作废"
  const head = findAll(tree, (node) => node.props && node.props['data-task-id'] === 't-model')[0]
  assert.match(textOf(head), /已定 3 · 作废 1/)
  assert.match(textOf(tree), /已定 3\(作废 1\)/)
  assert.equal(internals.obsoleteCountOf(view.tasks[0]), 1)
})

test('决策项背景说明 detail(第十三轮):问句下一整行、不挤选项、长文折叠可展开、已答也显示', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  const longDetail = '为什么要他拍板:' + '两条路的维护成本不同,一条要多养一条链路;'.repeat(4)
    + '另外还得考虑半年后谁接手,所以必须由你定。'
  const view = {
    tasks: [{
      id: 't-detail', title: '带背景的决策', status: 'doing', updatedAt: 10,
      subtasks: [{ id: 's-1', status: 'doing', line: '等你定' }],
      decisions: [
        { id: 'd-open', subtaskId: 's-1', text: '走哪条路?', status: 'open', conclusion: '', options: [{ label: 'A', value: 'a' }, { label: 'B', value: 'b' }], detail: longDetail },
        { id: 'd-plain', subtaskId: 's-1', text: '没有背景的问题?', status: 'open', conclusion: '', options: [] },
        { id: 'd-settled', subtaskId: 's-1', text: '已答的那个?', status: 'settled', conclusion: 'A · 走这条', settledBy: 'user', options: [], detail: '因为两条路的维护成本不同。' },
      ],
    }],
  }
  const tree = internals.TaskboardPage(coordProps(view, 'session-42'))
  const items = findAll(tree, (node) => node.props && node.props['data-decision-id'] !== undefined)
  assert.equal(items.length, 3)
  const openItem = items.find((node) => node.props['data-decision-id'] === 'd-open')
  const plainItem = items.find((node) => node.props['data-decision-id'] === 'd-plain')
  const settledItem = items.find((node) => node.props['data-decision-id'] === 'd-settled')
  // ① 有 detail 才渲染背景块;没有的(旧记录)卡片与以前一模一样
  const openDetail = findAll(openItem, (node) => node.props && node.props['data-decision-detail'] === 'd-open')[0]
  assert.ok(openDetail !== undefined, '有背景的决策项要渲染背景块')
  assert.equal(findAll(plainItem, (node) => node.props && node.props['data-decision-detail'] !== undefined).length, 0)
  assert.match(textOf(openDetail), /为什么要他拍板/)
  // ② 版面:背景块整块独占一行(order + flex-basis 100%),不参与选项/作答行收缩
  assert.equal(openDetail.props.style.flex, '1 1 100%')
  assert.equal(openDetail.props.style.order, 1)
  // ③ 选项按钮、输入框、「定了」都还在(没被背景挤掉)
  assert.equal(findAll(openItem, (node) => node.type === 'button' && node.props['data-decision-option'] !== undefined).length, 2)
  assert.equal(findAll(openItem, (node) => node.type === 'input').length, 1)
  assert.equal(findAll(openItem, (node) => node.type === 'button' && node.props.style === internals.styles.primary).length, 1)
  // ④ 长文默认折叠(未答 3 行)+ 「展开背景」按钮;折叠态把全文挂 title
  const clamped = findAll(openItem, (node) => node.props && node.props.title === longDetail)[0]
  assert.ok(clamped !== undefined)
  assert.equal(clamped.props.style.WebkitLineClamp, 3)
  const toggle = findAll(openItem, (node) => node.props && node.props['data-decision-detail-toggle'] !== undefined)[0]
  assert.ok(toggle !== undefined)
  assert.equal(toggle.props['data-decision-detail-toggle'], 'expand')
  assert.match(textOf(toggle), /展开背景/)
  // ⑤ 已答项也显示背景(回看当初为什么问),但收起得更短(2 行);短背景不给展开按钮
  const settledDetail = findAll(settledItem, (node) => node.props && node.props['data-decision-detail'] === 'd-settled')[0]
  assert.ok(settledDetail !== undefined)
  assert.match(textOf(settledDetail), /维护成本/)
  const settledClamp = findAll(settledItem, (node) => node.props && node.props.style === internals.styles.decisionDetailClampSettled)[0]
  assert.equal(settledClamp.props.style.WebkitLineClamp, 2)
  assert.equal(findAll(settledItem, (node) => node.props && node.props['data-decision-detail-toggle'] !== undefined).length, 0)
  // ⑥ 状态属性给排障用
  assert.equal(openDetail.props['data-decision-detail-open'], 'false')
  assert.equal(internals.styles.decisionDetail.lineHeight.includes('--dsh-content-font-delta'), true, '行高跟 DSH 字号')
})

// ── 第十一轮:标题完整显示 + 挂起归入右栏(已完成 · 已归档) ────────────────────

/** 第十一轮用的视图:一条进行中 + 一条挂起(带不可行理由)+ 一条挂起(挂着待答项)。 */
function archiveView() {
  return {
    tasks: [
      {
        id: 't-doing',
        title: '还在做的',
        status: 'doing',
        updatedAt: 300,
        subtasks: [{ id: 's-doing', status: 'doing', line: '继续写' }],
        decisions: [],
      },
      {
        id: 't-susp',
        title: '做不下去的:依赖的上游功能一直没发布,所以先归档',
        status: 'suspended',
        updatedAt: 200,
        subtasks: [{ id: 's-susp', status: 'suspended', line: '卡住的那步' }],
        decisions: [],
        suspend: { kind: 'infeasible', reason: '依赖的上游功能一直没发布,先归档等它', decisionId: '', at: 1 },
      },
      {
        id: 't-susp-open',
        title: '挂起但还等你拍板的',
        status: 'suspended',
        updatedAt: 100,
        subtasks: [{ id: 's-open', status: 'doing', line: '等你定方案' }],
        decisions: [{ id: 'd-open', subtaskId: 's-open', text: '走哪条路?', status: 'open', conclusion: '', options: [{ label: 'A', value: 'a' }] }],
        suspend: { kind: 'decision', reason: '', decisionId: 'd-open', at: 2 },
      },
    ],
  }
}

test('第十一轮·标题①:卡片头两行 —— 首行只有「状态徽标 + 标题」,标题不限行数、不加省略号、允许换行', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  const S = internals.styles
  const longTitle = '把任务看板的标题完整显示出来:'.repeat(6) + 'a'.repeat(120)
  const view = {
    tasks: [{
      id: 't-long', title: longTitle, status: 'doing', updatedAt: 1,
      subtasks: [{ id: 's-1', status: 'doing', line: '第一步' }], decisions: [],
    }],
  }
  await withStorage(async () => {
    const tree = internals.TaskboardPage(coordProps(view, 's-title'))
    const card = findAll(tree, (node) => node.props && node.props['data-task-id'] === 't-long')[0]
    // 卡片头是"两行"结构:row 自己纵向排两行
    assert.equal(S.row.flexDirection, 'column')
    assert.equal(S.row.flexWrap, undefined)
    // 首行:状态徽标 + 标题(标题吃掉剩余宽度)
    const head = findAll(card, (node) => node.props && node.props.style === S.cardHead)[0]
    assert.ok(head, '首行容器存在')
    assert.equal(textOf(head.children[0]), '进行中')
    assert.equal(textOf(head.children[1]), longTitle, '标题原文整段渲染,不截断')
    assert.equal(head.children[1].props.style.flex, '1 1 auto')
    // 标题样式:允许换行、不省略、不限行
    assert.equal(S.title.whiteSpace, 'normal')
    assert.equal(S.title.overflow, undefined)
    assert.equal(S.title.textOverflow, undefined)
    assert.equal(S.title.WebkitLineClamp, undefined)
    assert.equal(S.title.display, undefined)
    assert.equal(S.title.overflowWrap, 'anywhere', '长单词 / 长路径也能断行,不把卡片撑宽')
    // 次行:副标题 / 收起 都在这里,不再和标题抢一条基线
    const meta = findAll(card, (node) => node.props && node.props.style === S.cardMeta)[0]
    assert.ok(meta, '状态行容器存在')
    assert.equal(textOf(meta).includes('进行中 · 第一步'), true)
    assert.equal(textOf(meta).includes('收起'), true)
    assert.deepEqual(findAll(meta, (node) => typeof node === 'string' && node === longTitle), [], '标题不许落在状态行里')
  })
})

test('第十一轮·标题②:页头统计进行中 / 挂起 / 已完成,计数不变', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  await withStorage(async () => {
    const tree = internals.TaskboardPage(coordProps(archiveView(), 's-counts'))
    const counts = findAll(tree, (node) => node.props && node.props.style === internals.styles.counts)[0]
    const text = textOf(counts)
    assert.match(text, /共 3 个/)
    assert.match(text, /进行中 1/)
    assert.match(text, /挂起 2/)
    assert.match(text, /已完成 0/)
    assert.equal(text.includes('挂起 2(已归档)'), false, '挂起不再算「已归档」')
    // 顺序:进行中 → 挂起 → 已完成,与主面板/历史分页一致
    assert.ok(text.indexOf('进行中 1') < text.indexOf('挂起 2'))
    assert.ok(text.indexOf('挂起 2') < text.indexOf('已完成 0'))
  })
})

test('第十一轮·挂起①:挂起任务留在主面板,默认展开;收起后写 localStorage,不再按完成折叠', async () => {
  const { exports, react } = await loadBundle()
  const internals = exports.__internals
  await withStorage(async (storage) => {
    const mounted = mount(react, internals.TaskboardPage, coordProps(archiveView(), 's-arch'))
    const tree = mounted.tree()
    const columns = findAll(tree, (node) => node.props && node.props['data-task-column'] !== undefined)
    const leftIds = findAll(columns[0], (node) => node.props && node.props['data-task-id'] !== undefined).map((node) => node.props['data-task-id'])
    const rightIds = findAll(columns[1], (node) => node.props && node.props['data-task-id'] !== undefined).map((node) => node.props['data-task-id'])
    assert.deepEqual(leftIds, ['t-doing', 't-susp', 't-susp-open'], '主面板 = 进行中 + 两条挂起(按 updatedAt 倒序)')
    assert.deepEqual(rightIds, [], '历史页签只放完成/归档,不放挂起')
    // 挂起不是「已完成」:默认展开,挂起原因直接可见
    let card = findAll(columns[0], (node) => node.props && node.props['data-task-id'] === 't-susp')[0]
    assert.equal(card.props['data-task-expanded'], '1', '挂起卡片不应按完成折叠')
    const badge = findAll(card, (node) => node.props && node.props['data-task-suspend-badge'] !== undefined)[0]
    assert.ok(badge, '行上仍能看见挂起理由徽标')
    const reasons = findAll(card, (node) => node.props && node.props['data-task-suspend-reason'] !== undefined)
    assert.equal(reasons.length > 0, true, '默认展开时详情里有完整挂起原因')
    assert.match(textOf(reasons[0]), /依赖的上游功能一直没发布/)
    // 手动收起:挂起在主面板,走进行中任务的 localStorage 记忆
    const row = findAll(card, (node) => node.type === 'div' && node.props.role === 'button')[0]
    row.props.onClick()
    assert.equal(storage.getItem(internals.COLLAPSED_KEY_PREFIX + 's-arch'), JSON.stringify(['t-susp']), '挂起卡片收起写 localStorage')
    const again = internals.TaskboardPage(coordProps(archiveView(), 's-arch'))
    const againCard = findAll(again, (node) => node.props && node.props['data-task-id'] === 't-susp')[0]
    assert.equal(againCard.props['data-task-expanded'], '0', '刷新后沿用用户收起记忆')
    assert.equal(textOf(againCard).includes('展开'), true)
    assert.ok(findAll(againCard, (node) => node.props && node.props['data-task-suspend-badge'] !== undefined).length > 0)
  })
})

test('第十一轮·挂起②:筛选口径不变 —— 挂起但挂着待答项的卡片仍在「等你」里(且留在主面板)', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  const tasks = archiveView().tasks
  const counts = internals.filterCounts(tasks)
  assert.equal(counts.all, 3)
  assert.equal(counts.user, 1, '只有"挂起 + doing 子任务 + 未答项"那条算等我')
  assert.deepEqual(internals.filterTasks(tasks, 'user').map((task) => task.id), ['t-susp-open'])
  await withStorage(async (storage) => {
    storage.setItem(internals.FILTER_KEY_PREFIX + 's-f', 'user')
    const tree = internals.TaskboardPage(coordProps(archiveView(), 's-f'))
    // 筛选后只剩那一条,而且它在主面板
    assert.equal(findAll(tree, (node) => node.props && node.props['data-task-id'] !== undefined).length, 1)
    const columns = findAll(tree, (node) => node.props && node.props['data-task-column'] !== undefined)
    const inMain = findAll(columns[0], (node) => node.props && node.props['data-task-id'] !== undefined)
    assert.deepEqual(inMain.map((node) => node.props['data-task-id']), ['t-susp-open'], '挂起留在主面板')
    assert.equal(findAll(columns[1], (node) => node.props && node.props['data-task-id'] !== undefined).length, 0, '历史为空')
    // 「等你」徽标照常渲染
    assert.ok(findAll(inMain[0], (node) => node.props && node.props['data-task-waiter'] === 'user').length > 0)
  })
})


/*
 * 第十八轮(2026-11-26):创建任务 = 输入全文 → 宿主 → 独立模型调用生成短标题。
 * 前端这三条钉住:
 *   ① 输入框没有 maxLength(不限长度),内容作为 detail 提交、不再当 title;
 *   ② 卡片按 titleSource 显示「生成标题中…」/「自动截取」角标;
 *   ③ 展开卡片能看到用户写的原文(task.detail)。
 */

test('第十八轮①:超长文本原样进 detail 提交,不发 title;回执按宿主返回的标题显示', async () => {
  const { exports, react } = await loadBundle()
  const internals = exports.__internals
  const longText = '这是一段很长的任务描述。'.repeat(200) // 2600 字,远超旧标题上限
  await withStorage(async () => {
    const mounted = mount(react, internals.TaskboardPage, coordProps(sampleView(), 'session-42'))
    findAll(mounted.tree(), (node) => node.type === 'button' && textOf(node) === '新建任务')[0].props.onClick()
    const title = findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-form-title'] !== undefined)[0]
    // 不限长度:输入框上任何位置都没有 maxLength
    assert.equal(title.props.maxLength, undefined, '不设 maxLength')
    title.props.onChange({ target: { value: longText } })
    const seen = await withFetchRoutes(async () => {
      findAll(mounted.tree(), (node) => node.type === 'button' && textOf(node) === '创建')[0].props.onClick()
      await flush()
      await flush()
    }, [
      {
        match: '/api/taskboard/write',
        body: {
          ok: true,
          action: 'created',
          titlePending: true,
          task: { id: 't-new', title: '超长描述的任务', titleSource: 'pending' },
          view: { tasks: [] },
        },
      },
    ])
    assert.equal(seen.length, 1)
    const body = JSON.parse(seen[0].init.body)
    assert.equal(body.op, 'create-task')
    assert.equal(body.detail, longText, '全文一字不差地转发(不截断)')
    assert.equal(body.title, '', '不再把输入当标题发')
    // 回执用宿主的标题 + 说明"生成中"(不是把用户的 2600 字回显一遍)
    assert.match(textOf(mounted.tree()), /标题生成中/)
    assert.equal(textOf(mounted.tree()).includes('这是一段很长的任务描述。这是一段很长的任务描述。'), false, '回执不把全文回显')
  })
})

test('第十八轮②:卡片按 titleSource 显示角标 —— pending「生成标题中…」/ fallback「自动截取」/ generated 无角标', async () => {
  const { exports } = await loadBundle()
  const { TaskboardPage } = exports.__internals
  const view = {
    tasks: [
      { id: 't-p', title: '临时标题', status: 'doing', updatedAt: 30, subtasks: [], decisions: [], titleSource: 'pending', detail: '原文 A' },
      { id: 't-f', title: '截取的标题', status: 'doing', updatedAt: 20, subtasks: [], decisions: [], titleSource: 'fallback', detail: '原文 B' },
      { id: 't-g', title: '模型给的标题', status: 'doing', updatedAt: 10, subtasks: [], decisions: [], titleSource: 'generated', detail: '原文 C' },
    ],
  }
  const tree = TaskboardPage(coordProps(view, 's9'))
  const pendings = findAll(tree, (node) => node.props && node.props['data-task-title-pending'] !== undefined)
  const fallbacks = findAll(tree, (node) => node.props && node.props['data-task-title-fallback'] !== undefined)
  assert.equal(pendings.length, 1)
  assert.equal(textOf(pendings[0]), '生成标题中…')
  assert.equal(pendings[0].props['data-task-title-source'], 'pending')
  assert.equal(fallbacks.length, 1)
  assert.equal(textOf(fallbacks[0]), '自动截取')
  assert.equal(fallbacks[0].props['data-task-title-source'], 'fallback')
  // generated 不显示任何角标(标题就是最终结果,不需要解释)
  assert.equal(findAll(tree, (node) => node.props && node.props['data-task-title-source'] === 'generated').length, 0)
})

test('第十八轮③:展开任务能看到用户写的原文(task.detail);模型建的任务没有正文时不显示该块', async () => {
  const { exports } = await loadBundle()
  const { TaskboardPage } = exports.__internals
  const detail = '第一行:把创建流程改掉。\n第二行:标题交给模型。\n第三行:失败要截取兜底。'
  const view = {
    tasks: [
      { id: 't-d', title: '短标题', status: 'doing', updatedAt: 30, subtasks: [], decisions: [], titleSource: 'generated', detail },
      { id: 't-n', title: '没有正文的任务', status: 'doing', updatedAt: 20, subtasks: [], decisions: [], titleSource: 'provided' },
    ],
  }
  const tree = TaskboardPage(coordProps(view, 's9'))
  const blocks = findAll(tree, (node) => node.props && node.props['data-task-detail-text'] !== undefined)
  assert.equal(blocks.length, 1, '只有带 detail 的任务有原文块')
  assert.equal(blocks[0].props['data-task-detail-text'], 't-d')
  assert.equal(textOf(blocks[0]), detail, '原文逐字显示(含换行)')
  assert.equal(blocks[0].props.style.whiteSpace, 'pre-wrap', '换行保留')
  // 没有正文的任务不应出现空块
  assert.equal(findAll(tree, (node) => node.props && node.props['data-task-detail-text'] === 't-n').length, 0)
})

// ──「添加到任务描述」跨插件契约(与 dsh-todo-panel 对齐) ────────────────────────────
/**
 * 假 body(只实现属性三个方法)+ 会真调监听器的假 window 事件总线。
 * @returns {{bus: object, body: object, restore: Function}} 装上之后的句柄。
 */
function withBridgeDom() {
  const attrs = new Map()
  const listeners = new Map()
  class FakeCustomEvent {
    constructor(type, init) {
      this.type = type
      this.detail = init !== undefined && init !== null ? init.detail : undefined
    }
  }
  const body = {
    getAttribute(key) { return attrs.has(key) ? attrs.get(key) : null },
    setAttribute(key, value) { attrs.set(key, String(value)) },
    removeAttribute(key) { attrs.delete(key) },
  }
  const previousDocument = globalThis.document
  const previousWindow = globalThis.window
  const win = {
    __ModuleLoader__: previousWindow.__ModuleLoader__,
    CustomEvent: FakeCustomEvent,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      if (listeners.has(type)) listeners.get(type).delete(fn)
    },
    dispatchEvent(event) {
      for (const fn of [...(listeners.get(event.type) ?? [])]) fn(event)
      return true
    },
  }
  // 页面还会用 document.querySelector 量左侧索引条;这里一律"没找到",走它自己的兜底分支。
  globalThis.document = { body, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} }
  globalThis.window = win
  win.__ls = listeners
  return {
    attrs,
    body,
    win,
    fire(type, detail) {
      const seen = []
      win.addEventListener(type, (event) => seen.push(event.detail))
      return seen
    },
    restore() {
      globalThis.document = previousDocument
      globalThis.window = previousWindow
    },
  }
}

test('任务描述桥①:appendDescribe 空草稿直接等于送入文本,非空用空行分隔(追加不替换)', async () => {
  const { exports } = await loadBundle()
  const { appendDescribe, TASK_DESCRIBE_SEPARATOR } = exports.__internals
  assert.equal(TASK_DESCRIBE_SEPARATOR, '\n\n')
  assert.equal(appendDescribe('', 'TODO #3：第一条'), 'TODO #3：第一条')
  assert.equal(appendDescribe('已有内容', 'TODO #4：第二条'), '已有内容\n\nTODO #4：第二条')
  // 末尾空白先削掉,不会堆出三四个空行
  assert.equal(appendDescribe('已有内容\n\n', 'TODO #5：第三条'), '已有内容\n\nTODO #5：第三条')
  // 全空白草稿按空处理
  assert.equal(appendDescribe('   ', 'TODO #6：x'), 'TODO #6：x')
})

test('任务描述桥②:shouldPublishFormOpen 只在「协调者会话 + 表单开着」时为 true', async () => {
  const { exports } = await loadBundle()
  const { shouldPublishFormOpen } = exports.__internals
  assert.equal(shouldPublishFormOpen(true, true), true)
  assert.equal(shouldPublishFormOpen(true, false), false, '卡片收起 → 不发布(TODO 按钮恢复)')
  assert.equal(shouldPublishFormOpen(false, true), false, '非协调者会话没有这个表单')
})

test('任务描述桥③:publishFormOpen 写/删 body 属性并广播状态事件', async () => {
  const { exports } = await loadBundle()
  const { publishFormOpen, TASK_STATE_ATTR, TASK_STATE_EVENT } = exports.__internals
  const dom = withBridgeDom()
  try {
    const events = []
    dom.win.addEventListener(TASK_STATE_EVENT, (event) => events.push(event.detail.open))
    publishFormOpen(true)
    assert.equal(dom.body.getAttribute(TASK_STATE_ATTR), '1')
    publishFormOpen(false)
    assert.equal(dom.body.getAttribute(TASK_STATE_ATTR), null, '关闭即删属性,不留残留')
    assert.deepEqual(events, [true, false], '状态变化各广播一次')
  } finally {
    dom.restore()
  }
})

/**
 * 带 useEffect 的假 react:整个 bundle 的其它测试只用 useState(它们不装 effect),
 * 这里单独造一份,避免给全局 fakeReact 装上 effect 后影响那 79 条老用例。
 * @returns {object} 假 react 模块(useState + useEffect + createElement)。
 */
function hookReact() {
  const hook = { states: [], effects: [], refs: [], setters: [], cursor: 0, effectCount: 0, render: null, running: false, dirty: false, acting: false }
  const react = {
    hook,
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children: children.flat(Infinity).filter((c) => c !== null && c !== undefined) }
    },
    useState(initial) {
      const index = hook.cursor
      hook.cursor += 1
      if (hook.states.length <= index) hook.states[index] = typeof initial === 'function' ? initial() : initial
      return [hook.states[index], (value) => {
        // 与真 React 一样先把变更排进队列;渲不渲染由调用方决定
        // (交互回调外面包一层 act(),渲染/effect 里面则是排队等这一轮结束)。
        hook.states[index] = typeof value === 'function' ? value(hook.states[index]) : value
        if (hook.running === true) hook.setters.push(() => hook.render())
        else if (hook.acting === true) hook.render()
      }]
    },
    useRef(initial) {
      // 模拟 React 的 useRef:同一位置跨渲染是同一个对象(插件靠它让监听器只注册一次)。
      const index = hook.cursor
      hook.cursor += 1
      if (hook.refs.length <= index) hook.refs[index] = { current: initial }
      return hook.refs[index]
    },
    useEffect(fn, deps) {
      // 记录调用序号:effect 的"位置"必须按**调用顺序**算,不能按 cursor
      // (cursor 里还混着 useState/useRef,两边一错位就会把不相干的 effect 当成同一个)。
      const index = hook.effectCount
      hook.effectCount += 1
      const previous = hook.effects[index]
      const same = previous !== undefined && Array.isArray(deps) && Array.isArray(previous.deps)
        && deps.length === previous.deps.length
        && deps.every((dep, i) => Object.is(dep, previous.deps[i]))
      if (same) {
        // 依赖没变:连**函数都不再跑**,原样带过去(真 React 也是这个语义)。
        hook.pending.push({ deps: previous.deps, fn: previous.fn, cleanup: previous.cleanup, reuse: true })
        return
      }
      if (previous !== undefined && typeof previous.cleanup === 'function') previous.cleanup()
      hook.pending.push({ deps, fn, cleanup: undefined, reuse: false })
    },
  }
  return react
}

/**
 * 用带 effect 的 react 渲染页面:每次渲染跑一遍"依赖变了"的 effect(同步)。
 * @param {object} spec bundle spec。
 * @param {object} react hookReact() 的产物。
 * @param {Function} Page 组件。
 * @param {object} props 组件 props。
 * @returns {{tree: Function}} 当前树读取器。
 */
function mountWithHooks(spec, react, Page, props) {
  const hook = react.hook
  let current
  // effect 里调 setState 会同步重渲染,像真 React 一样等这一轮 effect 跑完再重来,
  // 否则同一个 effect 会被"里外两轮"各跑一次(监听器就会重复注册)。
  hook.running = false
  hook.dirty = false
  function render() {
    if (hook.running === true) {
      hook.dirty = true
      return
    }
    hook.cursor = 0
    hook.effectCount = 0
    hook.pending = []
    current = Page(props)
    hook.effects = hook.pending
    hook.running = true
    try {
      for (const effect of hook.effects) {
        if (effect.reuse === true) continue
        effect.cleanup = effect.fn() ?? undefined
      }
    } finally {
      hook.running = false
    }
    const queued = hook.setters.splice(0, hook.setters.length)
    for (const flush of queued) flush()
    if (hook.dirty === true) {
      hook.dirty = false
      render()
    }
  }
  hook.render = render
  render()
  return {
    tree: () => current,
    /** 模拟一次用户交互:批次内多次 setState 只重渲染一次(真 React 的事件批处理)。 */
    act(run) {
      hook.acting = true
      try {
        run()
      } finally {
        hook.acting = false
      }
      const queued = hook.setters.splice(0, hook.setters.length)
      for (const flush of queued) flush()
    },
  }
}

test('任务描述桥④:收到 dsh:taskboard-describe 时把文本追加进描述草稿并回执 ok', async () => {
  const { spec } = await loadBundle()
  const react = hookReact()
  const exports = spec.factory((name) => { assert.equal(name, 'react'); return react })
  const { TaskboardPage, TASK_DESCRIBE_EVENT, TASK_RESULT_EVENT, TASK_STATE_ATTR } = exports.__internals
  const dom = withBridgeDom()
  const results = []
  dom.win.addEventListener(TASK_RESULT_EVENT, (event) => results.push(event.detail))
  try {
    const mounted = mountWithHooks(spec, react, TaskboardPage, coordProps(sampleView(), 's1'))
    const openButton = findAll(mounted.tree(), (node) => node.type === 'button' && textOf(node) === '新建任务')[0]
    assert.ok(openButton, '页头有「新建任务」按钮')
    mounted.act(() => openButton.props.onClick())
    assert.equal(dom.body.getAttribute(TASK_STATE_ATTR), '1', '表单开着 → 属性已发布')

    mounted.act(() => {
      dom.win.dispatchEvent(new dom.win.CustomEvent(TASK_DESCRIBE_EVENT, { detail: { text: 'TODO #3：第一条' } }))
    })
    assert.deepEqual(results, [{ ok: true, reason: 'appended' }], '回执告诉 TODO 侧写进去了')
    const area = findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-form-title'] !== undefined)[0]
    assert.equal(area.props.value, 'TODO #3：第一条', '受控 textarea 的值来自 state')

    mounted.act(() => {
      dom.win.dispatchEvent(new dom.win.CustomEvent(TASK_DESCRIBE_EVENT, { detail: { text: 'TODO #4：第二条' } }))
    })
    const area2 = findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-form-title'] !== undefined)[0]
    assert.equal(area2.props.value, 'TODO #3：第一条\n\nTODO #4：第二条', '重复送入是追加 + 空行分隔')
    assert.equal(results.length, 2)
  } finally {
    dom.restore()
  }
})

test('任务描述桥⑤:表单没开时收到描述事件 → 不写、回执 ok=false', async () => {
  const { spec } = await loadBundle()
  const react = hookReact()
  const exports = spec.factory((name) => { assert.equal(name, 'react'); return react })
  const { TaskboardPage, TASK_DESCRIBE_EVENT, TASK_RESULT_EVENT } = exports.__internals
  const dom = withBridgeDom()
  const results = []
  dom.win.addEventListener(TASK_RESULT_EVENT, (event) => results.push(event.detail))
  try {
    mountWithHooks(spec, react, TaskboardPage, coordProps(sampleView(), 's1'))
    dom.win.dispatchEvent(new dom.win.CustomEvent(TASK_DESCRIBE_EVENT, { detail: { text: 'TODO #5：没人开表单' } }))
    assert.deepEqual(results, [{ ok: false, reason: 'form-closed' }])
  } finally {
    dom.restore()
  }
})

test('任务描述桥⑥:收起表单后属性被删(按钮必须恢复成「添加到对话」)', async () => {
  const { spec } = await loadBundle()
  const react = hookReact()
  const exports = spec.factory((name) => { assert.equal(name, 'react'); return react })
  const { TaskboardPage, TASK_STATE_ATTR } = exports.__internals
  const dom = withBridgeDom()
  try {
    const mounted = mountWithHooks(spec, react, TaskboardPage, coordProps(sampleView(), 's1'))
    mounted.act(() => findAll(mounted.tree(), (node) => node.type === 'button' && textOf(node) === '新建任务')[0].props.onClick())
    assert.equal(dom.body.getAttribute(TASK_STATE_ATTR), '1')
    mounted.act(() => findAll(mounted.tree(), (node) => node.type === 'button' && textOf(node) === '收起表单')[0].props.onClick())
    assert.equal(dom.body.getAttribute(TASK_STATE_ATTR), null, '收起即删属性')
  } finally {
    dom.restore()
  }
})

// ── 第二十一轮:子任务显示顺序(待回答 → 进行中 → 挂起 → 完成;组内新的在上) ──────────

/**
 * 造一条只用于排序的视图(子任务与决策项按参数给,下标即创建序)。
 * @param {Array<object>} subtasks 子任务视图数组。
 * @param {Array<object>} decisions 决策项视图数组。
 * @param {string} [status] 任务状态。
 * @returns {object} 任务视图。
 */
function sorterTask(subtasks, decisions, status) {
  return { id: 't-sort', title: '排序题', status: status || 'doing', updatedAt: 5, subtasks: subtasks, decisions: decisions }
}

test('排序①:四种分组齐全时整体顺序 = 待回答 → 进行中 → 挂起 → 完成', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  const task = sorterTask(
    [
      { id: 's-done', status: 'done', line: '已收尾' },
      { id: 's-susp', status: 'suspended', line: '等接口' },
      { id: 's-doing', status: 'doing', line: '写代码' },
      { id: 's-wait', status: 'doing', line: '等拍板' },
    ],
    [{ id: 'd-1', subtaskId: 's-wait', text: '走哪条路?', status: 'open', conclusion: '', options: [] }],
  )
  assert.deepEqual(internals.SUBTASK_GROUP_ORDER, ['waiting', 'doing', 'suspended', 'done'])
  assert.deepEqual(internals.orderSubtasks(task).map((item) => item.id), ['s-wait', 's-doing', 's-susp', 's-done'])
  assert.deepEqual(
    internals.orderSubtasks(task).map((item) => internals.subtaskGroupOf(task, item)),
    ['waiting', 'doing', 'suspended', 'done'],
  )
})

test('排序②:组内新的在上 —— 按数组下标倒序,与 id 里的数字无关', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  // id 里的数字故意与创建序相反
  const task = sorterTask(
    [
      { id: 's-9-1111', status: 'doing', line: '最早建的' },
      { id: 's-1-2222', status: 'doing', line: '中间建的' },
      { id: 's-5-3333', status: 'doing', line: '最后建的' },
    ],
    [],
  )
  assert.deepEqual(internals.orderSubtasks(task).map((item) => item.line), ['最后建的', '中间建的', '最早建的'])
  const mixed = sorterTask(
    [
      { id: 's-a', status: 'done', line: '完成的早' },
      { id: 's-b', status: 'doing', line: '进行中的早' },
      { id: 's-c', status: 'done', line: '完成的晚' },
      { id: 's-d', status: 'doing', line: '进行中的晚' },
    ],
    [],
  )
  assert.deepEqual(internals.orderSubtasks(mixed).map((item) => item.line), ['进行中的晚', '进行中的早', '完成的晚', '完成的早'])
})

test('排序③:doing + 挂着未答项 → 归「待回答」,排在别的进行中之前', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  const task = sorterTask(
    [
      { id: 's-ask', status: 'doing', line: '等拍板' },
      { id: 's-work', status: 'doing', line: '写代码' },
    ],
    [{ id: 'd-1', subtaskId: 's-ask', text: '走哪条路?', status: 'open', conclusion: '', options: [] }],
  )
  assert.equal(internals.subtaskGroupOf(task, task.subtasks[0]), 'waiting')
  assert.equal(internals.subtaskGroupOf(task, task.subtasks[1]), 'doing')
  assert.deepEqual(internals.orderSubtasks(task).map((item) => item.id), ['s-ask', 's-work'])
})

test('排序④:决策项已答 / 已作废 → 不算待回答,回到自己的状态组', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  const subtasks = [
    { id: 's-answered', status: 'doing', line: '问过了' },
    { id: 's-voided', status: 'doing', line: '被作废了' },
    { id: 's-fresh', status: 'doing', line: '还在等' },
  ]
  const open = sorterTask(subtasks, [{ id: 'd-open', subtaskId: 's-fresh', text: '还在等吗?', status: 'open', conclusion: '', options: [] }])
  assert.deepEqual(internals.orderSubtasks(open).map((item) => item.id), ['s-fresh', 's-voided', 's-answered'])
  const settled = sorterTask(subtasks, [
    { id: 'd-open', subtaskId: 's-fresh', text: '还在等吗?', status: 'settled', conclusion: '不等了', settledBy: 'user', options: [] },
    { id: 'd-user', subtaskId: 's-answered', text: '问过了吗?', status: 'settled', conclusion: '问过', settledBy: 'user', options: [] },
    { id: 'd-model', subtaskId: 's-voided', text: '还算数吗?', status: 'settled', conclusion: '已作废', settledBy: 'model', options: [] },
  ])
  assert.deepEqual(internals.orderSubtasks(settled).map((item) => internals.subtaskGroupOf(settled, item)), ['doing', 'doing', 'doing'])
  assert.deepEqual(internals.orderSubtasks(settled).map((item) => item.id), ['s-fresh', 's-voided', 's-answered'])
})

test('排序⑤:挂起 + 有未答项 → 归「待回答」', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  const task = sorterTask(
    [
      { id: 's-susp-plain', status: 'suspended', line: '做不下去', suspend: { kind: 'infeasible', reason: '上游未发布', decisionId: '', at: 1 } },
      { id: 's-susp-ask', status: 'suspended', line: '挂着等答案', suspend: { kind: 'decision', reason: '', decisionId: 'd-1', at: 2 } },
      { id: 's-doing', status: 'doing', line: '在写' },
    ],
    [{ id: 'd-1', subtaskId: 's-susp-ask', text: '还做吗?', status: 'open', conclusion: '', options: [] }],
  )
  assert.equal(internals.subtaskGroupOf(task, task.subtasks[1]), 'waiting')
  assert.equal(internals.subtaskGroupOf(task, task.subtasks[0]), 'suspended')
  assert.deepEqual(internals.orderSubtasks(task).map((item) => item.id), ['s-susp-ask', 's-doing', 's-susp-plain'])
})

test('排序⑥:空列表 / 单条 / 全部同状态 / 非法输入都不炸,且不改原数组', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  assert.deepEqual(internals.orderSubtasks(sorterTask([], [])), [])
  assert.deepEqual(internals.orderSubtasks(undefined), [])
  assert.deepEqual(internals.orderSubtasks(null), [])
  assert.deepEqual(internals.orderSubtasks({}), [])
  const one = sorterTask([{ id: 's-only', status: 'suspended', line: '唯一一条' }], [])
  assert.deepEqual(internals.orderSubtasks(one).map((item) => item.id), ['s-only'])
  const allDone = sorterTask(
    [{ id: 's-1', status: 'done', line: 'A' }, { id: 's-2', status: 'done', line: 'B' }, { id: 's-3', status: 'done', line: 'C' }],
    [],
  )
  assert.deepEqual(internals.orderSubtasks(allDone).map((item) => item.id), ['s-3', 's-2', 's-1'])
  assert.equal(internals.subtaskGroupOf(allDone, null), 'doing')
  assert.equal(internals.subtaskGroupOf(allDone, {}), 'doing')
  const before = allDone.subtasks.map((item) => item.id)
  internals.orderSubtasks(allDone)
  assert.deepEqual(allDone.subtasks.map((item) => item.id), before, '纯函数:不改入参')
})

test('排序⑦:页面详情与目标 chip 都按显示顺序渲染,折叠属性仍跟着各自的子任务', async () => {
  const { exports, react } = await loadBundle()
  const internals = exports.__internals
  const view = {
    tasks: [
      sorterTask(
        [
          { id: 's-done', status: 'done', line: '已收尾' },
          { id: 's-wait', status: 'doing', line: '等拍板' },
          { id: 's-susp', status: 'suspended', line: '等接口', suspend: { kind: 'infeasible', reason: '上游未发布', decisionId: '', at: 1 } },
        ],
        [{ id: 'd-1', subtaskId: 's-wait', text: '走哪条路?', status: 'open', conclusion: '', options: [] }],
      ),
    ],
  }
  await withStorage(async () => {
    const mounted = mount(react, internals.TaskboardPage, coordProps(view, 'session-order'))
    const rows = findAll(mounted.tree(), (node) => node.props && node.props['data-subtask-id'] !== undefined)
    assert.deepEqual(rows.map((node) => node.props['data-subtask-id']), ['s-wait', 's-susp', 's-done'])
    // done 子任务仍然默认折叠(排序不影响折叠规则)
    const doneRow = rows.find((node) => node.props['data-subtask-id'] === 's-done')
    assert.equal(doneRow.props['data-subtask-expanded'], '0')
    // 目标 chip 同序,且 #n 用显示位次
    const chips = findAll(mounted.tree(), (node) => node.type === 'button' && node.props['data-append-target'] !== undefined && node.props['data-append-target'] !== '')
    assert.deepEqual(chips.map((node) => node.props['data-append-target']), ['s-wait', 's-susp', 's-done'])
    assert.deepEqual(chips.map((node) => textOf(node).split(' ')[0]), ['#1', '#2', '#3'])
  })
})

// ── 第二十三轮:待决策项显示顺序(未定 → 已定;组内原序) ──────────────────────────

/** 造一条待决策项视图(只给排序要用的字段)。 */
function decisionOf(id, status, extra) {
  const merged = extra || {}
  return {
    id: id,
    subtaskId: merged.subtaskId || 's-1',
    text: merged.text || id,
    status: status,
    conclusion: merged.conclusion || '',
    settledBy: merged.settledBy || '',
    options: merged.options || [],
  }
}

test('排序⑧:待决策项未定在前、已定在后 —— 组内原序,边界与不改入参一起钉住', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  assert.deepEqual(internals.DECISION_GROUP_ORDER, ['open', 'settled'])
  // 交错的两组(已定 / 未定 / 已定 / 未定)→ 未定保持原相对序在前,已定保持原相对序在后
  const mixed = [
    decisionOf('d-1', 'settled', { conclusion: '走 A', settledBy: 'user' }),
    decisionOf('d-2', 'open'),
    decisionOf('d-3', 'settled', { conclusion: '已作废：过时了', settledBy: 'model' }),
    decisionOf('d-4', 'open'),
  ]
  assert.deepEqual(internals.orderDecisions(mixed).map((item) => item.id), ['d-2', 'd-4', 'd-1', 'd-3'])
  assert.deepEqual(mixed.map((item) => item.id), ['d-1', 'd-2', 'd-3', 'd-4'], '纯函数:不改入参')
  // 分组依据 = status,不看"谁定的":user 与 model 都留在已定组里,按原序
  assert.deepEqual(internals.decisionGroupOf(mixed[0]), 'settled')
  assert.deepEqual(internals.decisionGroupOf(mixed[2]), 'settled')
  assert.deepEqual(internals.decisionGroupOf(mixed[1]), 'open')
  // 全部已定 / 全部未定:顺序原样
  const allSettled = [decisionOf('a', 'settled'), decisionOf('b', 'settled', { settledBy: 'model' }), decisionOf('c', 'settled')]
  assert.deepEqual(internals.orderDecisions(allSettled).map((item) => item.id), ['a', 'b', 'c'])
  const allOpen = [decisionOf('a', 'open'), decisionOf('b', 'open'), decisionOf('c', 'open')]
  assert.deepEqual(internals.orderDecisions(allOpen).map((item) => item.id), ['a', 'b', 'c'])
  // 空 / 单条 / 非法输入
  assert.deepEqual(internals.orderDecisions([]), [])
  assert.deepEqual(internals.orderDecisions(undefined), [])
  assert.deepEqual(internals.orderDecisions(null), [])
  assert.deepEqual(internals.orderDecisions({}), [])
  assert.deepEqual(internals.orderDecisions([decisionOf('only', 'settled')]).map((item) => item.id), ['only'])
  assert.deepEqual(internals.orderDecisions([decisionOf('only', 'open')]).map((item) => item.id), ['only'])
  // 12 条交错(超过引擎小数组阈值):同组相对次序仍旧一个不动
  const many = []
  for (let index = 0; index < 12; index += 1) many.push(decisionOf('m-' + index, index % 2 === 0 ? 'settled' : 'open'))
  assert.deepEqual(
    internals.orderDecisions(many).map((item) => item.id),
    ['m-1', 'm-3', 'm-5', 'm-7', 'm-9', 'm-11', 'm-0', 'm-2', 'm-4', 'm-6', 'm-8', 'm-10'],
  )
  // 脏数据按「未定」兜底,不抛错
  assert.equal(internals.decisionGroupOf(undefined), 'open')
  assert.equal(internals.decisionGroupOf({}), 'open')
})

test('排序⑨:页面详情把未定项渲染在已定项上面,已定项的结论与来源标记照旧', async () => {
  const { exports, react } = await loadBundle()
  const internals = exports.__internals
  const view = {
    tasks: [
      sorterTask(
        [{ id: 's-1', status: 'doing', line: '写代码' }],
        [
          decisionOf('d-settled-first', 'settled', { text: '先答的那条', conclusion: '走 A', settledBy: 'user' }),
          decisionOf('d-open-first', 'open', { text: '还没答的第一条' }),
          decisionOf('d-voided', 'settled', { text: '被作废的', conclusion: '已作废：过时了', settledBy: 'model' }),
          decisionOf('d-open-second', 'open', { text: '还没答的第二条' }),
        ],
      ),
    ],
  }
  await withStorage(async () => {
    const mounted = mount(react, internals.TaskboardPage, coordProps(view, 'session-decision-order'))
    const tree = mounted.tree()
    const blocks = findAll(tree, (node) => node.props && node.props['data-subtask-decisions'] !== undefined)
    assert.equal(blocks.length, 1, '一块子任务决策项列表')
    const items = findAll(blocks[0], (node) => node.props && node.props['data-decision-id'] !== undefined)
    // 未定在前(保持提问序),已定在后(保持原序)
    assert.deepEqual(items.map((node) => node.props['data-decision-id']), ['d-open-first', 'd-open-second', 'd-settled-first', 'd-voided'])
    assert.deepEqual(items.map((node) => node.props['data-decision-status']), ['open', 'open', 'settled', 'settled'])
    // 已定项的来源标记与结论没被这次排序动过
    assert.deepEqual(items.map((node) => node.props['data-decision-settled-by']), ['', '', 'user', 'model'])
    assert.equal(textOf(items[2]).includes('→ 走 A'), true)
    // 模型作废项在 doing 任务里仍按第十七轮默认折叠:只留标记 + 问句 + 展开(排序没改折叠规则)
    assert.equal(textOf(items[3]).includes('模型作废'), true)
    assert.equal(textOf(items[3]).includes('已作废：过时了'), false)
    const foldToggle = findAll(items[3], (node) => node.type === 'button' && node.props['data-decision-toggle'] !== undefined)[0]
    assert.ok(foldToggle, '模型作废项有展开按钮')
    foldToggle.props.onClick()
    mounted.rerender()
    const expanded = findAll(mounted.tree(), (node) => node.props && node.props['data-decision-id'] === 'd-voided')[0]
    assert.equal(textOf(expanded).includes('已作废：过时了'), true, '展开后看到结论')
    // 未定项仍然带作答入口(选项/输入框/「定了」按钮)
    const answerButtons = findAll(items[0], (node) => node.type === 'button')
    assert.equal(answerButtons.some((node) => textOf(node) === '定了'), true)
    // 同一批数据在渲染层排完,投影里的原顺序一个字节没动
    assert.deepEqual(view.tasks[0].decisions.map((item) => item.id), ['d-settled-first', 'd-open-first', 'd-voided', 'd-open-second'])
  })
})


// ── 2026-12-09(用户:「改信箱和任务板的界面,隐藏底部输入框;切换到别的页时保留已输入文本和粘贴的图片」) ──

test('隐藏输入框①:注册时注入一条只作用于本页的样式 —— display:none 关掉外壳 composer seat,不卸载', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  const added = []
  const previous = globalThis.document
  globalThis.document = {
    head: { appendChild(node) { added.push(node) } },
    getElementById: (id) => added.find((node) => node.id === id) ?? null,
    createElement: (tag) => ({ tag, id: '', textContent: '' }),
  }
  try {
    const slots = { inject(name, callback) { callback() }, register() { return () => {} } }
    exports.apply({ get: (name) => (name === 'slots' ? slots : undefined) })
    const style = added.find((node) => node.id === internals.COMPOSER_HIDE_STYLE_ID)
    assert.ok(style, '注入了隐藏外壳输入框的样式')
    assert.equal(style.textContent, internals.COMPOSER_HIDE_CSS)
    // 只匹配"会话内容根里挂着本页根"的那种组合 ⇒ 切到别的页签立刻失效
    assert.match(style.textContent, /\[data-conversation-content\]:has\(\[data-taskboard-page\]\) \[data-composer-seat\]/)
    // 手段只有 display:none(没有任何卸载、也不改 visibility) ⇒ React 树不动,草稿不丢
    assert.match(style.textContent, /display:none!important/)
    assert.equal(/content-visibility|visibility|:empty/.test(style.textContent), false)
    // 幂等:再调一次不重复插
    exports.apply({ get: (name) => (name === 'slots' ? slots : undefined) })
    assert.equal(added.filter((node) => node.id === internals.COMPOSER_HIDE_STYLE_ID).length, 1)
  } finally {
    if (previous === undefined) delete globalThis.document
    else globalThis.document = previous
  }
})

test('隐藏输入框②:本页根仍带 composer overlay 标记(让位由宿主量高决定,不是写死常量)', async () => {
  const { exports, react } = await loadBundle()
  const internals = exports.__internals
  const mounted = mount(react, internals.TaskboardPage, coordProps(sampleView(), 'session-42'))
  const root = findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-page'] !== undefined)[0]
  assert.ok(root, '页面根带 data-taskboard-page(样式靠它限域)')
  assert.equal(root.props['data-conversation-composer-overlay'], '', '继续声明 overlay:seat 藏起来后 --dsh-composer-height 变 0,让位自动收回')
})

test('草稿图片①:切页签(组件卸载再挂载)回来,已贴的图还在;换会话不串', async () => {
  const { exports, react } = await loadBundle()
  const internals = exports.__internals
  const originalCreate = URL.createObjectURL
  const originalRevoke = URL.revokeObjectURL
  URL.createObjectURL = (file) => 'blob:test/' + file.name
  URL.revokeObjectURL = () => {}
  try {
    await withStorage(async () => {
      const first = mount(react, internals.TaskboardPage, coordProps(sampleView(), 'session-88'))
      findAll(first.tree(), (node) => node.type === 'button' && textOf(node) === '新建任务')[0].props.onClick()
      findAll(first.tree(), (node) => node.props && node.props['data-taskboard-form'] !== undefined)[0]
        .props.onPaste(pasteEvent([fakeImage('shot.png', 'image/png')]).event)
      assert.equal(findAll(first.tree(), (node) => node.props && node.props['data-taskboard-form-image'] !== undefined).length, 1)
      // 切到别的页签 = 本页组件卸载再重新挂载(状态全新:mount 会新建一套 state)
      const second = mount(react, internals.TaskboardPage, coordProps(sampleView(), 'session-88'))
      const thumbs = findAll(second.tree(), (node) => node.props && node.props['data-taskboard-form-image'] !== undefined)
      assert.equal(thumbs.length, 1, '回来还能看到同一张图')
      assert.equal(findAll(second.tree(), (node) => node.props && node.props['data-taskboard-form'] !== undefined).length, 1, '只有图片也会自动展开表单')
      const img = findAll(second.tree(), (node) => node.type === 'img')[0]
      assert.equal(img.props.src, 'blob:test/shot.png', '沿用原来的 objectURL(没有 revoke,仍然有效)')
      // 换一个会话:不串
      const other = mount(react, internals.TaskboardPage, coordProps(sampleView(), 'session-99'))
      assert.equal(findAll(other.tree(), (node) => node.props && node.props['data-taskboard-form-image'] !== undefined).length, 0)
    })
  } finally {
    URL.createObjectURL = originalCreate
    URL.revokeObjectURL = originalRevoke
  }
})

test('筛选口径①:已归档任务上挂着的未答项不算「等你 / 等模型」,计数与列表同源', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  const view = {
    tasks: [
      {
        id: 't-live',
        title: '还在做',
        status: 'doing',
        updatedAt: 2,
        subtasks: [{ id: 's-live', status: 'doing', line: '写' }],
        decisions: [{ id: 'd-live', subtaskId: 's-live', text: '放哪页?', status: 'open', conclusion: '', options: [] }],
      },
      {
        id: 't-archived',
        title: '已归档但子任务还挂着',
        status: 'done',
        updatedAt: 1,
        subtasks: [{ id: 's-old', status: 'doing', line: '没收尾' }],
        decisions: [{ id: 'd-old', subtaskId: 's-old', text: '还要答吗?', status: 'open', conclusion: '', options: [] }],
      },
    ],
  }
  // 旧口径会数成 2(归档任务上的 doing 子任务也进了「等你」)
  assert.equal(internals.filterCounts(view.tasks).user, 1)
  assert.equal(internals.filterCounts(view.tasks).all, 2, '「全部」仍是任务总数,语义不变')
  assert.equal(internals.filterTasks(view.tasks, 'user').length, 1)
  assert.deepEqual(internals.filterTasks(view.tasks, 'user').map((task) => task.id), ['t-live'])
  // 挂起(未归档)仍然算:它还在待办里
  assert.equal(internals.waiterSetOfTask({ id: 'x', status: 'suspended', subtasks: [{ id: 's', status: 'doing' }], decisions: [{ id: 'd', subtaskId: 's', status: 'open' }] }).user, true)
})

test('筛选口径②:点「等我」后列表条数 = 芯片上的数字(已归档的那条不混进来)', async () => {
  const { exports, react } = await loadBundle()
  const internals = exports.__internals
  const view = {
    tasks: [
      {
        id: 't-live',
        title: '进行中·等我',
        status: 'doing',
        updatedAt: 3,
        subtasks: [{ id: 's1', status: 'doing', line: '写' }],
        decisions: [{ id: 'd1', subtaskId: 's1', text: '选哪个?', status: 'open', conclusion: '', options: [] }],
      },
      { id: 't-idle', title: '进行中·等模型', status: 'doing', updatedAt: 2, subtasks: [{ id: 's2', status: 'doing', line: '跑' }], decisions: [] },
      {
        id: 't-done',
        title: '已完成·还挂着待答',
        status: 'done',
        updatedAt: 1,
        subtasks: [{ id: 's3', status: 'doing', line: '没收尾' }],
        decisions: [{ id: 'd3', subtaskId: 's3', text: '还要答吗?', status: 'open', conclusion: '', options: [] }],
      },
    ],
  }
  const mounted = mount(react, internals.TaskboardPage, coordProps(view, 'session-7'))
  const chipNumber = (key) => {
    const node = findAll(mounted.tree(), (item) => item.props && item.props['data-taskboard-filter-count'] === key)[0]
    return Number(textOf(node))
  }
  assert.equal(chipNumber('user'), 1, '「等你 1」')
  const cards = () => findAll(mounted.tree(), (node) => node.props && node.props['data-task-id'] !== undefined && node.props['data-task-id'] !== '')
  findAll(mounted.tree(), (node) => node.props && node.props['data-taskboard-filter-chip'] === 'user')[0].props.onClick()
  assert.equal(cards().length, chipNumber('user'), '点进去看到的条数必须等于芯片数字')
  assert.deepEqual(cards().map((node) => node.props['data-task-id']), ['t-live'])
  // 页头那行统计与芯片同一口径(以前一个含归档、一个不含)
  assert.match(textOf(mounted.tree()), /等你 1 · 等模型 1/)
})

// ── 2026-12-13:选项行末尾固定追加「由模型决定」(只在渲染时追加,数据里没有) ──────────

/**
 * 造一条带选项的未定待决策项视图(选项**只在数据里**是这几个;固定项不该出现)。
 * @param {Array<object>} [options] 数据里的选项。
 * @returns {object} taskboard 投影视图。
 */
function modelDecidesView(options = [{ label: '第一页', value: 'p1' }, { label: '第四页', value: 'p4' }]) {
  return {
    tasks: [{
      id: 't-md',
      title: '要放哪一页',
      status: 'doing',
      updatedAt: 5,
      subtasks: [{ id: 's-md', status: 'doing', line: '放页签' }],
      decisions: [{ id: 'd-md', subtaskId: 's-md', text: '放哪一页?', status: 'open', conclusion: '', options }],
    }],
  }
}

test('由模型决定①:渲染出来比数据里的选项多一个,最后那个就是「由模型决定」,样式与数据选项可区分', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  const tree = internals.TaskboardPage(coordProps(modelDecidesView(), 'session-md'))
  const decision = findAll(tree, (node) => node.props && node.props['data-decision-id'] === 'd-md')[0]
  const dataButtons = findAll(decision, (node) => node.type === 'button' && node.props['data-decision-option'] !== undefined)
  const fixed = findAll(decision, (node) => node.type === 'button' && node.props['data-decision-option-model'] !== undefined)
  assert.equal(dataButtons.length, 2, '数据里的两个选项都在')
  assert.equal(fixed.length, 1, '只追加一个固定项')
  // 选项行的子节点顺序:数据选项在前(原序)、固定项在最后
  const row = findAll(decision, (node) => node.props && node.props.style === internals.styles.optionRow)[0]
  assert.ok(row, '选项行还在')
  assert.equal(row.children.length, dataButtons.length + 1, '渲染出来的按钮 = 数据选项 + 1')
  assert.equal(row.children[row.children.length - 1], fixed[0], '固定项永远排最后')
  assert.equal(textOf(fixed[0]), '由模型决定')
  assert.equal(fixed[0].props.type, 'button', '和普通选项一样可点')
  assert.equal(fixed[0].props['data-decision-option-model'], internals.MODEL_DECIDES_VALUE)
  // 视觉:虚线边框 + 透明底 + 次级文字色(能看清,但不是用户给的候选那种实心胶囊)
  assert.equal(fixed[0].props.style, internals.styles.optionModel)
  assert.match(internals.styles.optionModel.border, /dashed/u)
  assert.equal(internals.styles.optionModel.background, 'transparent')
  assert.notEqual(internals.styles.optionModel.border, internals.styles.option.border)
  assert.notEqual(internals.styles.optionModel.color, internals.styles.option.color)
  assert.match(internals.styles.optionModel.color, /label-secondary/u, '用次级文字色,不用 brand(墨色会撞成看不见)')
})

test('由模型决定②:数据里的 options 没被追加 —— 渲染是纯追加,投影对象一个字节都不改', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  const options = [{ label: '第一页', value: 'p1' }, { label: '第四页', value: 'p4' }]
  const view = modelDecidesView(options)
  const before = JSON.stringify(view)
  internals.TaskboardPage(coordProps(view, 'session-md'))
  internals.TaskboardPage(coordProps(view, 'session-md'))
  assert.equal(JSON.stringify(view), before, '渲染不改入参(两遍都一样)')
  assert.equal(options.length, 2, '数据里永远只有用户/模型填的那两条')
  assert.deepEqual(options.map((option) => option.value), ['p1', 'p4'])
  assert.equal(internals.hasModelDecidesOption(options), false, '数据里没有「由模型决定」这一项')
  // 哨兵值也不许溜进数据(它只活在渲染树与请求体里)
  assert.equal(JSON.stringify(view).includes(internals.MODEL_DECIDES_VALUE), false)
})

test('由模型决定③:点它 → 仍走 answer-decision,但结论是「交给模型」整句(模型不会读成一个普通选项)', async () => {
  const { exports, react } = await loadBundle()
  const internals = exports.__internals
  await withStorage(async () => {
    const mounted = mount(react, internals.TaskboardPage, coordProps(modelDecidesView(), 'session-md'))
    const button = findAll(mounted.tree(), (node) => node.type === 'button' && node.props['data-decision-option-model'] !== undefined)[0]
    const seen = await withFetch(async () => {
      button.props.onClick()
      await flush()
    })
    assert.equal(seen.length, 1)
    assert.equal(seen[0].url, '/api/taskboard/write')
    assert.equal(seen[0].init.headers['x-taskboard-client'], 'page')
    const body = JSON.parse(seen[0].init.body)
    assert.equal(body.op, 'answer-decision', '复用现有作答链路(没有另开接口)')
    assert.equal(body.taskId, 't-md')
    assert.equal(body.decisionId, 'd-md')
    assert.equal(body.optionValue, internals.MODEL_DECIDES_VALUE, '哨兵值跟着走,宿主据不据此分支都不影响结论')
    assert.equal(body.conclusion, internals.MODEL_DECIDES_CONCLUSION)
    assert.notEqual(body.conclusion, '由模型决定', '只发四个字会被模型当成一个普通选项名')
    assert.match(body.conclusion, /^由模型决定/u)
    // 语义:这是**用户主动选的一项**(让模型来定),不是答不出来 / 放弃
    assert.match(body.conclusion, /用户选择让模型定这一项/u)
    assert.match(body.conclusion, /由模型自行拍板/u)
    assert.equal(/没选|未选|放弃|跳过|未定/u.test(body.conclusion), false, '不许出现退让/放弃的措辞:' + body.conclusion)
    // 回执同样按「你选的」来说
    assert.match(textOf(mounted.tree()), /已按你的选择交给模型/u)
  })
})

test('由模型决定④:已答 / 已作废 / 已经交出去的卡片都不显示这个按钮', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  const view = {
    tasks: [{
      id: 't-mixed',
      title: '四种状态',
      status: 'doing',
      updatedAt: 9,
      subtasks: [{ id: 's1', status: 'doing', line: '一' }, { id: 's2', status: 'doing', line: '二' }],
      decisions: [
        { id: 'd-open', subtaskId: 's1', text: '还没定?', status: 'open', conclusion: '', options: [{ label: 'A', value: 'a' }] },
        { id: 'd-answered', subtaskId: 's1', text: '答过了?', status: 'settled', conclusion: 'A', settledBy: 'user', options: [{ label: 'A', value: 'a' }] },
        { id: 'd-obsolete', subtaskId: 's2', text: '作废了?', status: 'settled', conclusion: '已作废:不需要了', settledBy: 'model', options: [{ label: 'A', value: 'a' }] },
        { id: 'd-delegated', subtaskId: 's2', text: '交模型了?', status: 'settled', conclusion: internals.MODEL_DECIDES_CONCLUSION, settledBy: 'user', options: [] },
      ],
    }],
  }
  const tree = internals.TaskboardPage(coordProps(view, 'session-md'))
  const item = (id) => findAll(tree, (node) => node.props && node.props['data-decision-id'] === id)[0]
  const fixed = (id) => findAll(item(id), (node) => node.props && node.props['data-decision-option-model'] !== undefined)
  assert.equal(fixed('d-open').length, 1, '只有未定项才有')
  assert.equal(fixed('d-answered').length, 0, '已答的卡片不给按钮')
  assert.equal(fixed('d-obsolete').length, 0, '已作废的卡片不给按钮')
  assert.equal(fixed('d-delegated').length, 0, '已经交给模型的那条也不再给')
  // 交出去的这条能认得出来,但来源仍是「用户作答」—— 不许冒充模型作废(那会被算成 obsolete)
  assert.equal(item('d-delegated').props['data-decision-delegated'], '1')
  assert.equal(item('d-delegated').props['data-decision-settled-by'], 'user')
  assert.equal(item('d-answered').props['data-decision-delegated'], undefined)
  assert.equal(internals.isObsoleteDecision(view.tasks[0].decisions[2]), true, '作废判定没被这次改动影响')
  assert.equal(internals.isObsoleteDecision(view.tasks[0].decisions[3]), false, '交给模型 ≠ 作废')
})

test('由模型决定⑤:卡片自己就填了同名选项时不重复显示(数据里那条照常渲染)', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  const options = [{ label: '由模型决定', value: 'by-model' }]
  const tree = internals.TaskboardPage(coordProps(modelDecidesView(options), 'session-md'))
  const decision = findAll(tree, (node) => node.props && node.props['data-decision-id'] === 'd-md')[0]
  assert.equal(findAll(decision, (node) => node.props && node.props['data-decision-option-model'] !== undefined).length, 0, '固定项不重复追加')
  const dataButtons = findAll(decision, (node) => node.type === 'button' && node.props['data-decision-option'] !== undefined)
  assert.equal(dataButtons.length, 1, '卡片自己填的那条照常显示')
  assert.equal(textOf(dataButtons[0]), '由模型决定')
  // 三种写法都算「已有同名项」
  assert.equal(internals.hasModelDecidesOption(options), true)
  assert.equal(internals.hasModelDecidesOption([{ label: 'X', value: '由模型决定' }]), true)
  assert.equal(internals.hasModelDecidesOption([{ label: 'X', value: internals.MODEL_DECIDES_VALUE }]), true)
  assert.equal(internals.hasModelDecidesOption([]), false)
  assert.equal(internals.hasModelDecidesOption(undefined), false)
})

test('由模型决定⑥:没有选项的卡片也有这一个按钮;选项很多时它仍排最后、行照常换行', async () => {
  const { exports } = await loadBundle()
  const internals = exports.__internals
  // ① 数据里一个选项都没有(旧卡片):仍给「由模型决定」+ 输入框 + 「定了」
  const bare = internals.TaskboardPage(coordProps(modelDecidesView([]), 'session-md'))
  const bareItem = findAll(bare, (node) => node.props && node.props['data-decision-id'] === 'd-md')[0]
  assert.equal(findAll(bareItem, (node) => node.props && node.props['data-decision-option-model'] !== undefined).length, 1)
  assert.equal(findAll(bareItem, (node) => node.type === 'input').length, 1, '输入框还在')
  assert.equal(findAll(bareItem, (node) => node.type === 'button' && textOf(node) === '定了').length, 1)
  // ② 八个选项:固定项仍排最后,排版靠 optionRow 自己换行(没有写死列数/宽度)
  const many = Array.from({ length: 8 }, (_, index) => ({ label: '选项' + (index + 1), value: 'o' + (index + 1) }))
  const tree = internals.TaskboardPage(coordProps(modelDecidesView(many), 'session-md'))
  const decision = findAll(tree, (node) => node.props && node.props['data-decision-id'] === 'd-md')[0]
  const row = findAll(decision, (node) => node.props && node.props.style === internals.styles.optionRow)[0]
  assert.equal(row.children.length, 9)
  assert.equal(textOf(row.children[8]), '由模型决定')
  assert.equal(internals.styles.optionRow.flexWrap, 'wrap')
  assert.equal(internals.styles.optionModel.flex, undefined, '不抢行、不吃固定宽度')
})

