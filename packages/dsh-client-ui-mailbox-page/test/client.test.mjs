/**
 * 信箱页面(lib/client.js)的单测 —— 在**假 React + 假 fetch + 假 localStorage** 下真执行这份 bundle。
 *
 * 客户端包没有构建步骤:宿主把 lib/client.js 原样当 bundle 经 /plugins 发给浏览器。所以这里的
 * "能加载" = 在假模块表下真跑 factory,"能渲染" = 用一套最小 hook 运行时把组件跑起来并按需重渲染。
 *
 * 覆盖:插槽坐标、空态、从新到旧、搜索、选串看详情、写新串、回复、粘贴图片、未回复徽标、
 * 已结串的重开按钮、灯箱开关、窄屏单栏。
 *
 * 2026-12-13 又补了两批(文末):**未读提醒**(判定纯函数 / 串行与组标题徽标 / 点开清零 / 切页签不清零 /
 * 首见补已读)与 **Markdown 渲染**(各语法 / 表格 / 代码块横向滚动 / 链接白名单 / XSS 只当文本);
 * 外加 **「标为未读」按钮**(位置 / 置灰 / 组计数 +1 / 点开清零 / 自己发过消息的串 / 已结串)。
 *
 * 2026-12-14 补第三批(文末):**打开串时的初始视口**(有未读停在第一条未读的开头,没未读仍到底)。
 * 单测环境没有布局(高度一律 0),于是分两层:纯函数(firstUnreadIndexOf / scrollTargetOf / nearBottomOf)
 * 直接喂数据与几何;**接线**层把消息区那个 ref 接到假节点上,让组件里真的 effect 跑,再读 scrollTop。
 *
 * 2026-12-14 又补一批(文末):**置顶的「未读」组**(未读串只进未读组、时间组排除;读完后回到时间组;
 * 强制未读也算未读;空组不渲染;折叠记忆四组同键;搜索强制展开;组内按时间倒序;标题徽标的出现条件)。
 *
 * 样式:不测像素,但**测令牌配对**(2026-12-09「写新串」白底白字之后补的)——
 * 断言主按钮的底色令牌与文字令牌成对、全页没有"拿墨色当底色"的写法、并按 WCAG 算亮暗两套主题的对比度。
 * 过后又补了「模型回复的卡片加灰白描边」:只有 model 有描边、用户那张没有、描边色在两套主题下都是
 * 灰白且与卡片底色不同、卡片几何(边框宽度 / 内边距 / 圆角)不因描边改变。
 *
 * 2026-12-10 补了两批布局(布局⑥~⑩):写新串表单住在**右栏**(左栏只留「写新串」按钮)、
 * 收起 / 丢弃草稿回到空状态、提交成功回到新串详情;回复框「展开」= **只占满右栏**(消息区压到 0、
 * 输入框 flex 撑满、发送/收起固定在底部一行),Esc 收起,展开时左栏仍在且宽度不变,窄屏表单单独占一屏。
 * 像素级高度另有 `test/layout-geometry.manual.mjs` 用 Chromium 量(展开 ≥ 右栏 80%)。
 *
 * 2026-12-15 再补一批(文末):**隐藏「写新串」表单里那颗「收起」按钮**(`data-mailbox-form-cancel` 不再渲染;
 * 左栏入口仍能关表单并保草稿,默认关 / 有草稿自动展开;回复输入框的展开/收起不受影响)。
 *
 * 2026-12-16 补最后一批:左栏串行选中态(边框只写同层四边物理简写,不混 border / borderColor;
 * 只有当前选中项有浅底 + 描边,切到别的串后上一串回初始;行按钮不碰 outline / 焦点)。
 *
 * 2026-12-17 再补一批(文末):**引用文本**——在信箱当前串的消息正文里拖选(Shift+方向 / Ctrl+A 扩选也认),
 * 浮出唯一一颗「引用文本」胶囊 → 点击后以 btw 同款 Markdown blockquote(每行 `> ` 前缀)追加到回复草稿、聚焦输入框;
 * 纯函数钉格式 / 追加语义 / 只认同一条消息正文的选区 / 浮层上方优先·贴顶翻下方·四边夹紧;
 * 接线层给假 document 派发 mousedown → mouseup / selectionchange / scroll / keydown / resize / blur 真跑 effect:
 * 折叠 / 空白 / 跨消息 / 正文以外 / 原地单击都不出现,已有草稿与连续引用只追加不覆盖,插入后光标在末尾、清选区、
 * 不自动发送、发送仍走原 append-message。真实 Range / 像素见手测 test/quote-selection.manual.mjs。
 *
 * 跑法:\`node --test test/client.test.mjs\`(Node 24 在 Windows 上要给文件路径,不能只给目录)。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
const BUNDLE = join(HERE, '..', 'lib', 'client.js')

// 2026-12-09:草稿图片缓存是模块级状态(切页签要靠它),用例之间必须清掉,否则上一个用例贴的图会"漏"到下一个用例。
test.beforeEach(async () => {
  const spec = await loadBundle()
  spec.factory(() => createReactRuntime().react).__internals.clearDraftImages()
})

/** 最小的 React createElement(元素 = {type, props, children})。 */
function createElement(type, props, ...children) {
  return {
    type,
    props: props ?? {},
    children: children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false),
  }
}

/**
 * 造一套"够用"的 hook 运行时:状态、引用、副作用(按依赖数组判断要不要重跑)。
 * 组件里所有 hook 都在每次渲染时按固定顺序调用,所以按下标存就行。
 * @returns {object} 假 react 模块 + 渲染入口。
 */
function createReactRuntime() {
  const cells = []
  let cursor = 0
  let dirty = false

  const react = {
    createElement,
    useState(initial) {
      const at = cursor++
      if (at >= cells.length) {
        cells.push({ kind: 'state', value: typeof initial === 'function' ? initial() : initial })
      }
      const cell = cells[at]
      const set = (next) => {
        const value = typeof next === 'function' ? next(cell.value) : next
        if (Object.is(value, cell.value)) return
        cell.value = value
        dirty = true
      }
      return [cell.value, set]
    },
    useRef(initial) {
      const at = cursor++
      if (at >= cells.length) cells.push({ kind: 'ref', value: { current: initial } })
      return cells[at].value
    },
    useEffect(fn, deps) {
      const at = cursor++
      if (at >= cells.length) cells.push({ kind: 'effect', cleanup: undefined, deps: undefined })
      cells[at].pending = { fn, deps }
    },
    useMemo(fn) {
      cursor += 0
      return fn()
    },
  }

  /**
   * 把组件的副作用跑一遍(依赖数组变了才重跑,与真 React 同语义)。
   * @returns {void}
   */
  function flushEffects() {
    for (const cell of cells) {
      if (cell.kind !== 'effect' || cell.pending === undefined) continue
      const { fn, deps } = cell.pending
      cell.pending = undefined
      const same = Array.isArray(deps) && Array.isArray(cell.deps)
        && deps.length === cell.deps.length
        && deps.every((value, index) => Object.is(value, cell.deps[index]))
      if (same) continue
      if (typeof cell.cleanup === 'function') cell.cleanup()
      cell.deps = deps
      const cleanup = fn()
      cell.cleanup = typeof cleanup === 'function' ? cleanup : undefined
    }
  }

  /**
   * 渲染组件:状态一变就再渲染一轮(最多 15 轮,防死循环把测试挂住)。
   * @param {Function} component 组件。
   * @param {object} props 属性。
   * @returns {object} 元素树。
   */
  function render(component, props) {
    let tree
    for (let round = 0; round < 15; round += 1) {
      cursor = 0
      dirty = false
      tree = component(props)
      flushEffects()
      if (dirty !== true) break
    }
    return tree
  }

  /**
   * 清空全部 hook 格子(= 组件被卸载后重新挂载:状态全丢,模块级缓存照旧)。
   * @returns {void}
   */
  function reset() {
    cells.length = 0
    cursor = 0
    dirty = false
  }

  // 2026-12-14:cells 一起交出去 —— 测滚动定位的用例要把「消息区」那个 ref 接到假节点上。
  return { react, render, reset, cells }
}

/** 取元素树里的全部文本。 */
function textOf(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return (node.children ?? []).map(textOf).join('')
}

/**
 * 找所有满足条件的元素。
 * @param {object|Array} node 树。
 * @param {(node: object) => boolean} predicate 条件。
 * @param {Array<object>} [out] 累加器。
 * @returns {Array<object>} 命中的元素。
 */
function findAll(node, predicate, out = []) {
  if (node === null || node === undefined) return out
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, predicate, out)
    return out
  }
  if (typeof node !== 'object') return out
  if (predicate(node)) out.push(node)
  for (const child of node.children ?? []) findAll(child, predicate, out)
  return out
}

/** 按 data 属性找一个元素。 */
function byAttr(tree, name) {
  return findAll(tree, (node) => node.props !== undefined && node.props[name] !== undefined)
}

/** 按 data 属性找唯一一个元素(找不到直接失败)。 */
function one(tree, name) {
  const found = byAttr(tree, name)
  assert.equal(found.length, 1, '要恰好一个 [' + name + '],实际 ' + found.length)
  return found[0]
}

/** 假 fetch 的记账本。 */
function createFetchLog() {
  const calls = []
  const log = {
    calls,
    /** 装上假 fetch:按 url 前缀分派,body 记进 calls。 */
    install() {
      globalThis.fetch = (url, options = {}) => {
        const text = String(url)
        const record = { url: text, method: options.method ?? 'GET', body: options.body, headers: options.headers ?? {} }
        calls.push(record)
        if (text.startsWith('/api/mailbox/attachment')) {
          return Promise.resolve(new Response(JSON.stringify({
            ok: true,
            attachment: {
              attachmentId: 'sha256:' + String(calls.length).padStart(64, '0'),
              mediaType: 'image/png',
              bytes: 12,
              width: 1,
              height: 1,
              name: 'pasted.png',
            },
          }), { status: 200, headers: { 'content-type': 'application/json' } }))
        }
        const payload = record.body === undefined ? {} : JSON.parse(String(record.body))
        return Promise.resolve(new Response(JSON.stringify({
          ok: true,
          changed: true,
          threadId: payload.op === 'create-thread' ? 'm-9-9999' : payload.threadId,
          view: {
            threads: [{
              id: payload.op === 'create-thread' ? 'm-9-9999' : payload.threadId,
              subject: payload.subject || '新串',
              status: 'open',
              // 2026-12-13:新串要落在「一天内」组里,否则默认折叠后用例看不到乐观回执那一行
              updatedAt: Date.now(),
              createdAt: Date.now(),
              messages: [{
                id: 'msg-1-0001',
                role: 'user',
                text: payload.text || '',
                at: Date.now(),
                images: Array.isArray(payload.images) ? payload.images : [],
              }],
            }],
          },
          delivered: true,
        }), { status: 200, headers: { 'content-type': 'application/json' } }))
      }
    },
  }
  return log
}

let cachedBundle

/**
 * 在假模块表下执行 bundle 并拿到 factory 产出(ESM 只执行一次,结果缓存)。
 * @returns {object} {spec, factory}
 */
function loadBundle() {
  if (cachedBundle !== undefined) return cachedBundle
  let spec
  globalThis.window = {
    __ModuleLoader__: {
      load(candidate) {
        spec = candidate
      },
    },
  }
  return import(new URL('../lib/client.js', import.meta.url).href).then(() => {
    assert.ok(spec !== undefined, 'bundle 没有调用 window.__ModuleLoader__.load')
    cachedBundle = spec
    return spec
  })
}

/**
 * 2026-12-17:可派发的事件登记表(假 window / 假 document 共用)。挂载时把组件 effect 里 addEventListener 注册的监听记下来,
 * 测试用 hub.dispatch(type, event) 按 capture → bubble 顺序调用,模拟真实的 mouseup / mousedown / selectionchange 等;
 * 不实现冒泡树,只要组件在这两个目标上注册的监听能收到就够了。
 * @returns {{addEventListener: Function, removeEventListener: Function, dispatch: Function, listenerCount: Function}} 事件中心。
 */
function createEventHub() {
  const registry = new Map()
  const keyOf = (type, options) => String(type) + '|' + ((typeof options === 'boolean' ? options : Boolean(options && options.capture)) ? 'capture' : 'bubble')
  return {
    addEventListener(type, listener, options) {
      if (typeof listener !== 'function') return
      const key = keyOf(type, options)
      const list = registry.get(key) ?? []
      if (!list.includes(listener)) list.push(listener)
      registry.set(key, list)
    },
    removeEventListener(type, listener, options) {
      const key = keyOf(type, options)
      const list = registry.get(key)
      if (list === undefined) return
      const at = list.indexOf(listener)
      if (at >= 0) list.splice(at, 1)
    },
    dispatch(type, event = {}) {
      const payload = event ?? {}
      if (payload.type === undefined) payload.type = type
      for (const mode of ['capture', 'bubble']) {
        for (const listener of [...(registry.get(String(type) + '|' + mode) ?? [])]) listener(payload)
      }
    },
    listenerCount(type) {
      return (registry.get(String(type) + '|capture')?.length ?? 0) + (registry.get(String(type) + '|bubble')?.length ?? 0)
    },
  }
}

/**
 * 装好一页:假 window / 假 fetch / 假 react,并把组件渲染出来。
 * @param {object} options {threads, sessionId, narrow, draft}
 * @returns {Promise<object>} 页面把手。
 */
async function mountPage(options = {}) {
  const spec = await loadBundle()
  // localStorage 可以跨挂载共用一份 Map(模拟"切页签回来"):不传就是全新的一页
  const store = options.store ?? new Map()
  // 2026-12-17:window / document 带真实的事件登记表,引用文本的选区监听测试要派发 mouseup / mousedown / selectionchange。
  const winHub = createEventHub()
  const docHub = createEventHub()
  globalThis.window = {
    __ModuleLoader__: { load() {} },
    innerWidth: options.narrow === true ? 600 : 1280,
    innerHeight: options.short === true ? 420 : 800,
    localStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => { store.set(key, String(value)) },
      removeItem: (key) => { store.delete(key) },
    },
    addEventListener: winHub.addEventListener,
    removeEventListener: winHub.removeEventListener,
    dispatch: winHub.dispatch,
    listenerCount: winHub.listenerCount,
    // 搜索防抖:测试里立刻执行,不用等 220ms
    setTimeout: (fn) => { fn(); return 1 },
    clearTimeout() {},
  }
  globalThis.document = {
    activeElement: null,
    hidden: false,
    visibilityState: 'visible',
    addEventListener: docHub.addEventListener,
    removeEventListener: docHub.removeEventListener,
    dispatch: docHub.dispatch,
    listenerCount: docHub.listenerCount,
  }

  const fetchLog = createFetchLog()
  fetchLog.install()

  // 模拟"切页签到本页"要能复用同一个模块实例(模块级草稿缓存靠它跨挂载存活):
  //   options.runtime / options.exported 传上一次的,配合 options.resetRuntime 清掉 hook 格子。
  const runtime = options.runtime ?? createReactRuntime()
  if (options.resetRuntime === true) runtime.reset()
  const exported = options.exported ?? spec.factory((name) => {
    assert.equal(name, 'react')
    return runtime.react
  })
  const threads = options.threads ?? []
  const props = {
    sessionId: options.sessionId ?? 's-1',
    useProjection: () => ({ threads }),
  }
  const page = {
    exported,
    fetchLog,
    store,
    runtime,
    props,
    window: globalThis.window,
    document: globalThis.document,
    /** 再"切回来"一次:复用同一个模块实例,只清 hook 状态(= 组件卸载再挂载)。 */
    remount() {
      return mountPage({ ...options, store, exported, runtime, resetRuntime: true })
    },
    tree: runtime.render(exported.__internals.MailboxPage, props),
    rerender() {
      page.tree = runtime.render(exported.__internals.MailboxPage, props)
      return page.tree
    },
    /** 点一个带 data 属性的元素(会自动重渲染)。 */
    click(attr, index = 0) {
      const found = byAttr(page.tree, attr)
      assert.ok(found.length > index, '找不到 [' + attr + '] 第 ' + index + ' 个')
      found[index].props.onClick()
      page.rerender()
    },
    /** 改一个受控输入框的值(会自动重渲染)。 */
    type(attr, value) {
      const node = one(page.tree, attr)
      node.props.onChange({ target: { value } })
      page.rerender()
    },
  }
  return page
}

// 2026-12-13:列表改成按「最后一条消息时间」分三组后,夹具里那些 at: 100 / 900 的"序数"会被算成
// 1970 年,全部落进「更久之前」并被默认折叠 —— 排序 / 搜索 / 布局类用例就点不到行了。这里把它们统一
// 压进**最近 24 小时内**的真实时间戳:数值越大越新(相对先后完全不变),2000 → 现在,100 → 约 15.8 小时前。
// 分组边界本身用下面 groupAt() 造真实时间,不走这个换算。
const FIXTURE_NOW = Date.now()
const FIXTURE_SPAN = 2000
const FIXTURE_STEP_MS = 30000
/** 序数与真实时间戳的分界:小于它按序数换算,大于它原样放行。 */
const FIXTURE_ORDINAL_MAX = 1000000
/**
 * 把夹具里的"序数"换算成真实时间戳(仍然按原顺序从旧到新);真实时间戳原样返回。
 * @param {number} value 序数(100..2000)或真实毫秒时间戳。
 * @returns {number} 最近 24 小时内的毫秒时间戳 / 原时间戳。
 */
function recentAt(value) {
  const at = Number(value)
  if (!Number.isFinite(at) || at <= 0) return FIXTURE_NOW
  if (at >= FIXTURE_ORDINAL_MAX) return at
  return FIXTURE_NOW - Math.max(0, FIXTURE_SPAN - at) * FIXTURE_STEP_MS
}

/** 造一条串(与宿主投影帧同形)。 */
function thread(id, subject, status, messages) {
  const list = messages.map((item, index) => ({
    id: 'msg-' + id + '-' + (index + 1),
    role: item.role,
    text: item.text,
    at: recentAt(item.at),
    ...(item.images === undefined ? {} : { images: item.images }),
  }))
  return {
    id,
    subject,
    status,
    createdAt: list.length === 0 ? 0 : list[0].at,
    updatedAt: list.length === 0 ? 0 : list[list.length - 1].at,
    messages: list,
  }
}

// ── 结构与注册 ────────────────────────────────────────────────────────────

test('bundle 走 __ModuleLoader__,id 等于包名,只向模块表要 react', async () => {
  const spec = await loadBundle()
  assert.equal(spec.id, 'dsh-client-ui-mailbox-page')
  assert.equal(typeof spec.factory, 'function')
})

test('注册坐标:{name:conversation.view, id:mailbox, order:3, label:信箱}', async () => {
  const spec = await loadBundle()
  const runtime = createReactRuntime()
  const exported = spec.factory(() => runtime.react)
  assert.deepEqual(exported.inject, ['slots'])
  const injected = []
  const registered = []
  const slots = {
    inject(name, factory) {
      injected.push(name)
      registered.push(factory())
    },
    register(options, component) {
      return { options, component }
    },
  }
  exported.apply({ get: (name) => (name === 'slots' ? slots : undefined) })
  assert.deepEqual(injected, ['conversation.view'])
  assert.equal(registered.length, 1)
  const tab = registered[0]
  assert.equal(tab.options.name, 'conversation.view')
  assert.equal(tab.options.id, 'mailbox')
  assert.equal(tab.options.order, 3)
  assert.equal(tab.options.label, '信箱')
  assert.equal(tab.component, exported.__internals.MailboxPage)
})

test('order 3 不与已有序号重复(chat 0 / taskboard 5 / trajectory 10 / stats 40)', async () => {
  const spec = await loadBundle()
  assert.equal([0, 5, 10, 40].includes(spec.factory(() => createReactRuntime().react).__internals.SLOT_ORDER), false)
})

test('没有 slots 服务时 apply 不抛错(宿主早期 / 无 UI 环境)', async () => {
  const spec = await loadBundle()
  const exported = spec.factory(() => createReactRuntime().react)
  assert.doesNotThrow(() => exported.apply({ get: () => undefined }))
})

// ── 纯函数(与宿主同一套口径)─────────────────────────────────────────────

test('页面侧的排序 / 搜索 / 未回复判定与宿主同一个口径', async () => {
  const spec = await loadBundle()
  const helpers = spec.factory(() => createReactRuntime().react).__internals
  const a = thread('m-1-1', '甲', 'open', [{ role: 'user', text: 'nginx 配置', at: 100 }])
  const b = thread('m-2-2', '乙', 'open', [
    { role: 'user', text: '问', at: 200 },
    { role: 'model', text: '答', at: 300 },
  ])
  assert.deepEqual(helpers.orderThreads([a, b]).map((item) => item.id), ['m-2-2', 'm-1-1'])
  assert.equal(helpers.isUnreplied(a), true)
  assert.equal(helpers.isUnreplied(b), false)
  assert.deepEqual(helpers.matchTerms(' Nginx  配置 '), ['nginx', '配置'])
  const found = helpers.filterThreads([a, b], { query: 'nginx', scope: 'all' })
  assert.deepEqual(found.entries.map((entry) => entry.thread.id), ['m-1-1'])
  assert.equal(found.entries[0].snippet, 'nginx 配置')
  const counts = helpers.summarizeThreads([a, b])
  assert.equal(counts.unreplied, 1)
  assert.equal(counts.messages, 3)
})

test('取图地址逐项带上宿主核对的字段', async () => {
  const spec = await loadBundle()
  const helpers = spec.factory(() => createReactRuntime().react).__internals
  const url = helpers.imageUrlOf({ attachmentId: 'sha256:aa', mediaType: 'image/png', bytes: 9, width: 3, height: 4 })
  assert.match(url, /^\/api\/mailbox\/attachment\?/u)
  assert.match(url, /attachmentId=sha256%3Aaa/u)
  assert.match(url, /mediaType=image%2Fpng/u)
  assert.match(url, /bytes=9/u)
  assert.match(url, /width=3/u)
  assert.match(url, /height=4/u)
})

// ── 渲染 ──────────────────────────────────────────────────────────────────

test('空信箱:页头「信箱」+ 计数 + 空态提示 + 「写新串」按钮,详情栏给出引导', async () => {
  const page = await mountPage()
  const text = textOf(page.tree)
  assert.equal(text.includes('信箱'), true)
  assert.equal(text.includes('还没有串'), true)
  assert.equal(text.includes('写新串'), true)
  assert.equal(byAttr(page.tree, 'data-mailbox-empty')[0].props['data-mailbox-empty'], 'none')
  assert.equal(byAttr(page.tree, 'data-mailbox-detail-empty').length, 1)
})

test('列表按最后消息时间从新到旧(老串再追一句就浮顶)', async () => {
  const old = thread('m-1-1', '老串', 'open', [
    { role: 'user', text: 'a', at: 100 },
    { role: 'model', text: 'b', at: 900 },
  ])
  const fresh = thread('m-2-2', '新串', 'open', [{ role: 'user', text: 'c', at: 500 }])
  const page = await mountPage({ threads: [old, fresh] })
  const ids = byAttr(page.tree, 'data-mailbox-thread').map((node) => node.props['data-mailbox-thread'])
  assert.deepEqual(ids, ['m-1-1', 'm-2-2'])
})

test('未回复的串带「待回复」徽标与 data 属性;已结的串带「已结」', async () => {
  const page = await mountPage({
    threads: [
      thread('m-1-1', '等回复', 'open', [{ role: 'user', text: '在吗', at: 200 }]),
      thread('m-2-2', '聊完了', 'closed', [
        { role: 'user', text: '问', at: 100 },
        { role: 'model', text: '答', at: 150 },
      ]),
    ],
  })
  // 默认只看未结,已结的那条要先切到「全部」
  byAttr(page.tree, 'data-mailbox-scope-button')
    .find((node) => node.props['data-mailbox-scope-button'] === 'all').props.onClick()
  page.rerender()
  const rows = byAttr(page.tree, 'data-mailbox-thread')
  const unreplied = rows.find((node) => node.props['data-mailbox-thread'] === 'm-1-1')
  assert.equal(unreplied.props['data-mailbox-thread-unreplied'], '1')
  assert.equal(textOf(unreplied).includes('待回复'), true)
  const closed = rows.find((node) => node.props['data-mailbox-thread'] === 'm-2-2')
  assert.equal(closed.props['data-mailbox-thread-unreplied'], '0')
  assert.equal(textOf(closed).includes('已结'), true)
})

test('点一条串 → 右栏显示主题 / 状态 / 每条消息 / 回复框;已结的给「重新打开」', async () => {
  const page = await mountPage({
    threads: [thread('m-1-1', '部署报 502', 'open', [
      { role: 'user', text: '为什么报 502', at: 1000 },
      { role: 'model', text: '因为网关超时', at: 2000 },
    ])],
  })
  page.click('data-mailbox-thread')
  const detail = one(page.tree, 'data-mailbox-detail')
  assert.equal(detail.props['data-mailbox-detail'], 'm-1-1')
  const text = textOf(detail)
  assert.equal(text.includes('部署报 502'), true)
  assert.equal(text.includes('为什么报 502'), true)
  assert.equal(text.includes('因为网关超时'), true)
  assert.equal(text.includes('发送'), true)
  assert.equal(byAttr(page.tree, 'data-mailbox-close').length, 1)
  assert.equal(byAttr(page.tree, 'data-mailbox-reopen').length, 0)
  // 已回复的串不再显示「待回复」
  assert.equal(text.includes('待回复'), false)
})

test('搜索:主题与消息都参与,命中的消息首行进摘要;没命中有空态文案', async () => {
  const page = await mountPage({
    threads: [
      thread('m-1-1', '配色讨论', 'open', [{ role: 'user', text: '平时用 nginx 吗', at: 100 }]),
      thread('m-2-2', '部署脚本', 'open', [{ role: 'user', text: '别的内容', at: 200 }]),
    ],
  })
  page.type('data-mailbox-search', 'nginx')
  const rows = byAttr(page.tree, 'data-mailbox-thread')
  assert.deepEqual(rows.map((node) => node.props['data-mailbox-thread']), ['m-1-1'])
  assert.equal(textOf(rows[0]).includes('平时用 nginx 吗'), true)

  page.type('data-mailbox-search', '不存在的东西')
  assert.equal(byAttr(page.tree, 'data-mailbox-thread').length, 0)
  assert.equal(one(page.tree, 'data-mailbox-empty').props['data-mailbox-empty'], 'search')
})

test('筛选:默认只看未结,切「全部」把已结的也列出来', async () => {
  const page = await mountPage({
    threads: [
      thread('m-1-1', '未结的', 'open', [{ role: 'user', text: 'a', at: 200 }]),
      thread('m-2-2', '已结的', 'closed', [{ role: 'user', text: 'b', at: 100 }]),
    ],
  })
  assert.deepEqual(byAttr(page.tree, 'data-mailbox-thread').map((node) => node.props['data-mailbox-thread']), ['m-1-1'])
  const all = byAttr(page.tree, 'data-mailbox-scope-button').find((node) => node.props['data-mailbox-scope-button'] === 'all')
  all.props.onClick()
  page.rerender()
  assert.deepEqual(byAttr(page.tree, 'data-mailbox-thread').map((node) => node.props['data-mailbox-thread']), ['m-1-1', 'm-2-2'])
})

test('窄屏单栏:默认只有列表,选中后只有详情并带「‹ 返回」', async () => {
  const page = await mountPage({
    narrow: true,
    threads: [thread('m-1-1', '甲', 'open', [{ role: 'user', text: 'x', at: 100 }])],
  })
  assert.equal(byAttr(page.tree, 'data-mailbox-list-pane').length, 1)
  assert.equal(byAttr(page.tree, 'data-mailbox-detail').length, 0)
  page.click('data-mailbox-thread')
  assert.equal(byAttr(page.tree, 'data-mailbox-list-pane').length, 0)
  assert.equal(byAttr(page.tree, 'data-mailbox-detail').length, 1)
  page.click('data-mailbox-back')
  assert.equal(byAttr(page.tree, 'data-mailbox-list-pane').length, 1)
  assert.equal(byAttr(page.tree, 'data-mailbox-detail').length, 0)
})

// ── 写:新串 / 回复(输入完整转发)────────────────────────────────────────

test('写新串:输入正文 → 发到信箱 → 请求体带完整原文(sessionId + op + text)', async () => {
  const body = '第一行保留换行\n' + '很长的内容'.repeat(200) + '\n最后一行'
  const page = await mountPage()
  page.click('data-mailbox-new')
  page.type('data-mailbox-form-text', body)
  page.click('data-mailbox-form-send')
  await new Promise((resolve) => setTimeout(resolve, 0))
  page.rerender()

  const write = page.fetchLog.calls.find((call) => call.url === '/api/mailbox/write')
  assert.ok(write !== undefined, '没有发写请求')
  const payload = JSON.parse(String(write.body))
  assert.equal(payload.sessionId, 's-1')
  assert.equal(payload.op, 'create-thread')
  assert.equal(payload.text, body, '正文被截断或改写了')
  assert.equal(write.headers['x-mailbox-client'], 'page', '必须带页面标记头')
  // 发完立刻看到那一条(乐观回执),并给出送达提示
  assert.equal(byAttr(page.tree, 'data-mailbox-thread').length, 1)
  assert.equal(textOf(one(page.tree, 'data-mailbox-flash')).includes('主会话收到了'), true)
})

test('写新串:主题可选;正文为空时不发请求,直接给提示', async () => {
  const page = await mountPage()
  page.click('data-mailbox-new')
  page.click('data-mailbox-form-send')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(page.fetchLog.calls.length, 0)
  assert.equal(textOf(one(page.tree, 'data-mailbox-error')).includes('正文是空的'), true)
})

test('回复:选中串 → 输入 → 发送,请求体带 threadId + op:append-message', async () => {
  const page = await mountPage({
    threads: [thread('m-1-1', '部署报 502', 'open', [{ role: 'user', text: '为什么', at: 100 }])],
  })
  page.click('data-mailbox-thread')
  page.type('data-mailbox-reply-input', '因为网关超时')
  page.click('data-mailbox-reply-send')
  await new Promise((resolve) => setTimeout(resolve, 0))
  page.rerender()
  const write = page.fetchLog.calls.find((call) => call.url === '/api/mailbox/write')
  assert.ok(write !== undefined)
  const payload = JSON.parse(String(write.body))
  assert.equal(payload.op, 'append-message')
  assert.equal(payload.threadId, 'm-1-1')
  assert.equal(payload.text, '因为网关超时')
  // 回复草稿要清掉(发出去的内容不该残留)
  assert.equal(page.store.has('dsh.mailbox.reply:s-1:m-1-1'), false)
})

test('回复框草稿按会话 + 串存在本地,切回来还在;新串草稿也会存', async () => {
  const page = await mountPage({
    threads: [thread('m-1-1', '甲', 'open', [{ role: 'user', text: 'x', at: 100 }])],
  })
  page.click('data-mailbox-thread')
  page.type('data-mailbox-reply-input', '写到一半')
  assert.equal(page.store.get('dsh.mailbox.reply:s-1:m-1-1'), '写到一半')

  page.click('data-mailbox-new')
  page.type('data-mailbox-form-text', '新串草稿')
  const saved = JSON.parse(page.store.get('dsh.mailbox.draft:s-1'))
  assert.equal(saved.text, '新串草稿')
})

test('粘贴图片:事件里的图片被收进表单,发送时先传图再把引用放进请求体', async () => {
  const page = await mountPage()
  page.click('data-mailbox-new')
  const formText = one(page.tree, 'data-mailbox-form-text')
  const file = { type: 'image/png', size: 1024, name: 'shot.png' }
  formText.props.onPaste({
    clipboardData: {
      items: [
        { kind: 'file', type: 'image/png', getAsFile: () => file },
        { kind: 'string', type: 'text/plain' },
      ],
    },
    preventDefault() {},
  })
  page.rerender()
  assert.equal(byAttr(page.tree, 'data-mailbox-pending-images').length, 1)

  page.type('data-mailbox-form-text', '看图')
  page.click('data-mailbox-form-send')
  await new Promise((resolve) => setTimeout(resolve, 0))
  page.rerender()
  const upload = page.fetchLog.calls.find((call) => call.url.startsWith('/api/mailbox/attachment?'))
  assert.ok(upload !== undefined, '没有传图')
  assert.equal(upload.headers['x-mailbox-client'], 'page')
  const write = page.fetchLog.calls.find((call) => call.url === '/api/mailbox/write')
  const payload = JSON.parse(String(write.body))
  assert.equal(Array.isArray(payload.images), true)
  assert.equal(payload.images.length, 1)
  assert.match(payload.images[0].attachmentId, /^sha256:/u)
})

test('粘贴纯文本不拦默认行为(只挑图片项)', async () => {
  const page = await mountPage()
  page.click('data-mailbox-new')
  let prevented = false
  one(page.tree, 'data-mailbox-form-text').props.onPaste({
    clipboardData: { items: [{ kind: 'string', type: 'text/plain' }] },
    preventDefault() { prevented = true },
  })
  assert.equal(prevented, false)
})

// ── 灯箱 ──────────────────────────────────────────────────────────────────

test('点消息里的缩略图开站内灯箱,Esc 关闭,能左右翻', async () => {
  const image = { attachmentId: 'sha256:' + 'a'.repeat(64), mediaType: 'image/png', bytes: 10, width: 8, height: 6, name: 'a.png' }
  const second = { ...image, attachmentId: 'sha256:' + 'b'.repeat(64), name: 'b.png' }
  const page = await mountPage({
    threads: [thread('m-1-1', '带图', 'open', [{ role: 'user', text: '看图', at: 100, images: [image, second] }])],
  })
  page.click('data-mailbox-thread')
  assert.equal(byAttr(page.tree, 'data-mailbox-thumb').length, 2)
  page.click('data-mailbox-thumb', 0)
  const box = one(page.tree, 'data-mailbox-lightbox')
  assert.equal(box.props['data-lightbox-index'], '0')
  assert.equal(textOf(box).includes('1 / 2'), true)

  page.click('data-lightbox-next')
  assert.equal(one(page.tree, 'data-mailbox-lightbox').props['data-lightbox-index'], '1')
  page.click('data-lightbox-prev')
  assert.equal(one(page.tree, 'data-mailbox-lightbox').props['data-lightbox-index'], '0')

  one(page.tree, 'data-mailbox-lightbox').props.onKeyDown({ key: 'Escape', preventDefault() {} })
  page.rerender()
  assert.equal(byAttr(page.tree, 'data-mailbox-lightbox').length, 0)
})

// ── 颜色 / 对比度(2026-12-09「写新串」白底白字回归) ───────────────────────

/**
 * 把一条内联样式值拆成"主题令牌名 + 兜底值"。
 * @param {unknown} value 形如 'var(--dsw-alias-x, #fff)' 的样式值。
 * @returns {{token: string|null, fallback: string|null}} 令牌名与兜底值;不是 var() 时两者都是 null。
 */
function readToken(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text.startsWith('var(') || !text.endsWith(')')) return { token: null, fallback: null }
  const inner = text.slice(4, -1)
  const comma = inner.indexOf(',')
  const token = (comma < 0 ? inner : inner.slice(0, comma)).trim()
  if (!/^--[a-z0-9-]+$/u.test(token)) return { token: null, fallback: null }
  const fallback = comma < 0 ? '' : inner.slice(comma + 1).trim()
  return { token, fallback: fallback === '' ? null : fallback }
}

/**
 * 解析 CSS 颜色(#rgb / #rrggbb / rgba(r,g,b,a) / white / black / transparent)。
 * @param {string} value 颜色字面量。
 * @returns {{r: number, g: number, b: number, a: number}} 0-255 的分量 + 0-1 的透明度。
 */
function parseColor(value) {
  const text = String(value).trim().toLowerCase()
  if (text === 'white') return { r: 255, g: 255, b: 255, a: 1 }
  if (text === 'black') return { r: 0, g: 0, b: 0, a: 1 }
  if (text === 'transparent') return { r: 0, g: 0, b: 0, a: 0 }
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/u.exec(text)
  if (hex !== null) {
    const digits = hex[1].length === 3 ? hex[1].split('').map((c) => c + c).join('') : hex[1]
    return {
      r: parseInt(digits.slice(0, 2), 16),
      g: parseInt(digits.slice(2, 4), 16),
      b: parseInt(digits.slice(4, 6), 16),
      a: 1,
    }
  }
  const rgba = /^rgba?\(([^)]+)\)$/u.exec(text)
  assert.ok(rgba !== null, '看不懂的颜色字面量: ' + text)
  const parts = rgba[1].split(',').map((part) => Number(part.trim()))
  return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 }
}

/**
 * 把半透明前景压到不透明底色上(alpha 合成)。
 * @param {string} top 上层颜色(可带透明度)。
 * @param {string} bottom 下层不透明颜色。
 * @returns {string} 合成后的 #rrggbb。
 */
function over(top, bottom) {
  const t = parseColor(top)
  const b = parseColor(bottom)
  const mix = (a, c) => Math.round(a * t.a + c * (1 - t.a))
  const hex = (n) => n.toString(16).padStart(2, '0')
  return '#' + hex(mix(t.r, b.r)) + hex(mix(t.g, b.g)) + hex(mix(t.b, b.b))
}

/**
 * WCAG 2.x 相对亮度。
 * @param {string} value 不透明颜色。
 * @returns {number} 0-1 的相对亮度。
 */
function luminance(value) {
  const { r, g, b } = parseColor(value)
  const channel = (raw) => {
    const v = raw / 255
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

/**
 * WCAG 2.x 对比度(前景不透明;带透明度就先自己 over() 合成)。
 * @param {string} fore 文字色。
 * @param {string} back 底色。
 * @returns {number} 1-21 的对比度。
 */
function contrastRatio(fore, back) {
  const a = luminance(fore)
  const b = luminance(back)
  const light = Math.max(a, b)
  const dark = Math.min(a, b)
  return (light + 0.05) / (dark + 0.05)
}

/** 取一份导出对象里的样式表与令牌表(不渲染,纯读)。 */
async function loadStyles() {
  const spec = await loadBundle()
  const runtime = createReactRuntime()
  const exported = spec.factory(() => runtime.react)
  return exported.__internals
}

test('「写新串」主按钮:底色与文字色成对(同一主题下不可能是同一个颜色)', async () => {
  const page = await mountPage()
  const button = one(page.tree, 'data-mailbox-new')
  const style = button.props.style
  const background = readToken(style.background)
  const color = readToken(style.color)

  // ① 两条声明本身不同
  assert.notEqual(style.background, style.color)

  // ② 底色是"淡底"、文字是"主文字色"(照任务板 S.primary 的同一对令牌)
  assert.equal(background.token, '--dsw-alias-bg-tertiary')
  assert.equal(color.token, '--dsw-alias-label-primary')

  // ③ 兜底值也得成对:半透明中性灰底 + 深字,不是两个白
  assert.equal(background.fallback, 'rgba(127,127,127,0.12)')
  assert.equal(color.fallback, '#1f1f1f')

  // ④ 展开「收起」态(另一个按钮样式)同样不许写死颜色
  page.click('data-mailbox-new')
  const collapse = one(page.tree, 'data-mailbox-new')
  assert.equal(collapse.props.style.background, 'transparent')
  assert.equal(readToken(collapse.props.style.color).token, '--dsw-alias-label-primary')
})

test('全页控件:凡是给了令牌底色的,文字色必须与它成对;墨色不许当底色', async () => {
  const { styles, tokens } = await loadStyles()

  // 允许的"底色令牌 → 文字令牌"配对:两个令牌随主题一起翻转,同一主题下必然不同色
  const SAFE_PAIRS = [
    ['--dsw-alias-bg-tertiary', '--dsw-alias-label-primary'],
    ['--dsw-alias-bg-secondary', '--dsw-alias-label-primary'],
    ['--dsw-alias-button-primary-fill', '--dsw-alias-label-primary-foreground'],
    // 2026-12-13:代码块底色。宿主对话页的代码块用的就是这一对(markdown-code-block 底 + 主文字色),
    // 兜底值也是 TOKENS.surface(半透明中性灰),不写死颜色。
    ['--dsw-alias-markdown-code-block', '--dsw-alias-label-primary'],
    // 2026-12-17:「引用文本」浮层胶囊的底色用宿主浮层按钮的成对令牌(与 btw 的选区条同一套):
    // 常态是 floating-fill,悬停 / 聚焦是 floating-hover;文字都是主文字色(热态靠继承根节点的 label-primary),
    // 亮色浅底深字 / 暗色深底浅字,不写死颜色。
    ['--dsw-alias-button-floating-fill', '--dsw-alias-label-primary'],
    ['--dsw-alias-button-floating-hover', '--dsw-alias-label-primary'],
  ]

  // --dsw-alias-brand-primary 是**品牌墨色**(暗色主题下 #f9fafb),不是填充色 —— 改前的 bug 就是拿它当底色
  assert.equal('accent' in tokens, false, 'TOKENS 不该再有 accent:brand-primary 不能当底色')
  for (const [name, style] of Object.entries(styles)) {
    assert.equal(
      String(style.background ?? '').includes('--dsw-alias-brand-primary'),
      false,
      name + ' 把墨色当底色了',
    )
    assert.equal(
      String(style.color ?? '').includes('--dsw-alias-brand-primary'),
      false,
      name + ' 把墨色当文字色了(它只是"品牌"名义,语义上是墨)',
    )
  }

  // 根节点给的文字色就是"主文字色":没显式写 color 的样式靠它继承
  const rootColor = readToken(styles.root.color).token
  assert.equal(rootColor, '--dsw-alias-label-primary')

  const seen = []
  for (const [name, style] of Object.entries(styles)) {
    const background = readToken(style.background)
    if (background.token === null) continue
    const color = readToken(style.color).token ?? rootColor
    assert.notEqual(background.token, color, name + ' 的底色与文字色是同一个令牌')
    assert.equal(
      SAFE_PAIRS.some(([fill, ink]) => fill === background.token && ink === color),
      true,
      name + ' 的配色不在配对表里: ' + background.token + ' / ' + color,
    )
    seen.push(name)
  }
  for (const name of ['buttonPrimary', 'scopeButtonActive', 'listRowActive', 'form', 'messageModel']) {
    assert.equal(seen.includes(name), true, '扫描没覆盖到 ' + name)
  }
})

test('主按钮配色在亮色 / 暗色主题下都过 WCAG AA(改前那对只有 1.05:1)', async () => {
  const { styles } = await loadStyles()
  const fill = readToken(styles.buttonPrimary.background).fallback

  // 亮色主题:--dsw-alias-bg-base = #fff,--dsw-alias-label-primary = #0f1115
  const light = contrastRatio(over(fill, '#ffffff'), '#0f1115')
  // 暗色主题:--dsw-alias-bg-base = #151517,--dsw-alias-label-primary = #f9fafb
  const dark = contrastRatio(over(fill, '#151517'), '#f9fafb')
  assert.ok(light >= 4.5, '亮色主题对比度只有 ' + light.toFixed(2) + ':1')
  assert.ok(dark >= 4.5, '暗色主题对比度只有 ' + dark.toFixed(2) + ':1')

  // 改前的写法:底色 --dsw-alias-brand-primary(暗色主题 = #f9fafb)+ 写死的 #fff
  assert.ok(
    contrastRatio('#f9fafb', '#ffffff') < 1.5,
    '改前那对本来就该被判成不可读(白底白字)',
  )
})

test('筛选按钮 / 搜索框 / 禁用态:文字都取主题文字色,不写死颜色', async () => {
  const page = await mountPage()
  const scopes = byAttr(page.tree, 'data-mailbox-scope-button')
  assert.deepEqual(scopes.map((node) => node.props['data-mailbox-scope-button']), ['open', 'all', 'closed'])
  for (const node of scopes) {
    const token = readToken(node.props.style.color).token
    assert.ok(
      token === '--dsw-alias-label-secondary' || token === '--dsw-alias-label-primary',
      '筛选按钮文字色不是主题文字令牌: ' + String(node.props.style.color),
    )
    // 未选中是透明底,选中是淡底 —— 两种都不能写死白色
    assert.equal(String(node.props.style.background).includes('#fff'), false)
  }

  const input = one(page.tree, 'data-mailbox-search')
  assert.equal(input.props.style.background, 'transparent')
  assert.equal(readToken(input.props.style.color).token, '--dsw-alias-label-primary')

  // 输入框(新串表单里的主题框 / 正文框)同样走透明底 + 主文字色:底色由页面给,文字随主题
  const primaryFill = one(page.tree, 'data-mailbox-new').props.style.background
  page.click('data-mailbox-new')
  for (const attr of ['data-mailbox-form-subject', 'data-mailbox-form-text']) {
    const field = one(page.tree, attr)
    assert.equal(field.props.style.background, 'transparent', attr + ' 不该自己铺底色')
    assert.equal(readToken(field.props.style.color).token, '--dsw-alias-label-primary', attr + ' 的文字色不是主题令牌')
  }
  // 表单里的「发到信箱」与页头主按钮同一套样式
  const send = one(page.tree, 'data-mailbox-form-send')
  assert.equal(send.props.style.background, primaryFill)
})

test('主按钮几何没变:padding / 边框 / 行高与改前一致(高度与位置不动)', async () => {
  const { styles } = await loadStyles()
  const style = styles.buttonPrimary
  assert.equal(style.padding, '5px 12px')
  assert.match(style.border, /^1px solid /u)
  assert.equal(style.lineHeight, '18px')
  assert.equal(style.borderRadius, '6px')
  // 与普通按钮的边框宽度一致 ⇒ 换样式(写新串 ↔ 收起)时不会跳动
  assert.equal(style.border.slice(0, 7), styles.button.border.slice(0, 7))
})

// ── 描边(2026-12-09 用户:「给模型的回复的卡片加一圈灰白色的描边」) ──────────

/**
 * 宿主主题里 `--dsw-alias-border-l4` 的实际取值。
 * 出处:宿主 Web 主题 CSS 里 `--dsw-alias-border-l1..l4` 的亮 / 暗两套定义
 * (亮色 rgba(0,0,0,0.04/0.1/0.12/0.16),暗色 rgba(255,255,255,0.06/0.12/0.16/0.2))。
 * 这里是 l4 —— 灰白、两套主题下都看得见又不刺眼的那一档。
 */
const HOST_BORDER_L4 = {
  light: 'rgba(0,0,0,0.16)',
  dark: 'rgba(255,255,255,0.20)',
}

/** 从 '1px solid var(--x, y)' 里取出颜色部分。 */
function colorOfBorder(value) {
  const text = String(value ?? '')
  assert.match(text, /^1px solid /u, '边框必须是 1px solid: ' + text)
  return text.slice('1px solid '.length).trim()
}

test('模型回复的卡片有 1px 灰白描边,用户自己的消息没有描边;两张卡片的盒子尺寸一致', async () => {
  const page = await mountPage({
    threads: [thread('m-1-1', '甲', 'open', [
      { role: 'user', text: '我:这条该没有描边', at: 100 },
      { role: 'model', text: '主会话:这条该有描边', at: 200 },
    ])],
  })
  page.click('data-mailbox-thread')

  const cards = byAttr(page.tree, 'data-mailbox-message-role')
  assert.deepEqual(cards.map((node) => node.props['data-mailbox-message-role']), ['user', 'model'])
  const [userCard, modelCard] = cards

  // 用户自己的消息:边框盒在(1px),但颜色透明 —— 看不见线,也就没有描边
  assert.equal(colorOfBorder(userCard.props.style.border), 'transparent', '用户消息不该有描边')
  assert.equal(userCard.props.style.borderColor, undefined, '用户消息不该单独给边框色')

  // 模型回复:1px 灰白令牌描边
  assert.equal(readToken(colorOfBorder(modelCard.props.style.border)).token, '--dsw-alias-border-l4')

  // 几何:边框宽度 / 内边距 / 圆角都一致 ⇒ 加描边不会让卡片变胖或位移
  for (const card of [userCard, modelCard]) {
    assert.equal(card.props.style.padding, '8px 10px')
    assert.equal(card.props.style.borderRadius, '8px')
    assert.equal(card.props.style.boxSizing, undefined, '不额外改盒模型:宽度仍由父级 flex 决定')
  }
  assert.equal(modelCard.props.style.padding, userCard.props.style.padding, '两张卡片内边距一致')
  assert.equal(modelCard.props.style.borderRadius, userCard.props.style.borderRadius, '圆角与用户卡片一致')
})

test('描边色在两套主题下都是灰白,且与卡片底色不同(不再撞成一片)', async () => {
  const { styles, tokens } = await loadStyles()
  const border = readToken(colorOfBorder(styles.messageModel.border))
  assert.equal(border.token, '--dsw-alias-border-l4', '描边要用专给边框的令牌')
  assert.equal(String(styles.messageModel.border).includes('--dsw-alias-brand-primary'), false, '不许用品牌墨色当描边')
  assert.equal(border.fallback, 'rgba(127,127,127,0.35)', '兜底是中性的半透明灰,不是纯白')

  const background = readToken(styles.messageModel.background)
  assert.equal(background.token, '--dsw-alias-bg-secondary')
  // --dsw-alias-bg-secondary 在宿主主题里同样没有(旧名),页面实际吃的是兜底淡灰
  const backgroundFill = background.fallback

  const canvas = { light: '#ffffff', dark: '#151517' }
  const seen = {}
  for (const [theme, tokenValue] of Object.entries(HOST_BORDER_L4)) {
    const cardBg = over(backgroundFill, canvas[theme])
    const line = over(tokenValue, cardBg)
    seen[theme] = { cardBg, line }

    // ① 描边 ≠ 卡片底色(白底白字那种撞色在这里会被挡住)
    assert.notEqual(line, cardBg, theme + ' 主题:描边和卡片底色撞成同一个颜色')
    // ② 是灰白:三个通道几乎等值(中性),且既不是纯白也不是纯黑
    const rgb = parseColor(line)
    const spread = Math.max(rgb.r, rgb.g, rgb.b) - Math.min(rgb.r, rgb.g, rgb.b)
    assert.ok(spread <= 6, theme + ' 主题:描边不是中性灰白(通道差 ' + spread + ')')
    assert.notEqual(line, '#ffffff', theme + ' 主题:描边是纯白')
    assert.notEqual(line, '#000000', theme + ' 主题:描边是纯黑')
    // ③ 看得见但不刺眼:和底的对比度落在 1.15 - 3 之间(纯白/纯黑会 > 4)
    const ratio = contrastRatio(line, cardBg)
    assert.ok(ratio >= 1.15, theme + ' 主题:描边太淡(对比度 ' + ratio.toFixed(2) + ':1)')
    assert.ok(ratio <= 3, theme + ' 主题:描边太扎眼(对比度 ' + ratio.toFixed(2) + ':1)')
  }
  // 亮暗两套确实不是同一个合成色(随主题翻转,不是写死一个值)
  assert.notEqual(seen.light.line, seen.dark.line)
  assert.equal(tokens.cardBorder, 'var(--dsw-alias-border-l4, rgba(127,127,127,0.35))')
})

test('卡片几何没变:描边前后内边距 / 圆角 / 行高一致,边框宽度齐平(加描边不会让卡片长高)', async () => {
  const { styles } = await loadStyles()
  assert.equal(styles.message.padding, '8px 10px')
  assert.equal(styles.message.borderRadius, '8px')
  assert.equal(styles.messageModel.padding, undefined, '尺寸类属性只在 message 上定义一次,避免两边打架')
  assert.equal(styles.messageModel.borderRadius, undefined)

  // 两张卡片的边框宽度都是 1px ⇒ content box 到 border box 的增量相同 ⇒ 高度/宽度都不变
  const widthOf = (value) => Number(/^(\d+(?:\.\d+)?)px solid /u.exec(String(value))?.[1] ?? NaN)
  assert.equal(widthOf(styles.message.border), 1)
  assert.equal(widthOf(styles.messageModel.border), 1)
  assert.equal(styles.messages.gap, '10px', '卡片间距没动')
})

// ── 包清单 / 组合包 ───────────────────────────────────────────────────────

test('package.json 把宿主半身的文件也列进 files(否则 pnpm 不安装,宿主 import 直接 ERR_MODULE_NOT_FOUND)', async () => {
  const manifest = JSON.parse(readFileSync(join(HERE, '..', 'package.json'), 'utf8'))
  assert.equal(manifest.name, 'dsh-client-ui-mailbox-page')
  assert.equal(manifest.type, 'module')
  assert.equal(manifest.main, 'lib/index.js')
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.deepEqual(manifest.dsh.client.inject, ['@deepseek-ai/dsh-client-runtime'])
  assert.equal(manifest.exports['./client'].default, './lib/client.js')
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  for (const file of ['lib/index.js', 'lib/plugin.js', 'lib/mailbox.js', 'lib/projection.js', 'lib/client.js', 'cordis.patch.yml']) {
    assert.equal(manifest.files.includes(file), true, 'files 缺 ' + file)
  }
})

test('组合包 patch:插入且只插入一行 id mailbox-page', async () => {
  const text = readFileSync(join(HERE, '..', 'cordis.patch.yml'), 'utf8')
  assert.equal(text.includes('- insert:'), true)
  assert.equal(text.includes('    - id: mailbox-page'), true)
  assert.equal(text.includes("name: 'dsh-client-ui-mailbox-page'"), true)
  assert.equal(text.split(/\r?\n/u).filter((line) => /^- insert:$/u.test(line)).length, 1)
})

test('宿主入口 lib/index.js 是双半身入口:导出 apply/inject/name,且把缓存键透传给下层', async () => {
  const source = readFileSync(join(HERE, '..', 'lib', 'index.js'), 'utf8')
  assert.equal(source.includes('export async function apply'), true)
  assert.equal(source.includes("const CACHE_QUERY = new URL(import.meta.url).search"), true)
  assert.equal(source.includes('PLUGIN_MODULE_HREF'), true)
  const host = await import(new URL('../lib/index.js', import.meta.url).href)
  assert.equal(typeof host.apply, 'function')
  assert.equal(host.name, 'mailbox')
  assert.deepEqual(host.inject, [])
})

// ── 2026-12-09(用户:「改信箱和任务板的界面,隐藏底部输入框;切换到别的页时保留已输入文本和粘贴的图片」) ──

test('隐藏输入框:注册时注入只作用于本页的样式,display:none 关掉外壳 composer seat(不卸载)', async () => {
  const spec = await loadBundle()
  const exported = spec.factory(() => createReactRuntime().react)
  const internals = exported.__internals
  const added = []
  const previous = globalThis.document
  globalThis.document = {
    activeElement: null,
    head: { appendChild(node) { added.push(node) } },
    getElementById: (id) => added.find((node) => node.id === id) ?? null,
    createElement: (tag) => ({ tag, id: '', textContent: '' }),
  }
  try {
    const slots = { inject(name, callback) { callback() }, register() { return () => {} } }
    exported.apply({ get: (name) => (name === 'slots' ? slots : undefined) })
    const style = added.find((node) => node.id === internals.COMPOSER_HIDE_STYLE_ID)
    assert.ok(style, '注入了隐藏外壳输入框的样式')
    assert.equal(style.textContent, internals.COMPOSER_HIDE_CSS)
    assert.match(style.textContent, /\[data-conversation-content\]:has\(\[data-mailbox-page\]\) \[data-composer-seat\]/)
    assert.match(style.textContent, /display:none!important/, '只隐藏(不卸载):外壳输入框里的草稿才留得住')
    assert.equal(/content-visibility|visibility|:empty/.test(style.textContent), false)
    // 幂等
    exported.apply({ get: (name) => (name === 'slots' ? slots : undefined) })
    assert.equal(added.filter((node) => node.id === internals.COMPOSER_HIDE_STYLE_ID).length, 1)
  } finally {
    if (previous === undefined) delete globalThis.document
    else globalThis.document = previous
  }
})

test('草稿图片(新串):切页签(组件卸载再挂载)回来,已贴的图还在;换会话不串', async () => {
  const file = { type: 'image/png', size: 2048, name: 'shot.png' }
  const paste = {
    clipboardData: { items: [{ kind: 'file', type: 'image/png', getAsFile: () => file }] },
    preventDefault() {},
  }
  const first = await mountPage({ sessionId: 's-88' })
  first.click('data-mailbox-new')
  one(first.tree, 'data-mailbox-form-text').props.onPaste(paste)
  first.rerender()
  assert.equal(byAttr(first.tree, 'data-mailbox-pending-images').length, 1)

  // 切到别的页签 = 本页组件卸载再挂载(localStorage 保留文字;图片靠模块级草稿缓存)
  const second = await first.remount()
  assert.equal(byAttr(second.tree, 'data-mailbox-pending-images').length, 1, '回来还是那张图')
  assert.equal(byAttr(second.tree, 'data-mailbox-form-text').length, 1, '只有图片时表单也自动展开')

  // 换会话:同一个模块实例,但桶键按会话隔离 ⇒ 不串
  const other = await first.remount()
  other.props.sessionId = 's-99'
  other.rerender()
  assert.equal(byAttr(other.tree, 'data-mailbox-pending-images').length, 0, '换会话不串')
})

test('草稿图片(回复):按会话 + 串分桶 —— 切页签回来还在,换串不会跟着跑过去', async () => {
  const threads = [
    thread('m-1-1', '甲', 'open', [{ role: 'user', text: 'x', at: 200 }]),
    thread('m-2-2', '乙', 'open', [{ role: 'user', text: 'y', at: 100 }]),
  ]
  const file = { type: 'image/png', size: 512, name: 'reply.png' }
  const paste = {
    clipboardData: { items: [{ kind: 'file', type: 'image/png', getAsFile: () => file }] },
    preventDefault() {},
  }
  const first = await mountPage({ sessionId: 's-1', threads })
  first.click('data-mailbox-thread', 0)
  one(first.tree, 'data-mailbox-reply-input').props.onPaste(paste)
  first.rerender()
  assert.equal(byAttr(first.tree, 'data-mailbox-pending-images').length, 1)
  // 换串:不该把上一串贴的图带过去
  first.click('data-mailbox-thread', 1)
  assert.equal(byAttr(first.tree, 'data-mailbox-pending-images').length, 0, '换串不串图')

  const second = await first.remount()
  second.click('data-mailbox-thread', 0)
  assert.equal(byAttr(second.tree, 'data-mailbox-pending-images').length, 1, '切页签回来,原来那条串的图还在')
  second.click('data-mailbox-thread', 1)
  assert.equal(byAttr(second.tree, 'data-mailbox-pending-images').length, 0)
})

// ── 2026-12-09(用户:「右上角那些挪到左边,左边作为目录栏,右边全留给正文;输入框和发送放底部一行,新增展开按钮」)──

/** 在某个子树里找带某属性的元素。 */
function inside(node, attr) {
  return findAll(node, (item) => item.props && item.props[attr] !== undefined)
}

test('布局①:左栏=目录栏(标题+计数、搜索、三档筛选、写新串、串列表),右栏只剩正文', async () => {
  const page = await mountPage({
    threads: [thread('m-1-1', '甲', 'open', [{ role: 'user', text: 'x', at: 100 }])],
  })
  page.click('data-mailbox-thread')
  const listPane = one(page.tree, 'data-mailbox-list-pane')
  for (const attr of ['data-mailbox-counts', 'data-mailbox-search', 'data-mailbox-new', 'data-mailbox-list']) {
    assert.equal(inside(listPane, attr).length, 1, '左栏要有 ' + attr)
  }
  assert.deepEqual(
    byAttr(listPane, 'data-mailbox-scope-button').map((node) => node.props['data-mailbox-scope-button']),
    ['open', 'all', 'closed'],
    '左栏要有三档筛选',
  )
  // 左栏内部顺序:标题+计数 → 搜索 → 筛选 → 写新串 → 列表
  const header = one(listPane, 'data-mailbox-header')
  const order = inside(header, 'data-mailbox-header').length // 占位,避免 lint 抱怨未使用
  assert.equal(order, 1)
  const headerAttrs = []
  const collect = (node) => {
    const attrs = ['data-mailbox-search', 'data-mailbox-scope-button', 'data-mailbox-new']
    for (const attr of attrs) if (findAll(node, (item) => item.props && item.props[attr] !== undefined && item !== node).length > 0 && !headerAttrs.includes(attr)) headerAttrs.push(attr)
  }
  collect(header)
  assert.deepEqual(headerAttrs, ['data-mailbox-search', 'data-mailbox-scope-button', 'data-mailbox-new'], '目录栏内顺序:搜索 → 筛选 → 写新串')

  const detailPane = one(page.tree, 'data-mailbox-detail-pane')
  for (const attr of ['data-mailbox-counts', 'data-mailbox-search', 'data-mailbox-scope-button', 'data-mailbox-new', 'data-mailbox-list']) {
    assert.equal(inside(detailPane, attr).length, 0, '右栏不该再有 ' + attr)
  }
  // 右栏该有的:串标题 / 标为已结 / 消息区 / 底部输入行
  assert.equal(byAttr(detailPane, 'data-mailbox-close').length, 1)
  assert.equal(byAttr(detailPane, 'data-mailbox-messages').length, 1)
  assert.equal(byAttr(detailPane, 'data-mailbox-composer').length, 1)
})

test('布局②:右栏底部一行的顺序是「输入框、展开、发送」', async () => {
  const page = await mountPage({
    threads: [thread('m-1-1', '甲', 'open', [{ role: 'user', text: 'x', at: 100 }])],
  })
  page.click('data-mailbox-thread')
  const composer = one(page.tree, 'data-mailbox-composer')
  const row = composer.children.find((node) => node.props && node.props.key === 'row')
  assert.ok(row, '底部有一行')
  const kinds = row.children
    .filter((node) => node && node.props)
    .map((node) => (node.props['data-mailbox-reply-input'] !== undefined ? 'input'
      : node.props['data-mailbox-reply-expand'] !== undefined ? 'expand'
        : node.props['data-mailbox-reply-send'] !== undefined ? 'send' : 'other'))
    .filter((kind) => kind !== 'other')
  assert.deepEqual(kinds, ['input', 'expand', 'send'], '顺序必须是 输入框 → 展开 → 发送')
})

test('布局③:点「展开」输入框铺满右栏(消息区压到 0),再点收起;文字与图片都还在', async () => {
  const page = await mountPage({
    threads: [thread('m-1-1', '甲', 'open', [{ role: 'user', text: 'x', at: 100 }])],
  })
  page.click('data-mailbox-thread')
  const field = () => one(page.tree, 'data-mailbox-reply-input')
  const composer = () => one(page.tree, 'data-mailbox-composer')
  const collapsedRows = field().props.rows
  const collapsedHeight = field().props.style.height

  page.type('data-mailbox-reply-input', '展开前写的内容')
  const file = { type: 'image/png', size: 256, name: 'hold.png' }
  one(page.tree, 'data-mailbox-reply-input').props.onPaste({
    clipboardData: { items: [{ kind: 'file', type: 'image/png', getAsFile: () => file }] },
    preventDefault() {},
  })
  page.rerender()
  assert.equal(byAttr(page.tree, 'data-mailbox-pending-images').length, 1)

  page.click('data-mailbox-reply-expand')
  assert.equal(composer().props['data-mailbox-reply-expanded'], '1')
  // 右栏整块交给编辑器:消息区压到 0(不卸载),composer 吃掉剩下的高度
  assert.equal(one(page.tree, 'data-mailbox-messages').props['data-mailbox-messages-compressed'], '1', '消息列表被压缩')
  assert.equal(one(page.tree, 'data-mailbox-messages').props.style.maxHeight, '0px', '消息区压到 0 高')
  assert.equal(composer().props.style.flex, '1 1 auto', 'composer 吃掉右栏剩余高度')
  assert.equal(field().props.style.flex, '1 1 auto', '输入框再吃掉 composer 的高度')
  assert.equal(field().props.style.minHeight, 0, '输入框不再有固定最小高,跟着父级长')
  const expandedRows = field().props.rows
  assert.ok(expandedRows > collapsedRows * 3, '展开后行数要超过 3 倍(' + collapsedRows + ' → ' + expandedRows + ')')
  // 内容与图片不会因为展开而丢
  assert.equal(field().props.value, '展开前写的内容')
  assert.equal(byAttr(page.tree, 'data-mailbox-pending-images').length, 1, '已贴的图还在')
  // 「收起」「发送」在底部那一行(composer 的最后一个子节点),位置固定
  const kids = composer().children.filter((node) => node !== null && node !== undefined)
  const last = kids[kids.length - 1]
  assert.equal(last.props.key, 'footer', '底部那一行在最下面')
  assert.deepEqual(
    last.children.filter((node) => node !== null && node !== undefined).map((node) => node.props.key),
    ['hint', 'spacer', 'collapse', 'create-task', 'send'],
  )

  page.click('data-mailbox-reply-collapse')
  assert.equal(composer().props['data-mailbox-reply-expanded'], '0')
  assert.equal(one(page.tree, 'data-mailbox-messages').props['data-mailbox-messages-compressed'], '0', '消息区恢复')
  assert.equal(field().props.rows, collapsedRows, '收回到原来的行数')
  assert.equal(field().props.style.height, collapsedHeight, '收回到原来的高度')
  assert.equal(field().props.value, '展开前写的内容')
  assert.equal(byAttr(page.tree, 'data-mailbox-pending-images').length, 1)
})
test('布局④:换一条串自动收起展开态(不把上一条的展开带过去)', async () => {
  const page = await mountPage({
    threads: [
      thread('m-1-1', '甲', 'open', [{ role: 'user', text: 'x', at: 200 }]),
      thread('m-2-2', '乙', 'open', [{ role: 'user', text: 'y', at: 100 }]),
    ],
  })
  page.click('data-mailbox-thread', 0)
  page.click('data-mailbox-reply-expand')
  assert.equal(one(page.tree, 'data-mailbox-composer').props['data-mailbox-reply-expanded'], '1')
  page.click('data-mailbox-thread', 1)
  assert.equal(one(page.tree, 'data-mailbox-composer').props['data-mailbox-reply-expanded'], '0')
  assert.equal(one(page.tree, 'data-mailbox-reply-input').props.rows, 1)
})

test('布局⑤:窄屏退化仍可用 —— 单栏目录 + 选中看正文 + 「‹ 返回」,底部一行也在', async () => {
  const page = await mountPage({
    narrow: true,
    threads: [thread('m-1-1', '甲', 'open', [{ role: 'user', text: 'x', at: 100 }])],
  })
  assert.equal(byAttr(page.tree, 'data-mailbox-list-pane').length, 1)
  assert.equal(byAttr(page.tree, 'data-mailbox-search').length, 1, '窄屏的单栏里也有目录栏')
  assert.equal(one(page.tree, 'data-mailbox-list-pane').props.style.flex, '1 1 auto', '窄屏目录栏吃满整宽(不能还是 340px 定宽)')
  assert.equal(one(page.tree, 'data-mailbox-list-pane').props['data-mailbox-narrow'], '1')
  page.click('data-mailbox-thread')
  assert.equal(byAttr(page.tree, 'data-mailbox-list-pane').length, 0)
  assert.equal(byAttr(page.tree, 'data-mailbox-back').length, 1)
  page.click('data-mailbox-reply-expand')
  page.type('data-mailbox-reply-input', '窄屏也能写')
  assert.equal(one(page.tree, 'data-mailbox-reply-input').props.value, '窄屏也能写')
  page.click('data-mailbox-back')
  assert.equal(byAttr(page.tree, 'data-mailbox-list-pane').length, 1)
})
// ── 2026-12-10(用户:「写新串的输入页放右边」「回复的输入框的展开现在是半屏,改成全屏」)──

test('布局⑥:点「写新串」表单开在右栏、不在左栏;左栏仍只有标题/搜索/筛选/按钮/列表', async () => {
  const page = await mountPage({
    threads: [thread('m-1-1', '甲', 'open', [{ role: 'user', text: 'x', at: 100 }])],
  })
  page.click('data-mailbox-new')
  const listPane = one(page.tree, 'data-mailbox-list-pane')
  const detailPane = one(page.tree, 'data-mailbox-detail-pane')
  // 左栏:一个表单零件都不许有(表单不再长在 340px 的目录栏里)
  for (const attr of ['data-mailbox-form', 'data-mailbox-form-pane', 'data-mailbox-form-subject', 'data-mailbox-form-text', 'data-mailbox-form-send']) {
    assert.equal(inside(listPane, attr).length, 0, '左栏不该有 ' + attr)
  }
  // 右栏:整块表单(主题 / 正文 / 两个按钮;2026-12-15 起表单里的「收起」不再渲染)
  assert.equal(inside(detailPane, 'data-mailbox-form').length, 1, '表单要在右栏')
  for (const attr of ['data-mailbox-form-subject', 'data-mailbox-form-text', 'data-mailbox-form-send', 'data-mailbox-form-discard']) {
    assert.equal(inside(detailPane, attr).length, 1, '右栏表单要有 ' + attr)
  }
  assert.equal(byAttr(detailPane, 'data-mailbox-form-cancel').length, 0, '表单里那颗「收起」不再渲染')
  // 左栏该有的五段一个不少:标题+计数 / 搜索 / 三档筛选 / 写新串 / 串列表
  for (const attr of ['data-mailbox-counts', 'data-mailbox-search', 'data-mailbox-new', 'data-mailbox-list']) {
    assert.equal(inside(listPane, attr).length, 1, '左栏要有 ' + attr)
  }
  assert.deepEqual(
    byAttr(listPane, 'data-mailbox-scope-button').map((node) => node.props['data-mailbox-scope-button']),
    ['open', 'all', 'closed'],
    '左栏要有三档筛选',
  )
  // 表单占满右栏:面板与表单卡片都 flex:1,正文框最小 8 行、随窗口拉长
  assert.equal(one(page.tree, 'data-mailbox-form-pane').props.style.flex, '1 1 auto', '表单面板吃掉右栏')
  const text = one(page.tree, 'data-mailbox-form-text')
  assert.ok(text.props.rows >= 8, '正文框最小 8 行(实测 rows=' + text.props.rows + ')')
  assert.equal(text.props.style.flex, '1 1 auto', '正文框随窗口拉长')
  assert.match(String(text.props.style.minHeight), /8 \* /u, '正文框最小高度按 8 行算')
  assert.equal(one(page.tree, 'data-mailbox-page').props['data-mailbox-form-open'], '1')
})

test('布局⑦:左栏入口 / 丢弃草稿之后右栏回到空状态,提交成功后右栏显示新串详情', async () => {
  const page = await mountPage()
  // ① 左栏入口(表单开着时那颗「收起」;表单里的那颗 2026-12-15 已隐藏)
  page.click('data-mailbox-new')
  assert.equal(byAttr(page.tree, 'data-mailbox-form').length, 1)
  page.click('data-mailbox-new')
  assert.equal(byAttr(page.tree, 'data-mailbox-form').length, 0, '收起后表单消失')
  assert.equal(byAttr(page.tree, 'data-mailbox-detail-empty').length, 1, '右栏回到空状态')
  assert.equal(one(page.tree, 'data-mailbox-page').props['data-mailbox-form-open'], '0')
  // ② 丢弃草稿
  page.click('data-mailbox-new')
  page.type('data-mailbox-form-text', '不发了')
  page.click('data-mailbox-form-discard')
  assert.equal(byAttr(page.tree, 'data-mailbox-form').length, 0)
  assert.equal(byAttr(page.tree, 'data-mailbox-detail-empty').length, 1, '丢弃后右栏回到空状态')
  assert.equal(page.store.has('dsh.mailbox.draft:s-1'), false, '丢弃 = 本地草稿也删掉')
  // ③ 提交成功 → 右栏换成新串详情(空状态让位)
  page.click('data-mailbox-new')
  page.type('data-mailbox-form-text', '发出去')
  page.click('data-mailbox-form-send')
  await new Promise((resolve) => setTimeout(resolve, 0))
  page.rerender()
  assert.equal(byAttr(page.tree, 'data-mailbox-form').length, 0, '发完表单收掉')
  assert.equal(byAttr(page.tree, 'data-mailbox-detail').length, 1, '右栏显示新串详情')
  assert.equal(byAttr(page.tree, 'data-mailbox-detail-empty').length, 0)
})

test('布局⑧:展开后 Esc 收起,文字与图片都还在;其它键不收', async () => {
  const page = await mountPage({
    threads: [thread('m-1-1', '甲', 'open', [{ role: 'user', text: 'x', at: 100 }])],
  })
  page.click('data-mailbox-thread')
  page.type('data-mailbox-reply-input', 'Esc 之前写的')
  const file = { type: 'image/png', size: 128, name: 'esc.png' }
  one(page.tree, 'data-mailbox-reply-input').props.onPaste({
    clipboardData: { items: [{ kind: 'file', type: 'image/png', getAsFile: () => file }] },
    preventDefault() {},
  })
  page.rerender()
  page.click('data-mailbox-reply-expand')
  assert.equal(one(page.tree, 'data-mailbox-composer').props['data-mailbox-reply-expanded'], '1')

  one(page.tree, 'data-mailbox-composer').props.onKeyDown({ key: 'Escape', preventDefault() {} })
  page.rerender()
  assert.equal(one(page.tree, 'data-mailbox-composer').props['data-mailbox-reply-expanded'], '0', 'Esc 收起')
  assert.equal(one(page.tree, 'data-mailbox-reply-input').props.value, 'Esc 之前写的', '文字还在')
  assert.equal(byAttr(page.tree, 'data-mailbox-pending-images').length, 1, '图片还在')

  page.click('data-mailbox-reply-expand')
  one(page.tree, 'data-mailbox-composer').props.onKeyDown({ key: 'a' })
  page.rerender()
  assert.equal(one(page.tree, 'data-mailbox-composer').props['data-mailbox-reply-expanded'], '1', '非 Esc 不收')
})

test('布局⑨:展开只占满右栏 —— 左栏仍在、宽度不变,也没有铺满内容区的浮层', async () => {
  const page = await mountPage({
    threads: [thread('m-1-1', '甲', 'open', [{ role: 'user', text: 'x', at: 100 }])],
  })
  page.click('data-mailbox-thread')
  page.click('data-mailbox-reply-expand')
  const listPane = one(page.tree, 'data-mailbox-list-pane')
  assert.equal(listPane.props.style.flex, '0 0 340px', '左栏宽度不变(仍是 340px 定宽)')
  assert.equal(byAttr(page.tree, 'data-mailbox-search').length, 1, '左栏还看得见')
  assert.equal(byAttr(page.tree, 'data-mailbox-new').length, 1, '左栏的入口还在')
  // 右栏与左栏仍然并排:详情栏还是 flex:1 1 auto,没有绝对定位的浮层
  assert.equal(one(page.tree, 'data-mailbox-detail-pane').props.style.flex, '1 1 auto')
  assert.equal(byAttr(page.tree, 'data-mailbox-reply-overlay').length, 0, '没有铺满内容区的浮层')
  assert.equal(byAttr(page.tree, 'data-mailbox-page')[0].props.style.position, undefined, '页面根不再是定位上下文')
})

test('布局⑩:窄屏单栏 —— 「写新串」表单单独占一屏、能写、带「‹ 返回」,草稿还在', async () => {
  const page = await mountPage({
    narrow: true,
    threads: [thread('m-1-1', '甲', 'open', [{ role: 'user', text: 'x', at: 100 }])],
  })
  page.click('data-mailbox-new')
  assert.equal(byAttr(page.tree, 'data-mailbox-list-pane').length, 0, '窄屏开表单时只显示表单')
  assert.equal(inside(one(page.tree, 'data-mailbox-form-pane'), 'data-mailbox-form').length, 1)
  page.type('data-mailbox-form-text', '窄屏也能写')
  assert.equal(one(page.tree, 'data-mailbox-form-text').props.value, '窄屏也能写')
  one(page.tree, 'data-mailbox-back').props.onClick()
  page.rerender()
  assert.equal(byAttr(page.tree, 'data-mailbox-list-pane').length, 1, '返回列表')
  assert.equal(byAttr(page.tree, 'data-mailbox-form').length, 0)
  // 草稿不丢:再开一次,写过的还在
  page.click('data-mailbox-new')
  assert.equal(one(page.tree, 'data-mailbox-form-text').props.value, '窄屏也能写')
})
// ── 2026-12-13:左栏按「最后一条消息时间」分三组(一天内 / 七天内 / 更久之前) ────────────

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

/**
 * 造一条"多少小时前最后聊过"的串(真实时间戳,不走夹具的序数换算)。
 * @param {string} id 串 id。
 * @param {string} subject 主题。
 * @param {string} status 状态。
 * @param {number} hoursAgo 多少小时前。
 * @param {string} [text] 消息正文(缺省同主题)。
 * @returns {object} 串。
 */
function threadAged(id, subject, status, hoursAgo, text) {
  const at = Date.now() - Math.round(hoursAgo * HOUR_MS)
  return thread(id, subject, status, [{ role: 'user', text: text ?? subject, at }])
}

/** 三组标题(按渲染顺序:一天内 → 七天内 → 更久之前)。 */
function groupToggles(tree) {
  return byAttr(tree, 'data-mailbox-group-toggle')
}

/** 当前真正渲染出来的串行 id(= 展开组里的行)。 */
function visibleThreadIds(tree) {
  return byAttr(tree, 'data-mailbox-thread').map((node) => node.props['data-mailbox-thread'])
}

test('分组边界:23 小时 → 一天内;25 小时 → 七天内;8 天 → 更久之前', async () => {
  const spec = await loadBundle()
  const helpers = spec.factory(() => createReactRuntime().react).__internals
  const now = 1_800_000_000_000
  const make = (id, hours) => thread(id, id, 'open', [{ role: 'user', text: id, at: now - hours * HOUR_MS }])
  assert.equal(helpers.groupKeyOf(make('a', 23), now), 'day')
  assert.equal(helpers.groupKeyOf(make('b', 25), now), 'week')
  assert.equal(helpers.groupKeyOf(make('c', 8 * 24), now), 'old')
  assert.equal(helpers.groupKeyOf(make('d', 24), now), 'week', '恰好 24 小时是「1 到 7 天」的起点')
  // 未来时间(时钟偏移)算「一天内」:不能因为时差把刚发生的串藏进折叠组
  assert.equal(helpers.groupKeyOf(make('e', -1), now), 'day')
  // 分组的产出顺序固定、空组不产出
  const groups = helpers.groupThreadEntries(
    [make('a', 23), make('b', 25), make('c', 8 * 24)].map((item) => ({ thread: item })),
    { now },
  )
  assert.deepEqual(groups.map((group) => [group.key, group.count]), [['day', 1], ['week', 1], ['old', 1]])
})

test('分组用最后一条消息的时间,不用创建时间;没有消息时间退回创建时间', async () => {
  const spec = await loadBundle()
  const helpers = spec.factory(() => createReactRuntime().react).__internals
  const now = 1_800_000_000_000
  // 10 天前建、1 小时前刚聊:必须落进「一天内」(按创建时间会错进「更久之前」,和排序打架)
  const revived = {
    id: 'm-revived',
    subject: '老串刚聊',
    status: 'open',
    createdAt: now - 10 * 24 * HOUR_MS,
    updatedAt: now - HOUR_MS,
    messages: [
      { id: 'msg-1', role: 'user', text: '老问题', at: now - 10 * 24 * HOUR_MS },
      { id: 'msg-2', role: 'model', text: '老回答', at: now - 10 * 24 * HOUR_MS + HOUR_MS },
      { id: 'msg-3', role: 'user', text: '又有新问题', at: now - HOUR_MS },
    ],
  }
  assert.equal(helpers.threadActivityAt(revived), now - HOUR_MS)
  assert.equal(helpers.groupKeyOf(revived, now), 'day')
  // 消息没有 at(旧记录 / 脏数据):退回 createdAt
  const noMessageTime = {
    id: 'm-no-time',
    subject: '没消息时间',
    status: 'open',
    createdAt: now - 2 * 24 * HOUR_MS,
    updatedAt: now - 2 * 24 * HOUR_MS,
    messages: [{ id: 'msg-x', role: 'user', text: '没有时间' }],
  }
  assert.equal(helpers.threadActivityAt(noMessageTime), now - 2 * 24 * HOUR_MS)
  assert.equal(helpers.groupKeyOf(noMessageTime, now), 'week')
  // 消息时间与创建时间都没有:算最旧,别假装它是新的
  assert.equal(helpers.groupKeyOf({ id: 'm-none', messages: [] }, now), 'old')
})

test('默认折叠:一天内展开,七天内 / 更久之前折叠;标题仍显示组名与条数', async () => {
  const page = await mountPage({
    threads: [
      threadAged('m-day-1', '今天的串', 'open', 2),
      threadAged('m-week-1', '这周的串', 'open', 30),
      threadAged('m-old-1', '上月的串', 'open', 8 * 24),
    ],
  })
  assert.deepEqual(
    byAttr(page.tree, 'data-mailbox-group').map((node) => node.props['data-mailbox-group']),
    ['day', 'week', 'old'],
  )
  const toggles = groupToggles(page.tree)
  assert.deepEqual(toggles.map((node) => node.props['data-mailbox-group-collapsed']), ['0', '1', '1'])
  assert.deepEqual(toggles.map((node) => node.props['data-mailbox-group-count']), ['1', '1', '1'])
  assert.deepEqual(visibleThreadIds(page.tree), ['m-day-1'], '后两组默认折叠,只有一天内的行在 DOM 里')
  assert.equal(textOf(toggles[1]).includes('七天内'), true)
  assert.equal(textOf(toggles[1]).includes('（1）'), true, '折叠时组名与条数照旧显示')
  assert.equal(textOf(toggles[2]).includes('更久之前'), true)
})

test('点组标题展开 / 收起:箭头跟着翻,串行跟着出现 / 消失', async () => {
  const page = await mountPage({
    threads: [
      threadAged('m-day-1', '今天的串', 'open', 2),
      threadAged('m-week-1', '这周的串', 'open', 30),
      threadAged('m-old-1', '上月的串', 'open', 8 * 24),
    ],
  })
  const caretText = (index) => textOf(groupToggles(page.tree)[index].children[0])
  assert.equal(caretText(1), '▸', '折叠时箭头朝右')
  page.click('data-mailbox-group-toggle', 1)
  assert.equal(groupToggles(page.tree)[1].props['data-mailbox-group-collapsed'], '0')
  assert.equal(caretText(1), '▾', '展开时箭头朝下')
  assert.deepEqual(visibleThreadIds(page.tree).sort(), ['m-day-1', 'm-week-1'].sort())
  assert.deepEqual(groupToggles(page.tree).map((node) => node.props['data-mailbox-group-collapsed']), ['0', '0', '1'])
  page.click('data-mailbox-group-toggle', 1)
  assert.equal(caretText(1), '▸')
  assert.deepEqual(visibleThreadIds(page.tree), ['m-day-1'])
})

test('搜索时三组强制展开(标题不可折叠);清空搜索恢复原来的折叠状态', async () => {
  const page = await mountPage({
    threads: [
      threadAged('m-day-1', '今天的串', 'open', 2, '关键词 今天'),
      threadAged('m-week-1', '这周的串', 'open', 30, '关键词 这周'),
      threadAged('m-old-1', '上月的串', 'open', 8 * 24, '关键词 上月'),
    ],
  })
  assert.deepEqual(groupToggles(page.tree).map((node) => node.props['data-mailbox-group-collapsed']), ['0', '1', '1'])
  page.type('data-mailbox-search', '关键词')
  assert.deepEqual(
    groupToggles(page.tree).map((node) => node.props['data-mailbox-group-collapsed']),
    ['0', '0', '0'],
    '搜索时三组全展开,命中不能藏在折叠组里',
  )
  assert.equal(groupToggles(page.tree).every((node) => node.props['aria-disabled'] === 'true'), true, '搜索期间标题只作标签')
  assert.deepEqual(visibleThreadIds(page.tree).sort(), ['m-day-1', 'm-old-1', 'm-week-1'].sort())
  // 搜索期间点标题不折叠、也不写记忆(否则清空搜索后回不到原样)
  const remembered = page.store.get('dsh.mailbox.groups:s-1')
  page.click('data-mailbox-group-toggle', 1)
  assert.equal(page.store.get('dsh.mailbox.groups:s-1'), remembered)
  assert.equal(groupToggles(page.tree)[1].props['data-mailbox-group-collapsed'], '0')
  page.type('data-mailbox-search', '')
  assert.deepEqual(groupToggles(page.tree).map((node) => node.props['data-mailbox-group-collapsed']), ['0', '1', '1'], '清空后恢复')
  assert.deepEqual(visibleThreadIds(page.tree), ['m-day-1'])
})

test('空组不渲染:没有串的那一组连标题都不出现', async () => {
  const page = await mountPage({
    threads: [
      threadAged('m-day-1', '今天的串', 'open', 2),
      threadAged('m-old-1', '上月的串', 'open', 8 * 24),
    ],
  })
  assert.deepEqual(
    byAttr(page.tree, 'data-mailbox-group').map((node) => node.props['data-mailbox-group']),
    ['day', 'old'],
  )
  assert.equal(textOf(page.tree).includes('七天内'), false, '空组不显示「七天内（0）」')
  assert.equal(one(page.tree, 'data-mailbox-list').props['data-mailbox-groups'], '2')
  // 一天内也没有串时同理:只剩「更久之前」,且默认折叠
  const older = await mountPage({ threads: [threadAged('m-old-1', '上月的串', 'open', 8 * 24)] })
  assert.deepEqual(
    byAttr(older.tree, 'data-mailbox-group').map((node) => node.props['data-mailbox-group']),
    ['old'],
  )
  assert.equal(textOf(older.tree).includes('一天内'), false)
  assert.deepEqual(visibleThreadIds(older.tree), [], '更久之前默认折叠')
})

test('折叠状态跨页签保留(按会话记 localStorage):展开七天内、收起一天内,回来都还在', async () => {
  const store = new Map()
  const first = await mountPage({
    store,
    threads: [
      threadAged('m-day-1', '今天的串', 'open', 2),
      threadAged('m-week-1', '这周的串', 'open', 30),
      threadAged('m-old-1', '上月的串', 'open', 8 * 24),
    ],
  })
  first.click('data-mailbox-group-toggle', 1)
  // 2026-12-14:表里多了 unread 分支(四组存同一个键),其余三个时间组一字不动
  assert.deepEqual(
    JSON.parse(first.store.get('dsh.mailbox.groups:s-1')),
    { unread: false, day: false, week: false, old: true },
  )
  const second = await first.remount()
  assert.deepEqual(groupToggles(second.tree).map((node) => node.props['data-mailbox-group-collapsed']), ['0', '0', '1'])
  assert.deepEqual(visibleThreadIds(second.tree).sort(), ['m-day-1', 'm-week-1'].sort())
  // 「一天内」的折叠也记:这是用户主动收的,不是默认值
  second.click('data-mailbox-group-toggle', 0)
  const third = await second.remount()
  assert.deepEqual(groupToggles(third.tree).map((node) => node.props['data-mailbox-group-collapsed']), ['1', '0', '1'])
  assert.deepEqual(visibleThreadIds(third.tree), ['m-week-1'])
  // 换会话:记忆互不影响(新会话回到自己的默认)
  third.props.sessionId = 's-2'
  third.rerender()
  assert.deepEqual(groupToggles(third.tree).map((node) => node.props['data-mailbox-group-collapsed']), ['0', '1', '1'])
})

test('分组与三档筛选叠加:先按状态过滤,再分组计数,组内只看剩下的串', async () => {
  const page = await mountPage({
    threads: [
      threadAged('m-day-open', '今天未结', 'open', 2),
      threadAged('m-week-open', '本周未结', 'open', 30),
      threadAged('m-week-closed', '本周已结', 'closed', 40),
      threadAged('m-old-closed', '上月已结', 'closed', 8 * 24),
    ],
  })
  const groupCounts = () => groupToggles(page.tree)
    .map((node) => [node.props['data-mailbox-group-toggle'], node.props['data-mailbox-group-count']])
  // 默认「未结」:一天内 1 + 七天内 1
  assert.deepEqual(groupCounts(), [['day', '1'], ['week', '1']])
  page.click('data-mailbox-group-toggle', 1)
  assert.deepEqual(visibleThreadIds(page.tree), ['m-day-open', 'm-week-open'])
  // 切「已结」:一天内没有已结串 ⇒ 这一组不渲染;七天内已展开,所以直接看见那一条
  page.click('data-mailbox-scope-button', 2)
  assert.deepEqual(groupCounts(), [['week', '1'], ['old', '1']])
  assert.deepEqual(visibleThreadIds(page.tree), ['m-week-closed'])
  // 展开更久之前(此时下标 1),已结两条都在
  page.click('data-mailbox-group-toggle', 1)
  assert.deepEqual(visibleThreadIds(page.tree), ['m-week-closed', 'm-old-closed'])
  // 切「全部」:三组都回来,折叠状态沿用用户的选择
  page.click('data-mailbox-scope-button', 1)
  assert.deepEqual(
    groupToggles(page.tree).map((node) => node.props['data-mailbox-group-toggle']),
    ['day', 'week', 'old'],
  )
  assert.deepEqual(
    groupToggles(page.tree).map((node) => node.props['data-mailbox-group-collapsed']),
    ['0', '0', '0'],
  )
})

test('窄屏单栏:分组照旧,默认值与宽屏一致(一天内展开、后两组折叠)', async () => {
  const page = await mountPage({
    narrow: true,
    threads: [
      threadAged('m-day-1', '今天的串', 'open', 2),
      threadAged('m-week-1', '这周的串', 'open', 30),
      threadAged('m-old-1', '上月的串', 'open', 8 * 24),
    ],
  })
  assert.equal(one(page.tree, 'data-mailbox-list-pane').props['data-mailbox-narrow'], '1')
  assert.deepEqual(groupToggles(page.tree).map((node) => node.props['data-mailbox-group-collapsed']), ['0', '1', '1'])
  page.click('data-mailbox-group-toggle', 1)
  assert.deepEqual(visibleThreadIds(page.tree).sort(), ['m-day-1', 'm-week-1'].sort())
})

test('组标题比串行弱一档:字号小一号、次要色、常规字重;组与组之间留间隔', async () => {
  const page = await mountPage({
    threads: [threadAged('m-day-1', '今天的串', 'open', 2), threadAged('m-week-1', '这周的串', 'open', 30)],
  })
  const { styles, tokens } = page.exported.__internals
  assert.equal(styles.groupHead.fontSize, 'var(--dsh-content-font-size-secondary, 13px)')
  assert.notEqual(styles.groupHead.fontSize, styles.listRow.fontSize, '组标题比串行小一号')
  assert.equal(styles.groupHead.color, tokens.label, '组标题用次要色')
  assert.equal(styles.listRow.color, tokens.labelPrimary, '串行才是主文字色')
  assert.equal(styles.groupHead.fontWeight, 400, '组标题不加粗')
  assert.equal(styles.groupSection.paddingBottom, '8px', '组与组之间留间隔')
  const toggle = groupToggles(page.tree)[0]
  assert.equal(toggle.props.style.fontSize, styles.groupHead.fontSize)
  assert.equal(toggle.props.style.color, styles.groupHead.color)
})

// ── 2026-12-13:未读消息提醒 ────────────────────────────────────────────────

/** 某条串某条消息的已读坐标(测试里手工造"已读到第 N 条")。 */
function markAt(thread, index) {
  const message = thread.messages[index]
  return { id: message.id, at: message.at }
}

/** 造一份只含一条会话已读表的 localStorage(挂载前塞进去)。 */
function marksStore(pairs, sessionId) {
  return new Map([['dsh.mailbox.read:' + (sessionId ?? 's-1'), JSON.stringify(pairs)]])
}

test('未读判定(纯函数):模型新消息算未读,自己发的不算,已读之后才算', async () => {
  const { threadUnreadCount, unreadOfThreads } = await loadStyles()
  const at = Date.now()
  const t = {
    id: 'm-1',
    subject: '问题',
    status: 'open',
    createdAt: at,
    updatedAt: at + 3,
    messages: [
      { id: 'a', role: 'user', text: '问', at },
      { id: 'b', role: 'model', text: '答一', at: at + 1 },
      { id: 'c', role: 'user', text: '再问', at: at + 2 },
      { id: 'd', role: 'model', text: '答二', at: at + 3 },
    ],
  }
  // 没有已读记录:四条里两条模型消息都算未读
  assert.equal(threadUnreadCount(t, undefined), 2)
  // 已读到第二条(b):只剩 d 算未读
  assert.equal(threadUnreadCount(t, { id: 'b', at: at + 1 }), 1)
  // 已读到用户那条(c):d 算未读,用户自己发的不算
  assert.equal(threadUnreadCount(t, { id: 'c', at: at + 2 }), 1)
  // 已读到 d:清零
  assert.equal(threadUnreadCount(t, { id: 'd', at: at + 3 }), 0)
  // 消息 id 找不到(旧记录 / 消息被裁掉)时退回时间比较
  assert.equal(threadUnreadCount(t, { id: 'gone', at: at + 2 }), 1)
  // 整个信箱的总数
  const other = { ...t, id: 'm-2', messages: [{ id: 'x', role: 'model', text: '答', at }] }
  const table = unreadOfThreads([t, other], { 'm-1': { id: 'd', at: at + 3 } })
  assert.equal(table.byThread['m-1'], 0)
  assert.equal(table.byThread['m-2'], 1)
  assert.equal(table.total, 1)
})

test('未读判定(纯函数):已结串又来新消息,重新算未读', async () => {
  const { threadUnreadCount } = await loadStyles()
  const at = Date.now()
  const closed = {
    id: 'm-closed',
    subject: '结掉的串',
    status: 'closed',
    createdAt: at,
    updatedAt: at + 3,
    messages: [
      { id: 'a', role: 'user', text: '问', at },
      { id: 'b', role: 'model', text: '答', at: at + 1 },
      // 用户回一句自动重开 + 模型再答(宿主 appendMessage 的真实路径),这条是新未读
      { id: 'c', role: 'user', text: '追问', at: at + 2 },
      { id: 'd', role: 'model', text: '再答', at: at + 3 },
    ],
  }
  assert.equal(threadUnreadCount(closed, { id: 'b', at: at + 1 }), 1, '已结串的模型新回复照样算未读')
})

test('串行未读徽标:模型回了新消息就有「未读 N」,点开前一直在', async () => {
  const baseThread = thread('m-1', '问题', 'open', [
    { role: 'user', text: '问一句', at: 100 },
    { role: 'model', text: '答一句', at: 150 },
  ])
  const page = await mountPage({ threads: [baseThread] })
  // 首次见到这条串:已有回复被补成已读(升级不爆红)
  assert.equal(one(page.tree, 'data-mailbox-thread').props['data-mailbox-thread-unread'], '0')
  assert.equal(byAttr(page.tree, 'data-mailbox-thread-unread-badge').length, 0)

  // 模型又回一条(投影更新)→ 未读 1
  const replied = thread('m-1', '问题', 'open', [
    { role: 'user', text: '问一句', at: 100 },
    { role: 'model', text: '答一句', at: 150 },
    { role: 'model', text: '补充一句', at: 200 },
  ])
  page.props.useProjection = () => ({ threads: [replied] })
  page.rerender()
  const row = one(page.tree, 'data-mailbox-thread')
  assert.equal(row.props['data-mailbox-thread-unread'], '1')
  const badge = one(page.tree, 'data-mailbox-thread-unread-badge')
  assert.equal(badge.props['data-mailbox-thread-unread-badge'], '1')
  assert.match(textOf(badge), /未读\s*1/u)
})

test('点开串 → 未读清零并把已读坐标写进 localStorage', async () => {
  const t = thread('m-1', '问题', 'open', [
    { role: 'user', text: '问一句', at: 100 },
    { role: 'model', text: '答一句', at: 150 },
  ])
  const page = await mountPage({ threads: [t] })
  // 手工把已读坐标压回第一条(模拟"这条串有新回复")
  page.store.set('dsh.mailbox.read:s-1', JSON.stringify({ 'm-1': markAt(t, 0) }))
  const reopened = await page.remount()
  const before = one(reopened.tree, 'data-mailbox-thread')
  assert.equal(before.props['data-mailbox-thread-unread'], '1')

  reopened.click('data-mailbox-thread')
  const after = one(reopened.tree, 'data-mailbox-thread')
  assert.equal(after.props['data-mailbox-thread-unread'], '0', '点开就清')
  const stored = JSON.parse(reopened.store.get('dsh.mailbox.read:s-1'))
  assert.equal(stored['m-1'].id, t.messages[1].id, '已读坐标 = 最后一条消息')
})

test('切页签(组件卸载再挂载)不清零;只有真打开那条串才清', async () => {
  const t = thread('m-1', '问题', 'open', [
    { role: 'user', text: '问一句', at: 100 },
    { role: 'model', text: '答一句', at: 150 },
  ])
  const page = await mountPage({ threads: [t], store: marksStore({ 'm-1': { id: 'msg-m-1-1', at: t.messages[0].at } }) })
  assert.equal(one(page.tree, 'data-mailbox-thread').props['data-mailbox-thread-unread'], '1')

  // 切走再回来 = 组件卸载再挂载(新 hook 状态, localStorage 照旧)
  const again = await page.remount()
  assert.equal(one(again.tree, 'data-mailbox-thread').props['data-mailbox-thread-unread'], '1', '切页签不清零')

  // 真打开才清
  again.click('data-mailbox-thread')
  assert.equal(one(again.tree, 'data-mailbox-thread').props['data-mailbox-thread-unread'], '0')
})

test('正看着的串来了新消息:自动记成已读(不亮未读)', async () => {
  const t = thread('m-1', '问题', 'open', [
    { role: 'user', text: '问一句', at: 100 },
    { role: 'model', text: '答一句', at: 150 },
  ])
  const page = await mountPage({ threads: [t] })
  page.click('data-mailbox-thread')
  const next = thread('m-1', '问题', 'open', [
    { role: 'user', text: '问一句', at: 100 },
    { role: 'model', text: '答一句', at: 150 },
    { role: 'model', text: '当着面回的', at: 200 },
  ])
  page.props.useProjection = () => ({ threads: [next] })
  page.rerender()
  assert.equal(one(page.tree, 'data-mailbox-thread').props['data-mailbox-thread-unread'], '0')
  const stored = JSON.parse(page.store.get('dsh.mailbox.read:s-1'))
  assert.equal(stored['m-1'].id, next.messages[2].id)
})

test('组标题上的未读总数 + 筛选旁的「N 条未读」+ 页头计数', async () => {
  const dayThread = thread('m-day', '今天的串', 'open', [
    { role: 'user', text: '问', at: 100 },
    { role: 'model', text: '答一', at: 150 },
    { role: 'model', text: '答二', at: 200 },
  ])
  const at = Date.now() - 30 * HOUR_MS
  const weekThread = {
    id: 'm-week',
    subject: '这周的串',
    status: 'open',
    createdAt: at,
    updatedAt: at + 1,
    messages: [
      { id: 'w-1', role: 'user', text: '问', at },
      { id: 'w-2', role: 'model', text: '答', at: at + 1 },
    ],
  }
  const page = await mountPage({
    threads: [dayThread, weekThread],
    store: marksStore({ 'm-day': markAt(dayThread, 0), 'm-week': { id: 'w-1', at } }),
  })
  // 2026-12-14:两条都有未读 ⇒ 都进置顶的「未读」组,三个时间组一个串都不剩(标题也不渲染)。
  // 组标题上的未读数从「每组一个徽标」改成「未读组标题上的总数」:2 条串共 3 条未读。
  assert.deepEqual(
    byAttr(page.tree, 'data-mailbox-group').map((node) => node.props['data-mailbox-group']),
    ['unread'],
  )
  const head = groupToggles(page.tree)[0]
  assert.equal(head.props['data-mailbox-group-count'], '2', '组条数 = 串数')
  assert.equal(head.props['data-mailbox-group-unread-total'], '3', '组标题上的未读总数 = 3')
  const badges = byAttr(page.tree, 'data-mailbox-group-unread')
  assert.deepEqual(badges.map((node) => node.props['data-mailbox-group-unread']), ['3'], '3 > 2 条串才挂徽标')
  assert.match(textOf(head), /共 3 条/u)
  const total = one(page.tree, 'data-mailbox-unread-total')
  assert.equal(total.props['data-mailbox-unread-total'], '3')
  assert.match(textOf(total), /3 条未读/u)
  assert.match(textOf(one(page.tree, 'data-mailbox-counts')), /未读 3/u)
})

test('第一次见到带回复的旧串:补成已读(不会整页爆红);之后模型再回才亮', async () => {
  const t = thread('m-1', '旧串', 'open', [
    { role: 'user', text: '老问题', at: 100 },
    { role: 'model', text: '老回答', at: 150 },
  ])
  const page = await mountPage({ threads: [t] })
  assert.equal(one(page.tree, 'data-mailbox-thread').props['data-mailbox-thread-unread'], '0')
  const seeded = JSON.parse(page.store.get('dsh.mailbox.read:s-1'))
  assert.equal(seeded['m-1'].id, t.messages[1].id, '补出来的已读坐标落在最后一条上')
})

// ── 2026-12-13:Markdown 渲染 ──────────────────────────────────────────────

/** 模型消息的 Markdown 正文容器(用户那条也渲染 Markdown,按 role 取模型那条)。 */
function markdownNode(tree) {
  const message = byAttr(tree, 'data-mailbox-message-role')
    .find((node) => node.props['data-mailbox-message-role'] === 'model')
  assert.ok(message !== undefined, '找不到模型消息卡片')
  const holder = findAll(message, (node) => node.props['data-mailbox-markdown'] !== undefined)[0]
  assert.ok(holder !== undefined, '这条消息没有 Markdown 容器')
  return holder
}

/** Markdown 正文容器里的块(消息卡里的 S.markdown 那一层)。 */
function markdownBlocks(tree) {
  return markdownNode(tree).children
}

/**
 * 造一页:一条串里有一条模型消息,正文是给定 Markdown。
 * @param {string} text 正文。
 * @returns {Promise<object>} 页面(已选中该串,右栏渲染了正文)。
 */
async function mountWithMarkdown(text) {
  const t = thread('m-md', '标题', 'open', [
    { role: 'user', text: '看看这个', at: 100 },
    { role: 'model', text, at: 150 },
  ])
  const page = await mountPage({ threads: [t] })
  page.click('data-mailbox-thread')
  return page
}

test('Markdown:标题 / 列表 / 粗体斜体 / 行内代码 / 引用 / 链接都渲染成对应元素', async () => {
  const page = await mountWithMarkdown([
    '# 一级标题',
    '## 二级标题',
    '',
    '- 苹果',
    '- 香蕉',
    '',
    '1. 第一',
    '2. 第二',
    '',
    '这是 **粗体**、*斜体* 与 `code` 的混排。',
    '',
    '> 一句引用',
    '',
    '[示例站](https://example.com/x)',
  ].join('\n'))
  const blocks = markdownBlocks(page.tree)
  const types = blocks.map((node) => node.type)
  assert.deepEqual(types, ['h1', 'h2', 'ul', 'ol', 'p', 'blockquote', 'p'])
  assert.equal(textOf(blocks[0]), '一级标题')
  const items = findAll(blocks[2], (node) => node.type === 'li')
  assert.deepEqual(items.map(textOf), ['苹果', '香蕉'])
  assert.deepEqual(findAll(blocks[3], (node) => node.type === 'li').map(textOf), ['第一', '第二'])
  assert.ok(findAll(blocks[4], (node) => node.type === 'strong').length === 1)
  assert.ok(findAll(blocks[4], (node) => node.type === 'em').length === 1)
  assert.equal(findAll(blocks[4], (node) => node.type === 'code')[0].children[0], 'code')
  assert.equal(textOf(blocks[5]), '一句引用')
  const link = findAll(blocks[6], (node) => node.type === 'a')[0]
  assert.equal(link.props.href, 'https://example.com/x')
  assert.equal(link.props.target, '_blank')
  assert.match(link.props.rel, /noopener/u)
  assert.equal(textOf(link), '示例站')
})

test('Markdown:表格渲染成 table / th / td', async () => {
  const page = await mountWithMarkdown([
    '| 名称 | 数量 |',
    '| --- | --- |',
    '| 苹果 | 3 |',
    '| 香蕉 | 5 |',
  ].join('\n'))
  const blocks = markdownBlocks(page.tree)
  assert.equal(blocks.length, 1)
  const table = findAll(blocks[0], (node) => node.type === 'table')[0]
  assert.ok(table !== undefined)
  assert.deepEqual(findAll(table, (node) => node.type === 'th').map(textOf), ['名称', '数量'])
  assert.deepEqual(findAll(table, (node) => node.type === 'td').map(textOf), ['苹果', '3', '香蕉', '5'])
})

test('Markdown:代码块等宽 + 底色 + 横向滚动,不撑破卡片', async () => {
  const code = 'const 很长的变量 = "一二三四五六七八九十".repeat(20)\nconsole.log(很长的变量)'
  const page = await mountWithMarkdown('```js\n' + code + '\n```')
  const { styles } = page.exported.__internals
  const pre = findAll(page.tree, (node) => node.type === 'pre')[0]
  assert.ok(pre !== undefined, '要有 pre')
  assert.equal(pre.props.style.overflowX, 'auto', '长行横向滚动')
  assert.equal(pre.props.style.maxWidth, '100%', '不超出卡片')
  assert.equal(pre.props.style.boxSizing, 'border-box')
  assert.match(String(pre.props.style.background), /--dsw-alias-markdown-code-block/u)
  const codeNode = pre.children[0]
  assert.equal(codeNode.type, 'code')
  assert.equal(textOf(codeNode), code)
  assert.match(String(codeNode.props.style.fontFamily), /monospace/u, '等宽字体')
  assert.equal(codeNode.props.style.whiteSpace, 'pre', '不换行')
  // 容纳它的容器也要能收住:minWidth 0 + maxWidth 100%
  assert.equal(styles.markdown.minWidth, 0)
  assert.equal(styles.markdown.maxWidth, '100%')
})

test('Markdown 链接:新窗口打开;javascript: 不生成 a 标签', async () => {
  const { safeHrefOf, inlineNodes, renderMarkdown } = await loadStyles()
  assert.equal(safeHrefOf('javascript:alert(1)'), '')
  assert.equal(safeHrefOf('JaVaScRiPt:alert(1)'), '')
  assert.equal(safeHrefOf('data:text/html,x'), '')
  assert.equal(safeHrefOf('https://example.com'), 'https://example.com')
  assert.equal(safeHrefOf('/local/path'), '/local/path')

  const nodes = renderMarkdown('[点我](javascript:alert(1)) 和 [官网](https://example.com)')
  const links = findAll(nodes, (node) => node.type === 'a')
  assert.equal(links.length, 1, '只保留安全链接')
  assert.equal(links[0].props.href, 'https://example.com')
  assert.equal(links[0].props.target, '_blank')
  assert.match(links[0].props.rel, /noopener/u)
  assert.equal(textOf(nodes).includes('点我'), true, '不安全链接只留文字')
  assert.equal(inlineNodes('[x](javascript:alert(1))').some((node) => typeof node === 'object'), false)
})

test('XSS:正文里的 script / img onerror 只当文本,不生成元素、不挂事件', async () => {
  const payload = '<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>'
  const page = await mountWithMarkdown(payload)
  const tree = page.tree
  assert.equal(findAll(tree, (node) => node.type === 'script').length, 0, '不能出现 script 元素')
  assert.equal(findAll(tree, (node) => node.type === 'img').length, 0, '不能出现 img 元素')
  const handlers = findAll(tree, (node) => Object.keys(node.props ?? {}).some((key) => key.toLowerCase() === 'onerror'))
  assert.equal(handlers.length, 0, '不能有 onerror 处理器')
  const text = textOf(markdownNode(tree))
  assert.equal(text.includes('<script>alert(1)</script>'), true, '原文照旧当字面量显示')
  assert.equal(text.includes('<img src=x onerror=alert(1)>'), true)
})

test('Markdown:空正文 / 纯文本 / 未闭合代码块都不抛错', async () => {
  const { renderMarkdown } = await loadStyles()
  assert.deepEqual(renderMarkdown(''), [])
  assert.deepEqual(renderMarkdown(undefined), [])
  const plain = renderMarkdown('就是一句普通的话')
  assert.equal(textOf(plain), '就是一句普通的话')
  const unclosed = renderMarkdown('```js\nconst a = 1')
  assert.equal(findAll(unclosed, (node) => node.type === 'pre').length, 1)
  assert.match(textOf(unclosed), /const a = 1/u)
})

// ── 2026-12-13:标为未读按钮 ──────────────────────────────────────────────

/** 详情标题行:同时含「标为未读」与「标为已结 / 重新打开」的那一行。 */
function titleRowOf(tree) {
  return findAll(tree, (node) => Array.isArray(node.children)
    && node.children.some((child) => child.props !== undefined && child.props['data-mailbox-mark-unread'] !== undefined)
    && node.children.some((child) => child.props !== undefined
      && (child.props['data-mailbox-close'] !== undefined || child.props['data-mailbox-reopen'] !== undefined)))[0]
}

test('「标为未读」在「标为已结」左边:同一行、同档次次要按钮、可换行', async () => {
  const page = await mountWithMarkdown('随便一条')
  const { styles } = page.exported.__internals
  const row = titleRowOf(page.tree)
  assert.ok(row !== undefined, '找不到标题行')
  const markUnreadAt = row.children.findIndex((child) => child.props['data-mailbox-mark-unread'] !== undefined)
  const closeAt = row.children.findIndex((child) => child.props['data-mailbox-close'] !== undefined)
  assert.ok(markUnreadAt >= 0 && closeAt >= 0)
  assert.ok(markUnreadAt < closeAt, '标为未读必须在标为已结左边')
  const button = row.children[markUnreadAt]
  assert.equal(button.type, 'button')
  assert.equal(textOf(button), '标为未读')
  assert.deepEqual(button.props.style, styles.buttonQuiet, '跟标为已结同档次')
  assert.equal(row.props.style.flexWrap, 'wrap', '窄屏时两个按钮能换行,不挤变形')
  assert.equal(row.props.style.gap, '8px', '两个按钮同一行、间距一致')
})

test('点「标为未读」→ 串行徽标出现、组计数 +1,按钮置灰', async () => {
  const a = thread('m-a', '已有未读', 'open', [
    { role: 'user', text: '问', at: 100 },
    { role: 'model', text: '答', at: 150 },
  ])
  const b = thread('m-b', '本来是已读', 'open', [
    { role: 'user', text: '问', at: 120 },
    { role: 'model', text: '答', at: 160 },
  ])
  const page = await mountPage({
    threads: [a, b],
    store: marksStore({ 'm-a': markAt(a, 0), 'm-b': markAt(b, 1) }),
  })
  const rows = byAttr(page.tree, 'data-mailbox-thread')
  const bRow = rows.find((node) => node.props['data-mailbox-thread'] === 'm-b')
  bRow.props.onClick()
  page.rerender()
  assert.equal(one(page.tree, 'data-mailbox-thread-unread-badge').props['data-mailbox-thread-unread-badge'], '1', 'A 的那条未读')
  // 2026-12-14:未读串被置顶组接走,「组计数」读的是未读组标题上的未读总数
  const unreadHeadTotal = () => groupToggles(page.tree)
    .find((node) => node.props['data-mailbox-group-toggle'] === 'unread')
    .props['data-mailbox-group-unread-total']
  assert.equal(unreadHeadTotal(), '1')

  page.click('data-mailbox-mark-unread')
  const badges = byAttr(page.tree, 'data-mailbox-thread-unread-badge')
  assert.deepEqual(badges.map((node) => node.props['data-mailbox-thread-unread-badge']).sort(), ['1', '1'])
  assert.equal(unreadHeadTotal(), '2', '组计数 +1')
  assert.equal(one(page.tree, 'data-mailbox-unread-total').props['data-mailbox-unread-total'], '2')
  const stored = JSON.parse(page.store.get('dsh.mailbox.read:s-1'))
  assert.equal(stored['m-b'].forced, true, '写的是强制未读标记')
  assert.equal(one(page.tree, 'data-mailbox-mark-unread').props.disabled, true, '已经是未读 → 按钮置灰')
})

test('点开后强制未读清零;自己刚发过消息的串也能标;已结串也能标', async () => {
  const self = thread('m-self', '自己刚说过话', 'open', [
    { role: 'user', text: '问', at: 100 },
    { role: 'model', text: '答', at: 150 },
    { role: 'user', text: '我又补一句', at: 200 },
  ])
  const closed = thread('m-closed', '已经结掉的串', 'closed', [
    { role: 'user', text: '问', at: 110 },
    { role: 'model', text: '答', at: 160 },
  ])
  const page = await mountPage({
    threads: [self, closed],
    store: marksStore({ 'm-self': markAt(self, 2), 'm-closed': markAt(closed, 1) }),
  })
  page.click('data-mailbox-thread')
  assert.equal(one(page.tree, 'data-mailbox-thread').props['data-mailbox-thread-unread'], '0')
  // 最后一条是 user 消息:自动判定 0,手动强制未读要能亮
  page.click('data-mailbox-mark-unread')
  assert.equal(one(page.tree, 'data-mailbox-thread').props['data-mailbox-thread-unread'], '1')
  // 再点这一行 → 恢复已读
  page.click('data-mailbox-thread')
  assert.equal(one(page.tree, 'data-mailbox-thread').props['data-mailbox-thread-unread'], '0')
  const stored = JSON.parse(page.store.get('dsh.mailbox.read:s-1'))
  assert.equal(stored['m-self'].forced === true, false, '强制标记被清掉')

  // 已结串:切到「全部」→ 选中 → 标未读
  page.click('data-mailbox-scope-button', 1)
  const closedRow = byAttr(page.tree, 'data-mailbox-thread').find((node) => node.props['data-mailbox-thread'] === 'm-closed')
  assert.ok(closedRow !== undefined, '「全部」里应能看到已结串')
  closedRow.props.onClick()
  page.rerender()
  assert.equal(byAttr(page.tree, 'data-mailbox-reopen').length, 1, '已结串显示「重新打开」')
  page.click('data-mailbox-mark-unread')
  const closedAfter = byAttr(page.tree, 'data-mailbox-thread').find((node) => node.props['data-mailbox-thread'] === 'm-closed')
  assert.equal(closedAfter.props['data-mailbox-thread-unread'], '1', '已结串也能标未读')
})

// ── 2026-12-14:打开串时的初始视口(有未读停在回复开头) ────────────────────
//
// 这一批测的是**滚动位置**,而单测环境没有真 DOM(jsdom 那类高度一律是 0)。所以分两层:
//   ① 纯函数层:未读起点(firstUnreadIndexOf)与目标位置(scrollTargetOf / nearBottomOf)直接喂数据,
//      几何全部由用例给定 —— 长短、半屏、贴在末尾这些边界都靠它钉;
//   ② 接线层:把消息区的 ref 接到一个只认几何的**假节点**上,组件里那段真的 effect 照常跑,
//      scrollTop 的每一次写入都记下来 —— 这层保证「什么时候定位、定位到哪、之后还动不动」没接错线。
// 真实像素高度另有 test/layout-geometry.manual.mjs 用 Chromium 量,不在单测里做。

/**
 * 造一个「消息区」假节点(每条第 index 条消息固定从 index*step 开始,够算「对齐到顶部」了)。
 * @param {object} options {scrollHeight, clientHeight, step}
 * @returns {object} 假节点:writes 记着每次被写进去的 scrollTop。
 */
function fakeScroller(options = {}) {
  const scrollHeight = options.scrollHeight ?? 2000
  const clientHeight = options.clientHeight ?? 400
  const step = options.step ?? 120
  const writes = []
  // 锚点(消息卡)按序号缓存成**同一批对象**:用例改 offsetTop 就是在模拟「上面的图加载完、整体下移」
  const anchors = []
  let top = 0
  const node = {
    scrollHeight,
    clientHeight,
    writes,
    anchors,
    querySelector(selector) {
      const match = /\[data-mailbox-message="(\d+)"\]/u.exec(String(selector))
      if (match === null) return null
      const at = Number(match[1])
      if (!Number.isFinite(at) || at < 0) return null
      while (anchors.length <= at) anchors.push({ offsetTop: anchors.length * step })
      // 只给 offsetTop(不给 rect):offsetInContent 会走 offsetTop 这条退路
      return anchors[at]
    },
    querySelectorAll() {
      return []
    },
  }
  Object.defineProperty(node, 'scrollTop', {
    get() { return top },
    set(value) { top = value; writes.push(value) },
    configurable: true,
  })
  return node
}

/**
 * 把「消息区」的 ref 接到假节点上。
 * 全页只有消息区这一个 useRef 的初值是 null(另外几个是空串 / true / 带 threadId 的对象 / 会话 id),
 * 所以按初值认就行;将来多一个 null 初值的 ref,这个断言会先炸,提醒把认法改明确。
 * @param {object} page mountPage 的返回值。
 * @param {object} node 假节点。
 * @returns {object} 同一个假节点。
 */
function attachScroller(page, node) {
  const targets = page.runtime.cells.filter((cell) => cell.kind === 'ref' && cell.value.current === null)
  assert.equal(targets.length, 1, '应当恰好有一个 null 初值的 ref(消息区),实际 ' + targets.length)
  targets[0].value.current = node
  return node
}

/** 造一条「问一句、答两批」的串:下标 0 用户,1/2 模型,3 用户,4/5 模型。 */
function unreadThread(extra = []) {
  return thread('m-unread', '有未读的串', 'open', [
    { role: 'user', text: '问一句', at: 100 },
    { role: 'model', text: '答一', at: 150 },
    { role: 'model', text: '答二', at: 180 },
    { role: 'user', text: '再问', at: 200 },
    { role: 'model', text: '答三', at: 250 },
    { role: 'model', text: '答四', at: 300 },
    ...extra,
  ])
}

test('未读起点(纯函数):多条未读取最早那条;强制未读但没有真未读给 -1', async () => {
  const { firstUnreadIndexOf, threadUnreadCount } = await loadStyles()
  const at = Date.now()
  const t = {
    id: 'm-1',
    subject: 's',
    status: 'open',
    createdAt: at,
    updatedAt: at,
    messages: [
      { id: 'a', role: 'user', text: '问', at },
      { id: 'b', role: 'model', text: '答一', at: at + 1 },
      { id: 'c', role: 'user', text: '再问', at: at + 2 },
      { id: 'd', role: 'model', text: '答二', at: at + 3 },
      { id: 'e', role: 'model', text: '答三', at: at + 4 },
    ],
  }
  // 已经读到用户那条 c:后面 d / e 都未读 —— 起点必须是**下标 3(d)**,不是 e
  assert.equal(firstUnreadIndexOf(t, { id: 'c', at: at + 2 }), 3)
  // 读到 b 时 c 是用户自己写的、不算未读,但起点仍然在 3
  assert.equal(firstUnreadIndexOf(t, { id: 'b', at: at + 1 }), 3)
  // 读到最后一条:没有未读
  assert.equal(firstUnreadIndexOf(t, { id: 'e', at: at + 4 }), -1)
  // 完全没有已读记录:第一条 model 就是起点(下标 1)
  assert.equal(firstUnreadIndexOf(t, undefined), 1)
  // 消息 id 找不到(旧记录 / 消息被裁掉):退回按时间比,起点同样是 3
  assert.equal(firstUnreadIndexOf(t, { id: 'gone', at: at + 2 }), 3)
  // 强制标为未读(锚点 = 最后一条)但事实上没有未读:徽标亮 1 条,却没有可定位的位置
  assert.equal(threadUnreadCount(t, { id: 'e', at: at + 4, forced: true }), 1)
  assert.equal(firstUnreadIndexOf(t, { id: 'e', at: at + 4, forced: true }), -1)
  // 空串 / 坏数据不抛
  assert.equal(firstUnreadIndexOf(null, undefined), -1)
  assert.equal(firstUnreadIndexOf({ messages: [] }, undefined), -1)
})

test('定位算法(纯函数):有未读对齐顶部并留白;没未读到底;半屏 / 贴着末尾都夹在内容区里', async () => {
  const { scrollTargetOf, SCROLL_TOP_MARGIN } = await loadStyles()
  assert.equal(SCROLL_TOP_MARGIN, 12, '留 12px 呼吸位,别贴死在边框上')
  // 有未读:第 3 条从 360 开始,留 12 → 348
  assert.deepEqual(
    scrollTargetOf({ anchorTop: 360, scrollHeight: 2000, clientHeight: 400, margin: SCROLL_TOP_MARGIN }),
    { top: 348, mode: 'unread' },
  )
  // 没有未读:到底部 2000 - 400
  assert.deepEqual(
    scrollTargetOf({ anchorTop: -1, scrollHeight: 2000, clientHeight: 400 }),
    { top: 1600, mode: 'bottom' },
  )
  // 窗口很矮(半屏 200px):仍然定位到开头,不因为放不下就放弃
  assert.deepEqual(
    scrollTargetOf({ anchorTop: 360, scrollHeight: 2000, clientHeight: 200, margin: SCROLL_TOP_MARGIN }),
    { top: 348, mode: 'unread' },
  )
  // 未读那条特别长(内容 6000 高):只对齐开头(348),剩下的自己往下读 —— 目标不变
  assert.deepEqual(
    scrollTargetOf({ anchorTop: 360, scrollHeight: 6000, clientHeight: 400, margin: SCROLL_TOP_MARGIN }),
    { top: 348, mode: 'unread' },
  )
  // 未读那条特别短且贴在末尾:夹到 1600,不滚出内容区露白
  assert.deepEqual(
    scrollTargetOf({ anchorTop: 1900, scrollHeight: 2000, clientHeight: 400 }),
    { top: 1600, mode: 'unread' },
  )
  // 未读就在最上面:want 变负时停在 0
  assert.deepEqual(
    scrollTargetOf({ anchorTop: 4, scrollHeight: 2000, clientHeight: 400, margin: 12 }),
    { top: 0, mode: 'unread' },
  )
  // 内容比视口还短:两种情况都只能停在 0
  assert.deepEqual(scrollTargetOf({ anchorTop: 40, scrollHeight: 300, clientHeight: 400 }), { top: 0, mode: 'unread' })
  assert.deepEqual(scrollTargetOf({ anchorTop: -1, scrollHeight: 300, clientHeight: 400 }), { top: 0, mode: 'bottom' })
  // 缺参数 / 坏参数不抛
  assert.deepEqual(scrollTargetOf(undefined), { top: 0, mode: 'bottom' })
  assert.deepEqual(scrollTargetOf({ anchorTop: 'x', scrollHeight: 'y' }), { top: 0, mode: 'bottom' })
})

test('贴底判定(纯函数):容差之内算贴底,之外算用户自己翻上去了', async () => {
  const { nearBottomOf, BOTTOM_SLACK_PX } = await loadStyles()
  assert.equal(BOTTOM_SLACK_PX, 48)
  assert.equal(nearBottomOf({ scrollTop: 1600, scrollHeight: 2000, clientHeight: 400 }), true)
  assert.equal(nearBottomOf({ scrollTop: 1560, scrollHeight: 2000, clientHeight: 400 }), true, '差 40px 仍算贴底')
  assert.equal(nearBottomOf({ scrollTop: 1400, scrollHeight: 2000, clientHeight: 400 }), false)
  assert.equal(nearBottomOf({ scrollTop: 0, scrollHeight: 300, clientHeight: 400 }), true, '内容比视口短就是贴底')
})

test('打开有未读的串:视口停在**第一条未读**的顶部,不是底部', async () => {
  const t = unreadThread()
  // 已读到下标 2(第二条模型消息):下标 4 / 5 两条未读,起点应是 4
  const page = await mountPage({ threads: [t], store: marksStore({ 'm-unread': markAt(t, 2) }) })
  const node = attachScroller(page, fakeScroller())
  page.click('data-mailbox-thread')
  assert.ok(node.writes.length > 0, '打开时应当滚一次')
  assert.equal(node.scrollTop, 4 * 120 - 12, '第一条未读(下标 4)的顶部 = 468')
  assert.notEqual(node.scrollTop, 2000 - 400, '不能滚到底')
})

test('打开没有未读的串:仍然滚到底部(原行为不变)', async () => {
  const t = unreadThread()
  const page = await mountPage({ threads: [t], store: marksStore({ 'm-unread': markAt(t, 5) }) })
  const node = attachScroller(page, fakeScroller())
  page.click('data-mailbox-thread')
  assert.equal(node.writes.length, 1, '只定位一次(下一帧的校正发现位置没变,不再写)')
  assert.equal(node.scrollTop, 2000 - 400)
})

// 2026-12-14 修正(用户实测:「点标为未读,切到别的页面再回来,点开还是末尾」):
// 「标为未读」的意图是**再看一遍这条回复**,不是「没有未读」。所以强制标记且无真未读时,
// 停在**最后一条模型回复**的开头,而不是滚到底部(滚到底部正是他刚看完的末尾,等于反着做)。
test('强制标为未读但没有真未读:停在**最后一条模型回复**的开头,不是底部', async () => {
  const t = thread('m-forced', '手动标的未读', 'open', [
    { role: 'user', text: '问', at: 100 },
    { role: 'model', text: '答', at: 150 },
    { role: 'user', text: '我又补一句', at: 200 },
  ])
  // 强制标记的锚点 = 最后一条消息(用户那条);要定位的是它前面那条模型回复
  const forced = { ...markAt(t, 2), forced: true }
  const page = await mountPage({ threads: [t], store: marksStore({ 'm-forced': forced }) })
  // 先确认徽标确实亮着(强制标记生效),免得测了个假场景
  assert.equal(one(page.tree, 'data-mailbox-thread-unread-badge').props['data-mailbox-thread-unread-badge'], '1')
  const node = attachScroller(page, fakeScroller())
  page.click('data-mailbox-thread')
  assert.equal(node.scrollTop, 1 * 120 - 12, '最后一条模型回复(下标 1)的顶部 = 108')
  assert.notEqual(node.scrollTop, 2000 - 400, '不是底部')
  assert.notEqual(node.scrollTop, 2 * 120 - 12, '也不是最后一条消息(用户那条)的开头')
})

test('打开锚点(纯函数):真未读 > 强制未读的最后一条回复 > 底部', async () => {
  const { openAnchorOf, lastModelMessageIndexOf } = await loadStyles()
  const at = Date.now()
  const t = {
    id: 'm-1',
    subject: 's',
    status: 'open',
    createdAt: at,
    updatedAt: at,
    messages: [
      { id: 'a', role: 'user', text: '问', at },
      { id: 'b', role: 'model', text: '答一', at: at + 1 },
      { id: 'c', role: 'user', text: '再问', at: at + 2 },
      { id: 'd', role: 'model', text: '答二', at: at + 3 },
    ],
  }
  // ① 有真未读:第一条真未读(已读到 b → d 未读,下标 3)
  assert.deepEqual(openAnchorOf(t, { id: 'b', at: at + 1 }), { index: 3, mode: 'unread' })
  // ② 强制未读但没真未读:最后一条模型回复(下标 3)
  assert.deepEqual(openAnchorOf(t, { id: 'd', at: at + 3, forced: true }), { index: 3, mode: 'forced' })
  // ③ 真未读优先于强制标记(同一个 forced 坐标下,d 之后又来了一条)
  const grown = { ...t, messages: [...t.messages, { id: 'e', role: 'model', text: '答三', at: at + 4 }] }
  assert.deepEqual(openAnchorOf(grown, { id: 'd', at: at + 3, forced: true }), { index: 4, mode: 'unread' })
  // ④ 普通已读串:没有锚点,滚到底
  assert.deepEqual(openAnchorOf(t, { id: 'd', at: at + 3 }), { index: -1, mode: 'bottom' })
  // ⑤ 强制未读但串里一条模型消息都没有:没得定位,退回底部
  const userOnly = { ...t, messages: [{ id: 'x', role: 'user', text: '只有我说', at }] }
  assert.deepEqual(openAnchorOf(userOnly, { id: 'x', at, forced: true }), { index: -1, mode: 'bottom' })
  // 空串 / 坏数据不抛
  assert.equal(lastModelMessageIndexOf(null), -1)
  assert.deepEqual(openAnchorOf({ messages: [] }, { id: '', at: 0, forced: true }), { index: -1, mode: 'bottom' })
})

test('标为未读 → 切页签(卸载)→ 切回来 → 打开:停在最后一条模型回复的开头', async () => {
  const t = unreadThread()
  const first = await mountPage({ threads: [t], store: marksStore({ 'm-unread': markAt(t, 5) }) })
  first.click('data-mailbox-thread')
  first.click('data-mailbox-mark-unread')
  assert.equal(JSON.parse(first.store.get('dsh.mailbox.read:s-1'))['m-unread'].forced, true, '强制标记已落盘')
  // 切页签 = 组件卸载再挂载(同一份 localStorage;开过的串不再选中)
  const back = await first.remount()
  const afterRemount = JSON.parse(back.store.get('dsh.mailbox.read:s-1'))
  assert.equal(afterRemount['m-unread'].forced, true, '切页签不会把 forced 冲掉')
  assert.equal(one(back.tree, 'data-mailbox-thread-unread-badge').props['data-mailbox-thread-unread-badge'], '1', '切回来徽标还在')
  const node = attachScroller(back, fakeScroller())
  back.click('data-mailbox-thread')
  assert.equal(node.scrollTop, 5 * 120 - 12, '最后一条模型回复(下标 5)的顶部 = 588')
  assert.notEqual(node.scrollTop, 2000 - 400, '不是末尾')
})

test('既有真未读又被标为未读:真未读优先,停在第一条真未读', async () => {
  const t = unreadThread([{ role: 'model', text: '答五(标未读之后才来的)', at: 400 }])
  // forced 锚点在下标 5(标未读那一刻的最后一条),之后又来了下标 6 —— 真未读是 6
  const forced = { ...markAt(t, 5), forced: true }
  const page = await mountPage({ threads: [t], store: marksStore({ 'm-unread': forced }) })
  const node = attachScroller(page, fakeScroller())
  page.click('data-mailbox-thread')
  assert.equal(node.scrollTop, 6 * 120 - 12, '第一条真未读(下标 6)的顶部 = 708')
})

test('宿主把本页留内存里(selectedId 没变)时:再点同一行也能重新定位', async () => {
  const t = unreadThread()
  const page = await mountPage({ threads: [t], store: marksStore({ 'm-unread': markAt(t, 5) }) })
  const node = attachScroller(page, fakeScroller())
  page.click('data-mailbox-thread')
  assert.equal(node.scrollTop, 2000 - 400, '已读串 → 底部')
  page.click('data-mailbox-mark-unread')
  node.scrollTop = 1600
  node.writes.length = 0
  // selectedId 还是这条串:只靠 openTick 一变就能重新定位
  page.click('data-mailbox-thread')
  assert.equal(node.scrollTop, 5 * 120 - 12, '回到最后一条模型回复的开头')
})

test('窗口很矮(半屏)时:仍然停在第一条未读的开头', async () => {
  const t = unreadThread()
  const page = await mountPage({ threads: [t], store: marksStore({ 'm-unread': markAt(t, 2) }) })
  const node = attachScroller(page, fakeScroller({ clientHeight: 200 }))
  page.click('data-mailbox-thread')
  assert.equal(node.scrollTop, 468, '半屏也定位到开头,不因为放不下就改成底部')
})

test('已经在串里:来了新消息也不跳走(定位只认打开那一刻)', async () => {
  const t = unreadThread()
  const page = await mountPage({ threads: [t], store: marksStore({ 'm-unread': markAt(t, 2) }) })
  const node = attachScroller(page, fakeScroller())
  page.click('data-mailbox-thread')
  assert.equal(node.scrollTop, 468)
  node.writes.length = 0
  // 新的一条模型消息到达:投影帧变了,但用户正停在未读开头读 —— 不许重新定位,也不许跟随底部
  const grown = unreadThread([{ role: 'model', text: '答五', at: 400 }])
  page.props.useProjection = () => ({ threads: [grown] })
  page.rerender()
  assert.equal(node.writes.length, 0, '不写 scrollTop')
  assert.equal(node.scrollTop, 468, '位置原地不动')
})

test('后加载内容撑开高度:下一帧补一次定位;用户先滚开了就不再抢', async () => {
  const t = unreadThread()
  const page = await mountPage({ threads: [t], store: marksStore({ 'm-unread': markAt(t, 2) }) })
  const node = attachScroller(page, fakeScroller())
  // 接一个可手动触发的 requestAnimationFrame:单测要自己决定「下一帧」什么时候来
  const frames = []
  globalThis.window.requestAnimationFrame = (fn) => { frames.push(fn); return frames.length }
  // 测试里的 setTimeout 是「一调用就执行」的:1500ms 的「收手」定时器不能这么跑,否则它当场就把
  // 校正关掉(真机上那是 1.5 秒之后的事)。只保留防抖那一档(≤250ms)同步执行。
  globalThis.window.setTimeout = (fn, delay) => {
    if (Number(delay) > 250) return 0
    fn()
    return 1
  }
  page.click('data-mailbox-thread')
  assert.equal(node.scrollTop, 468, '首屏先按当时布局定位')
  assert.equal(frames.length, 1, '排了一帧校正(渲染与量高度不在同一拍)')
  const frame = frames.shift()
  // 上面那张图加载完:第一条未读整体下移 100px
  node.anchors[4].offsetTop += 100
  frame()
  assert.equal(node.scrollTop, 568, '按新布局补一次位,不按旧位置将就')
  // 用户自己往上滚了:后面的布局变化一律不再抢滚动位置
  node.scrollTop = 200
  node.writes.length = 0
  node.anchors[4].offsetTop += 200
  frame()
  assert.deepEqual(node.writes, [], '用户动过视口之后不再写 scrollTop')
  assert.equal(node.scrollTop, 200)
})
test('没有未读的串:来新消息仍然跟随到底部(老行为不回退)', async () => {
  const t = unreadThread()
  const page = await mountPage({ threads: [t], store: marksStore({ 'm-unread': markAt(t, 5) }) })
  const node = attachScroller(page, fakeScroller())
  page.click('data-mailbox-thread')
  node.writes.length = 0
  const grown = unreadThread([{ role: 'model', text: '答五', at: 400 }])
  page.props.useProjection = () => ({ threads: [grown] })
  page.rerender()
  assert.equal(node.writes.length, 1, '贴着底部 → 跟一帧')
  // 与旧实现同一句写法:scrollTop = scrollHeight(真的浏览器会把它钳到 maxScroll)
  assert.equal(node.scrollTop, node.scrollHeight)
})


// ── 2026-12-14:短标题(任务板同款) ─────────────────────────────────────────

/** 取一个元素里所有带某个 data 属性的子元素。 */
function findAllByAttr(tree, name) {
  return findAll(tree, (node) => node.props !== undefined && node.props[name] !== undefined)
}

test('短标题①:displayTitleOf 三级口径(标题 > 主题 > 占位),titleStateOf 三种状态', async () => {
  const spec = await loadBundle()
  const runtime = createReactRuntime()
  const exported = spec.factory(() => runtime.react)
  const { displayTitleOf, titleStateOf } = exported.__internals
  assert.equal(displayTitleOf({ title: '短标题', subject: '长主题' }), '短标题')
  assert.equal(displayTitleOf({ subject: '长主题' }), '长主题')
  assert.equal(displayTitleOf({ title: '  ', subject: '长主题' }), '长主题')
  assert.equal(displayTitleOf({}), '(无主题)')
  assert.equal(displayTitleOf(null), '(无主题)')
  assert.equal(titleStateOf({ titleSource: 'pending' }), 'pending')
  assert.equal(titleStateOf({ titleSource: 'fallback', titleError: 'max-tokens' }), 'fallback')
  assert.equal(titleStateOf({ titleSource: 'generated' }), 'none')
  assert.equal(titleStateOf({ titleSource: '' }), 'none', '空串 = 用户手填主题,没有生成标题')
  assert.equal(titleStateOf({}), 'none')
})

test('短标题②:左栏显示**生成的标题**(不是正文首行);悬停能看完整标题', async () => {
  const base = thread('m-1-0001', '部署脚本报了 502,日志里是网关超时,帮我看看怎么修', 'open', [{ role: 'user', text: '部署脚本报了 502\n细节在下面', at: 2000 }])
  const page = await mountPage({ threads: [{ ...base, title: '部署 502 排查', titleSource: 'generated' }] })
  const rows = byAttr(page.tree, 'data-mailbox-thread')
  assert.equal(rows.length, 1)
  const titleNodes = findAll(rows[0], (node) => node.props !== undefined && node.props['data-mailbox-thread-title-state'] !== undefined)
  assert.equal(titleNodes.length, 1)
  assert.equal(textOf(titleNodes[0]), '部署 502 排查')
  assert.equal(titleNodes[0].props['data-mailbox-thread-title-state'], 'none', '生成成功不需要角标')
  assert.equal(titleNodes[0].props.title, '部署 502 排查', '悬停显示完整标题(长标题在列表里被省略号截断)')
  assert.equal(findAllByAttr(page.tree, 'data-mailbox-title-pending').length, 0)
  assert.equal(findAllByAttr(page.tree, 'data-mailbox-title-failed').length, 0)
  assert.equal(textOf(rows[0]).includes('部署 502 排查'), true)
  // 摘要行(listSnippet)仍然显示最后一条消息的首行 —— 那是"最后一句",不是标题;
  // 标题节点本身必须是生成出来的短标题(上面已断言),不能是正文首行。
  assert.notEqual(textOf(titleNodes[0]), '部署脚本报了 502,日志里是网关超时,帮我看看怎么修')
})

test('短标题③:生成中 → 「生成中」角标(次要色)+ 说清不占对话轮次的 tooltip', async () => {
  const base = thread('m-1-0001', '正文首行', 'open', [{ role: 'user', text: '正文首行', at: 2000 }])
  const page = await mountPage({ threads: [{ ...base, title: '正文首行', titleSource: 'pending' }] })
  const badges = findAllByAttr(page.tree, 'data-mailbox-title-pending')
  assert.equal(badges.length, 1)
  assert.equal(textOf(badges[0]), '生成中')
  assert.match(String(badges[0].props.title), /生成短标题/u)
  assert.match(String(badges[0].props.title), /不占对话轮次/u)
  assert.equal(badges[0].props.style.color, page.exported.__internals.styles.badgeMuted.color, '生成中不应该用告警色')
})

test('短标题④:生成失败 → 「标题失败」角标 + tooltip 里带真实原因(不静默失败)', async () => {
  const base = thread('m-1-0001', '正文首行', 'open', [{ role: 'user', text: '正文首行', at: 2000 }])
  const page = await mountPage({ threads: [{ ...base, title: '正文首行', titleSource: 'fallback', titleError: 'max-tokens' }] })
  const badges = findAllByAttr(page.tree, 'data-mailbox-title-failed')
  assert.equal(badges.length, 1)
  assert.equal(textOf(badges[0]), '标题失败')
  assert.match(String(badges[0].props.title), /max-tokens/u, 'tooltip 要说清为什么')
  assert.match(String(badges[0].props.title), /正文首行/u)
  assert.equal(badges[0].props.style.color, page.exported.__internals.styles.badgeWarn.color, '失败用告警色')
  // 失败时标题仍然是兜底标题(串永远有标题,不会空)
  const titleNodes = findAll(page.tree, (node) => node.props !== undefined && node.props['data-mailbox-thread-title-state'] !== undefined)
  assert.equal(textOf(titleNodes[0]), '正文首行')
})

test('短标题⑤:搜索既能命中生成的标题,也能命中原来的主题', async () => {
  const base = thread('m-1-0001', '部署脚本报错', 'open', [{ role: 'user', text: '部署脚本报错了', at: 2000 }])
  const threads = [{ ...base, title: '网关超时排查', titleSource: 'generated' }]
  const byTitle = await mountPage({ threads })
  byTitle.type('data-mailbox-search', '网关')
  assert.equal(byAttr(byTitle.tree, 'data-mailbox-thread').length, 1, '标题里的词要能搜到')
  const bySubject = await mountPage({ threads })
  bySubject.type('data-mailbox-search', '部署脚本')
  assert.equal(byAttr(bySubject.tree, 'data-mailbox-thread').length, 1, '原来的主题仍然能搜到')
  const missing = await mountPage({ threads })
  missing.type('data-mailbox-search', '不存在的词')
  assert.equal(byAttr(missing.tree, 'data-mailbox-thread').length, 0)
})

test('短标题⑥:详情标题用显示标题;失败的角标在详情里也挂着', async () => {
  const base = thread('m-1-0001', '正文首行很长很长', 'open', [{ role: 'user', text: '正文首行很长很长', at: 2000 }])
  const page = await mountPage({ threads: [{ ...base, title: '生成出来的短标题', titleSource: 'generated' }] })
  page.click('data-mailbox-thread')
  const head = one(page.tree, 'data-mailbox-detail')
  const titleNode = findAll(head, (node) => node.props !== undefined && node.props['data-mailbox-detail-title-state'] !== undefined)[0]
  assert.ok(titleNode !== undefined, '详情里要有标题节点')
  assert.equal(textOf(titleNode), '生成出来的短标题')
  assert.equal(titleNode.props.title, '生成出来的短标题')
  const failed = await mountPage({ threads: [{ ...base, title: '正文首行很长很长', titleSource: 'fallback', titleError: 'timeout' }] })
  failed.click('data-mailbox-thread')
  const detail = one(failed.tree, 'data-mailbox-detail')
  const badges = findAllByAttr(detail, 'data-mailbox-title-failed')
  assert.equal(badges.length, 1, '详情标题旁边也要有「标题失败」角标')
  assert.match(String(badges[0].props.title), /timeout/u)
})

test('短标题⑦:布局护栏 —— 长标题在列表里省略号截断、在详情里能折行,不会撑破右栏', async () => {
  const spec = await loadBundle()
  const runtime = createReactRuntime()
  const exported = spec.factory(() => runtime.react)
  const styles = exported.__internals.styles
  assert.equal(styles.listSubject.whiteSpace, 'nowrap')
  assert.equal(styles.listSubject.textOverflow, 'ellipsis')
  assert.equal(styles.listSubject.overflow, 'hidden')
  assert.equal(styles.detailSubject.minWidth, 0, 'flex 子项必须能收缩')
  assert.equal(styles.detailSubject.maxWidth, '100%')
  assert.equal(styles.detailSubject.overflowWrap, 'anywhere', '超长无空格标题也能折行')
  // 角标必须待在 meta 行(标题行只留文字),否则长标题会把角标挤出去
  const longTitle = '标'.repeat(120)
  const base = thread('m-1-0001', '正文', 'open', [{ role: 'user', text: '正文', at: 2000 }])
  const page = await mountPage({ threads: [{ ...base, title: longTitle, titleSource: 'fallback', titleError: 'max-tokens' }] })
  const row = byAttr(page.tree, 'data-mailbox-thread')[0]
  const metaRow = findAll(row, (node) => node.props !== undefined && node.props.style !== undefined && node.props.style.flexWrap === 'wrap')[0]
  assert.ok(metaRow !== undefined, '角标所在的那一行允许换行')
  assert.equal(textOf(metaRow).includes('标题失败'), true)
})

test('短标题⑧:signatureOf 把标题算进指纹(否则新帧一到、乐观回执压着,标题永远不出现)', async () => {
  const spec = await loadBundle()
  const runtime = createReactRuntime()
  const exported = spec.factory(() => runtime.react)
  const { signatureOf } = exported.__internals
  const base = thread('m-1-0001', '正文', 'open', [{ role: 'user', text: '正文', at: 2000 }])
  const pending = signatureOf([{ ...base, title: '正文', titleSource: 'pending' }])
  const generated = signatureOf([{ ...base, title: '生成标题', titleSource: 'generated' }])
  assert.notEqual(pending, generated, '标题到了指纹必须变')
  assert.equal(signatureOf([base]), signatureOf([{ ...base }]), '同一份数据两次一致')
})

// ── 2026-12-14:置顶的「未读」组(不参与时间排序) ──────────────────────────
//
// 用户原话:「改信箱插件,把未读的单独一组置顶,不参与时间排序」。
// 这批测「一条串到底落在哪个组」:未读的进置顶组、三个时间组里**一条都不能留**;
// 读掉之后回到它该在的时间组;折叠记忆 / 搜索强制展开 / 空组不渲染跟三个时间组同一套。

/**
 * 造一条「模型回过、但已读坐标停在问句」的串(= 有未读)。
 * @param {string} id 串 id。
 * @param {string} subject 主题。
 * @param {string} status 状态。
 * @param {number} hoursAgo 多少小时前。
 * @param {number} [replied] 模型回了几条(缺省 1 = 1 条未读)。
 * @returns {object} 串。
 */
function threadAgedUnread(id, subject, status, hoursAgo, replied = 1) {
  const at = Date.now() - Math.round(hoursAgo * HOUR_MS)
  const messages = [{ role: 'user', text: '问 ' + subject, at }]
  for (let index = 0; index < replied; index += 1) {
    messages.push({ role: 'model', text: '回复 ' + String(index + 1) + ' ' + subject, at: at + index + 1 })
  }
  return thread(id, subject, status, messages)
}

/** 当前渲染出来的组键(按渲染顺序)。 */
function groupKeys(tree) {
  return byAttr(tree, 'data-mailbox-group').map((node) => node.props['data-mailbox-group'])
}

/** 某个组里的串行 id(按渲染顺序;组没渲染 / 被折叠时给空数组)。 */
function groupThreadIds(tree, key) {
  const group = findAll(tree, (node) => node.props !== undefined && node.props['data-mailbox-group'] === key)[0]
  if (group === undefined) return []
  return byAttr(group, 'data-mailbox-thread').map((node) => node.props['data-mailbox-thread'])
}

/** 组标题的可见文本(去掉最前面的折叠箭头)。 */
function groupLabelText(node) {
  return textOf(node).replace(/^[▸▾]/u, '')
}

test('未读组(纯函数):有未读的进 unread 组且不再进时间组;没有未读表时仍是三个时间组', async () => {
  const spec = await loadBundle()
  const helpers = spec.factory(() => createReactRuntime().react).__internals
  const now = 1_800_000_000_000
  const make = (id, hours) => ({
    thread: thread(id, id, 'open', [{ role: 'user', text: id, at: now - hours * HOUR_MS }]),
  })
  const entries = [make('a', 1), make('b', 30), make('c', 8 * 24), make('d', 2)]
  const unreadByThread = { a: 1, c: 2 }
  const groups = helpers.groupThreadEntries(entries, { now, unreadByThread })
  assert.deepEqual(groups.map((group) => [group.key, group.count]), [['unread', 2], ['day', 1], ['week', 1]])
  // 未读组在最前;组内保持入参顺序(调用方 filterThreads 已按最后消息从新到旧排好,分组不重排)
  assert.deepEqual(groups[0].entries.map((entry) => entry.thread.id), ['a', 'c'])
  assert.equal(groups[0].label, '未读')
  // 时间组里绝不能出现未读串 —— 这就是「不重复出现」那条要求的机器口径
  assert.equal(
    groups.slice(1).some((group) => group.entries.some((entry) => unreadByThread[entry.thread.id] > 0)),
    false,
  )
  // 没有未读表(缺省 / 坏数据)时行为与改动前一致:三个时间组,顺序不变
  assert.deepEqual(helpers.groupThreadEntries(entries, { now }).map((group) => group.key), ['day', 'week', 'old'])
  // 0 / 非数字 / 不存在的串 id 都不算未读
  const zeros = helpers.groupThreadEntries(entries, { now, unreadByThread: { a: 0, b: 'x', nope: 3 } })
  assert.deepEqual(zeros.map((group) => group.key), ['day', 'week', 'old'])
})

test('未读串只出现在置顶的「未读」组:组内按最后消息从新到旧、默认展开、标题带条数', async () => {
  const uOld = threadAgedUnread('m-u-old', '八天前问的', 'open', 8 * 24)
  const uMid = threadAgedUnread('m-u-mid', '一天半前问的', 'open', 30)
  const uNew = threadAgedUnread('m-u-new', '一小时前问的', 'open', 1)
  const read = threadAged('m-read', '已经读过的', 'open', 2)
  const page = await mountPage({
    threads: [uOld, uMid, uNew, read],
    store: marksStore({
      'm-u-old': markAt(uOld, 0),
      'm-u-mid': markAt(uMid, 0),
      'm-u-new': markAt(uNew, 0),
    }),
  })
  assert.deepEqual(groupKeys(page.tree), ['unread', 'day'], '未读组置顶;七天内 / 更久之前里没有别的串')
  // 三条未读串无论多老都在未读组;组内仍按最后一条消息从新到旧
  assert.deepEqual(groupThreadIds(page.tree, 'unread'), ['m-u-new', 'm-u-mid', 'm-u-old'])
  assert.deepEqual(groupThreadIds(page.tree, 'day'), ['m-read'], '已读的那条还在「一天内」')
  const head = groupToggles(page.tree)[0]
  assert.equal(head.props['data-mailbox-group-toggle'], 'unread')
  assert.equal(head.props['data-mailbox-group-collapsed'], '0', '未读组默认展开')
  assert.equal(head.props['data-mailbox-group-count'], '3')
  assert.equal(head.props['data-mailbox-group-unread-total'], '3')
  assert.match(groupLabelText(head), /^未读（3）/u, '组标题 =「未读」+ 条数')
  // 未读总数 == 串数 ⇒ 不挂「共 N 条」徽标(两个数字一样,纯噪音)
  assert.equal(byAttr(head, 'data-mailbox-group-unread').length, 0)
  // 一条串只出现一次:四个 id 不重不漏
  assert.deepEqual(visibleThreadIds(page.tree).sort(), ['m-read', 'm-u-mid', 'm-u-new', 'm-u-old'].sort())
})

test('读完之后:从「未读」组消失、回到它该在的时间组(不重复、不丢失)', async () => {
  const dayUnread = threadAgedUnread('m-day-u', '今天问的', 'open', 2)
  const weekUnread = threadAgedUnread('m-week-u', '昨天问的', 'open', 30)
  const page = await mountPage({
    threads: [dayUnread, weekUnread],
    store: marksStore({ 'm-day-u': markAt(dayUnread, 0), 'm-week-u': markAt(weekUnread, 0) }),
  })
  assert.deepEqual(groupKeys(page.tree), ['unread'])
  assert.deepEqual(groupThreadIds(page.tree, 'unread'), ['m-day-u', 'm-week-u'])

  // 点开「今天」那条 = 记已读 → 未读清零 → 下一次渲染落回「一天内」
  byAttr(page.tree, 'data-mailbox-thread')
    .find((node) => node.props['data-mailbox-thread'] === 'm-day-u').props.onClick()
  page.rerender()
  assert.deepEqual(groupKeys(page.tree), ['unread', 'day'], '还有一条未读 ⇒ 未读组还在;读掉的那条回了「一天内」')
  assert.deepEqual(groupThreadIds(page.tree, 'unread'), ['m-week-u'], '读掉的不再留在未读组')
  assert.deepEqual(groupThreadIds(page.tree, 'day'), ['m-day-u'], '回到它该在的时间组')
  assert.equal(visibleThreadIds(page.tree).filter((id) => id === 'm-day-u').length, 1, '只出现一次,不重复')
  const stored = JSON.parse(page.store.get('dsh.mailbox.read:s-1'))
  assert.equal(stored['m-day-u'].id, dayUnread.messages[1].id, '已读坐标 = 最后一条消息')

  // 再读掉「昨天」那条:没有未读了 ⇒ 整组不渲染;它落回「七天内」(默认折叠,行不在 DOM 里但组在)
  byAttr(page.tree, 'data-mailbox-thread')
    .find((node) => node.props['data-mailbox-thread'] === 'm-week-u').props.onClick()
  page.rerender()
  assert.deepEqual(groupKeys(page.tree), ['day', 'week'], '没有未读 ⇒ 未读组整组消失')
  assert.deepEqual(groupThreadIds(page.tree, 'day'), ['m-day-u'])
  assert.deepEqual(groupThreadIds(page.tree, 'week'), [], '七天内默认折叠,行不渲染')
  const weekHead = groupToggles(page.tree).find((node) => node.props['data-mailbox-group-toggle'] === 'week')
  assert.equal(weekHead.props['data-mailbox-group-count'], '1', '那条串仍在「七天内」的计数里,没丢')
  // 页面上不再有任何「未读」组与未读徽标(右栏那个「标为未读」按钮不算,它是操作不是提示)
  assert.equal(textOf(page.tree).includes('未读（'), false, '不留「未读（0）」的空标题')
  assert.equal(byAttr(page.tree, 'data-mailbox-group-unread').length, 0)
  assert.equal(byAttr(page.tree, 'data-mailbox-thread-unread-badge').length, 0)
  assert.equal(byAttr(page.tree, 'data-mailbox-unread-total').length, 0)
})

test('手动「标为未读」(强制未读)也算未读:进置顶组,点开后回到时间组', async () => {
  const t = thread('m-1', '本来已读', 'open', [
    { role: 'user', text: '问', at: 100 },
    { role: 'model', text: '答', at: 150 },
  ])
  const page = await mountPage({ threads: [t] })
  // 首见补已读 ⇒ 默认没有未读组
  assert.deepEqual(groupKeys(page.tree), ['day'])
  page.click('data-mailbox-thread')
  assert.equal(one(page.tree, 'data-mailbox-thread').props['data-mailbox-thread-unread'], '0')
  page.click('data-mailbox-mark-unread')
  assert.deepEqual(groupKeys(page.tree), ['unread'], '强制未读也进置顶组')
  assert.deepEqual(groupThreadIds(page.tree, 'unread'), ['m-1'])
  assert.equal(one(page.tree, 'data-mailbox-thread').props['data-mailbox-thread-unread'], '1')
  assert.equal(JSON.parse(page.store.get('dsh.mailbox.read:s-1'))['m-1'].forced, true, '写的是强制未读标记')
  // 再点这一行 = 读过 ⇒ 强制标记被清掉,回到它该在的时间组
  page.click('data-mailbox-thread')
  assert.deepEqual(groupKeys(page.tree), ['day'])
  assert.deepEqual(visibleThreadIds(page.tree), ['m-1'])
  assert.equal(JSON.parse(page.store.get('dsh.mailbox.read:s-1'))['m-1'].forced === true, false)
})

test('没有未读时整组不渲染:连「未读（0）」的标题都不出现', async () => {
  const none = await mountPage({
    threads: [threadAged('m-day-1', '今天', 'open', 2), threadAged('m-week-1', '这周', 'open', 30)],
  })
  assert.deepEqual(groupKeys(none.tree), ['day', 'week'])
  assert.equal(textOf(none.tree).includes('未读（0）'), false)
  assert.equal(one(none.tree, 'data-mailbox-list').props['data-mailbox-groups'], '2')
  // 唯一一条未读读掉之后,标题也跟着消失(不是留个空的)
  const unreadThread = threadAgedUnread('m-1', '唯一一条未读', 'open', 2)
  const page = await mountPage({
    threads: [unreadThread],
    store: marksStore({ 'm-1': markAt(unreadThread, 0) }),
  })
  assert.deepEqual(groupKeys(page.tree), ['unread'])
  page.click('data-mailbox-thread')
  assert.deepEqual(groupKeys(page.tree), ['day'])
  assert.equal(textOf(page.tree).includes('未读（'), false)
})

test('未读组默认展开、折叠状态记住:与其他三组同一个 localStorage 键,多了 unread 分支', async () => {
  const unreadThread = threadAgedUnread('m-1', '有未读', 'open', 2)
  const store = marksStore({ 'm-1': markAt(unreadThread, 0) })
  const page = await mountPage({ store, threads: [unreadThread] })
  assert.deepEqual(groupKeys(page.tree), ['unread'])
  assert.deepEqual(visibleThreadIds(page.tree), ['m-1'], '默认展开')
  page.click('data-mailbox-group-toggle', 0)
  assert.equal(groupToggles(page.tree)[0].props['data-mailbox-group-collapsed'], '1', '点标题能收起')
  assert.deepEqual(visibleThreadIds(page.tree), [])
  assert.deepEqual(
    JSON.parse(store.get('dsh.mailbox.groups:s-1')),
    { unread: true, day: false, week: true, old: true },
    '四组写同一个键',
  )
  // 切页签(卸载再挂载)回来:还是折叠的
  const again = await page.remount()
  assert.deepEqual(groupKeys(again.tree), ['unread'], '折叠只收行,标题留着')
  assert.equal(groupToggles(again.tree)[0].props['data-mailbox-group-collapsed'], '1')
  assert.deepEqual(visibleThreadIds(again.tree), [])
  again.click('data-mailbox-group-toggle', 0)
  assert.deepEqual(visibleThreadIds(again.tree), ['m-1'], '手动展开又回来')
})

test('搜索时未读组强制展开;清空搜索恢复用户折叠的状态', async () => {
  const u1 = threadAgedUnread('m-1', '关键词 今天', 'open', 2)
  const u2 = threadAgedUnread('m-2', '关键词 昨天', 'open', 30)
  const d = threadAged('m-3', '关键词 已读', 'open', 3)
  const store = marksStore({ 'm-1': markAt(u1, 0), 'm-2': markAt(u2, 0) })
  const page = await mountPage({ store, threads: [u1, u2, d] })
  page.click('data-mailbox-group-toggle', 0)
  assert.deepEqual(visibleThreadIds(page.tree), ['m-3'], '先手动收起未读组')
  const remembered = store.get('dsh.mailbox.groups:s-1')
  page.type('data-mailbox-search', '关键词')
  assert.equal(groupToggles(page.tree)[0].props['data-mailbox-group-toggle'], 'unread')
  assert.equal(groupToggles(page.tree)[0].props['data-mailbox-group-collapsed'], '0', '搜索时强制展开')
  assert.equal(groupToggles(page.tree)[0].props['aria-disabled'], 'true', '搜索期间标题只作标签')
  assert.deepEqual(groupThreadIds(page.tree, 'unread'), ['m-1', 'm-2'])
  // 搜索期间点标题不折叠、也不写记忆(否则清空搜索后回不到原样)
  page.click('data-mailbox-group-toggle', 0)
  assert.equal(store.get('dsh.mailbox.groups:s-1'), remembered)
  assert.equal(groupToggles(page.tree)[0].props['data-mailbox-group-collapsed'], '0')
  page.type('data-mailbox-search', '')
  assert.equal(groupToggles(page.tree)[0].props['data-mailbox-group-collapsed'], '1', '清空后回到用户折叠的状态')
  assert.deepEqual(visibleThreadIds(page.tree), ['m-3'])
})

test('未读组标题:条数 = 串数;未读总数多于串数时才补「共 N 条」徽标', async () => {
  const single = threadAgedUnread('m-1', '一条未读', 'open', 2, 1)
  const multi = threadAgedUnread('m-2', '两条未读', 'open', 3, 2)
  const page = await mountPage({
    threads: [single, multi],
    store: marksStore({ 'm-1': markAt(single, 0), 'm-2': markAt(multi, 0) }),
  })
  const head = groupToggles(page.tree)[0]
  assert.equal(head.props['data-mailbox-group-count'], '2', '条数 = 串数')
  assert.equal(head.props['data-mailbox-group-unread-total'], '3', '未读总数 = 1 + 2')
  assert.match(groupLabelText(head), /^未读（2）/u)
  const badge = one(head, 'data-mailbox-group-unread')
  assert.equal(badge.props['data-mailbox-group-unread'], '3')
  assert.match(textOf(badge), /共 3 条/u, '3 条未读塞在 2 条串里,才值得再写一句')
})

// ── 2026-12-15:「创建任务」按钮(发送旁边) + 展开→收起 overflow 简写回归 ─────

test('布局⑪:「创建任务」在「发送」旁边 —— 收起态与展开态各恰好一颗,顺序固定', async () => {
  const page = await mountPage({
    threads: [thread('m-1-1', '甲', 'open', [{ role: 'user', text: 'x', at: 100 }])],
  })
  page.click('data-mailbox-thread')
  const composer = () => one(page.tree, 'data-mailbox-composer')
  const row = composer().children.find((node) => node.props && node.props.key === 'row')
  assert.ok(row)
  assert.deepEqual(
    row.children.filter((node) => node && node.props).map((node) => node.props.key),
    ['input', 'expand', 'create-task', 'send'],
    '收起态:输入框 → 展开 → 创建任务 → 发送',
  )
  assert.equal(textOf(one(page.tree, 'data-mailbox-reply-create-task')), '创建任务')
  assert.equal(byAttr(page.tree, 'data-mailbox-reply-send').length, 1)

  page.click('data-mailbox-reply-expand')
  const footer = composer().children.filter((node) => node !== null && node !== undefined).pop()
  assert.deepEqual(
    footer.children.filter((node) => node !== null && node !== undefined).map((node) => node.props.key),
    ['hint', 'spacer', 'collapse', 'create-task', 'send'],
    '展开态:提示 → 弹簧 → 收起 → 创建任务 → 发送',
  )
  assert.equal(byAttr(page.tree, 'data-mailbox-reply-create-task').length, 1, '展开态也有(且只有)一颗')
  assert.equal(byAttr(page.tree, 'data-mailbox-reply-send').length, 1)

  // 样式:与「发送」同字号同高(上下 padding 都是 5px),但要次一级(描边 + 透明底,不是主按钮的淡填充)
  const task = one(page.tree, 'data-mailbox-reply-create-task')
  const send = one(page.tree, 'data-mailbox-reply-send')
  assert.equal(task.props.style.fontSize, send.props.style.fontSize)
  assert.equal(task.props.style.lineHeight, send.props.style.lineHeight)
  assert.equal(task.props.style.padding, '5px 10px')
  assert.equal(task.props.style.background, 'transparent')
  assert.equal(task.props.style.flex, '0 0 auto')
  assert.equal(task.props.title.includes('任务板'), true)
})

test('「创建任务」:同一串同一正文照常发出,只有请求体多 createTask:true;普通「发送」不带', async () => {
  const page = await mountPage({
    threads: [thread('m-1-1', '甲', 'open', [{ role: 'user', text: 'x', at: 100 }])],
  })
  page.click('data-mailbox-thread')
  const writes = () => page.fetchLog.calls.filter((call) => call.url === '/api/mailbox/write')
  page.type('data-mailbox-reply-input', '第一句,普通发送')
  page.click('data-mailbox-reply-send')
  await new Promise((resolve) => setTimeout(resolve, 0))
  page.rerender()
  assert.equal(writes().length, 1)
  const plain = JSON.parse(String(writes()[0].body))
  assert.equal(plain.op, 'append-message')
  assert.equal(plain.text, '第一句,普通发送')
  assert.equal('createTask' in plain, false, '普通发送一个字节都不变')

  page.type('data-mailbox-reply-input', '第二句,请建成任务')
  page.click('data-mailbox-reply-create-task')
  await new Promise((resolve) => setTimeout(resolve, 0))
  page.rerender()
  assert.equal(writes().length, 2)
  const flagged = JSON.parse(String(writes()[1].body))
  assert.equal(flagged.op, 'append-message')
  assert.equal(flagged.threadId, 'm-1-1')
  assert.equal(flagged.text, '第二句,请建成任务')
  assert.equal(flagged.createTask, true)
  assert.deepEqual(flagged.images, [])
  assert.equal(textOf(one(page.tree, 'data-mailbox-flash')).includes('主会话收到了'), true)
  assert.equal(textOf(one(page.tree, 'data-mailbox-flash')).includes('任务'), true)
  assert.equal(page.store.has('dsh.mailbox.reply:s-1:m-1-1'), false, '发完照旧清草稿')
})

test('展开态点「创建任务」:照常带 createTask:true 发出去,发完照旧收起并清草稿', async () => {
  const page = await mountPage({
    threads: [thread('m-1-1', '甲', 'open', [{ role: 'user', text: 'x', at: 100 }])],
  })
  page.click('data-mailbox-thread')
  page.type('data-mailbox-reply-input', '展开着也建任务')
  page.click('data-mailbox-reply-expand')
  assert.equal(one(page.tree, 'data-mailbox-composer').props['data-mailbox-reply-expanded'], '1')
  page.click('data-mailbox-reply-create-task')
  await new Promise((resolve) => setTimeout(resolve, 0))
  page.rerender()
  const write = page.fetchLog.calls.find((call) => call.url === '/api/mailbox/write')
  const payload = JSON.parse(String(write.body))
  assert.equal(payload.createTask, true)
  assert.equal(payload.text, '展开着也建任务')
  assert.equal(one(page.tree, 'data-mailbox-composer').props['data-mailbox-reply-expanded'], '0')
  assert.equal(one(page.tree, 'data-mailbox-reply-input').props.value, '')
})

test('「创建任务」防连点:请求还在飞时第二下被 busy 闸挡住(只发一条消息)', async () => {
  const page = await mountPage({
    threads: [thread('m-1-1', '甲', 'open', [{ role: 'user', text: 'x', at: 100 }])],
  })
  page.click('data-mailbox-thread')
  page.type('data-mailbox-reply-input', '只该有一条')
  page.click('data-mailbox-reply-create-task')
  assert.equal(one(page.tree, 'data-mailbox-reply-create-task').props.disabled, true)
  page.click('data-mailbox-reply-create-task')
  await new Promise((resolve) => setTimeout(resolve, 0))
  page.rerender()
  const writes = page.fetchLog.calls.filter((call) => call.url === '/api/mailbox/write')
  assert.equal(writes.length, 1, '同一消息只会发一次(也就只带一条建任务指令)')
})

test('正文为空点「创建任务」:提示回复是空的,不发请求也不建任务', async () => {
  const page = await mountPage({
    threads: [thread('m-1-1', '甲', 'open', [{ role: 'user', text: 'x', at: 100 }])],
  })
  page.click('data-mailbox-thread')
  page.click('data-mailbox-reply-create-task')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(page.fetchLog.calls.filter((call) => call.url === '/api/mailbox/write').length, 0)
  assert.equal(textOf(one(page.tree, 'data-mailbox-error')).includes('回复是空的'), true)
})

test('回车不是「创建任务」:两个状态里按回车都不发请求(也没有新增键盘提交)', async () => {
  const page = await mountPage({
    threads: [thread('m-1-1', '甲', 'open', [{ role: 'user', text: 'x', at: 100 }])],
  })
  page.click('data-mailbox-thread')
  page.type('data-mailbox-reply-input', '回车只换行')
  one(page.tree, 'data-mailbox-composer').props.onKeyDown({ key: 'Enter', preventDefault() {} })
  page.rerender()
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(page.fetchLog.calls.filter((call) => call.url === '/api/mailbox/write').length, 0)
  assert.equal(one(page.tree, 'data-mailbox-reply-input').props.onKeyDown, undefined)

  page.click('data-mailbox-reply-expand')
  one(page.tree, 'data-mailbox-composer').props.onKeyDown({ key: 'Enter', preventDefault() {} })
  page.rerender()
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(page.fetchLog.calls.filter((call) => call.url === '/api/mailbox/write').length, 0)
  assert.equal(one(page.tree, 'data-mailbox-composer').props['data-mailbox-reply-expanded'], '1')
})

test('布局回归(2026-12-15):messagesCompressed 用 overflowY/overflowX 长写,不许用 overflow 简写', async () => {
  const spec = await loadBundle()
  const S = spec.factory(() => createReactRuntime().react).__internals.styles
  // 现场事故:简写 overflow:'hidden' 会让 React 在收起时留下 overflow:visible(S.messages 的 overflowY/overflowX
  // 是长写 → 移除简写时被冲掉)→ 消息正文溢出画到 composer 上。两边必须是同一对长写。
  assert.equal('overflow' in S.messagesCompressed, false, '不能再写 overflow 简写')
  assert.equal(S.messagesCompressed.overflowY, 'hidden')
  assert.equal(S.messagesCompressed.overflowX, 'hidden')
  assert.equal(S.messages.overflowY, 'auto')
  assert.equal(S.messages.overflowX, 'hidden')
  assert.equal('overflow' in S.messages, false)
})

// ── 2026-12-15(用户:「信箱-写新串-收起按钮的行为有问题,会直接关闭卡片,给它隐藏了」) ──

test('写新串表单隐藏「收起」:动作行只渲染「发到信箱 / 丢弃草稿」,不渲染空位', async () => {
  const page = await mountPage()
  page.click('data-mailbox-new')
  const form = one(page.tree, 'data-mailbox-form')
  assert.equal(byAttr(page.tree, 'data-mailbox-form-cancel').length, 0, '旧「收起」按钮的节点一个都不该有')
  assert.deepEqual(
    findAll(form, (node) => node.type === 'button').map(textOf),
    ['发到信箱', '丢弃草稿'],
    '动作行只剩发送和丢弃草稿',
  )
  assert.equal(textOf(form).includes('收起'), false, '表单里没有「收起」字样')
  assert.equal(
    findAll(form, (node) => node.props && node.props.style && (node.props.style.display === 'none' || node.props.style.visibility === 'hidden')).length,
    0,
    '不能是 display:none / visibility:hidden 留空位',
  )
  assert.equal(one(page.tree, 'data-mailbox-page').props['data-mailbox-form-open'], '1', '表单仍开着')
  assert.equal(byAttr(page.tree, 'data-mailbox-form-send').length, 1, '发送入口还在')
  assert.equal(byAttr(page.tree, 'data-mailbox-form-discard').length, 1, '丢弃草稿入口还在')
  // 左栏那颗入口不动:表单开着时仍叫「收起」,仍是主要的关闭途径
  assert.equal(textOf(one(page.tree, 'data-mailbox-new')), '收起', '左栏入口不改')
})

test('隐藏「收起」后表单默认关、左栏入口仍能关闭并保草稿;再开还在,重挂载有草稿自动展开', async () => {
  const page = await mountPage()
  assert.equal(one(page.tree, 'data-mailbox-page').props['data-mailbox-form-open'], '0', '无草稿时默认关闭')
  assert.equal(byAttr(page.tree, 'data-mailbox-form').length, 0)
  assert.equal(textOf(one(page.tree, 'data-mailbox-new')), '写新串')
  page.click('data-mailbox-new')
  page.type('data-mailbox-form-text', '写到一半')
  assert.equal(one(page.tree, 'data-mailbox-page').props['data-mailbox-form-open'], '1')
  page.click('data-mailbox-new')
  assert.equal(one(page.tree, 'data-mailbox-page').props['data-mailbox-form-open'], '0', '左栏入口仍能关表单')
  assert.equal(byAttr(page.tree, 'data-mailbox-form').length, 0, '关掉后整张卡片不渲染')
  assert.equal(byAttr(page.tree, 'data-mailbox-detail-empty').length, 1)
  assert.equal(JSON.parse(page.store.get('dsh.mailbox.draft:s-1')).text, '写到一半', '关闭不丢草稿')
  page.click('data-mailbox-new')
  assert.equal(one(page.tree, 'data-mailbox-form-text').props.value, '写到一半', '再开草稿还在')
  const remounted = await page.remount()
  assert.equal(one(remounted.tree, 'data-mailbox-page').props['data-mailbox-form-open'], '1', '有草稿回来仍自动展开(既有行为)')
  assert.equal(one(remounted.tree, 'data-mailbox-form-text').props.value, '写到一半')
})

test('隐藏「收起」后仍能取消/退出表单:点串自动关(草稿不丢),窄屏「‹ 返回」也还在', async () => {
  const page = await mountPage({ threads: [thread('m-1-1', '甲', 'open', [{ role: 'user', text: 'x', at: 100 }])] })
  page.click('data-mailbox-new')
  page.type('data-mailbox-form-text', '先写着')
  page.click('data-mailbox-thread')
  assert.equal(one(page.tree, 'data-mailbox-page').props['data-mailbox-form-open'], '0', '点串仍会把表单收掉')
  assert.equal(byAttr(page.tree, 'data-mailbox-detail').length, 1)
  assert.equal(JSON.parse(page.store.get('dsh.mailbox.draft:s-1')).text, '先写着', '点串不丢草稿')

  const narrow = await mountPage({ narrow: true })
  narrow.click('data-mailbox-new')
  assert.equal(byAttr(narrow.tree, 'data-mailbox-list-pane').length, 0, '窄屏表单单独一屏')
  assert.equal(byAttr(narrow.tree, 'data-mailbox-back').length, 1)
  narrow.click('data-mailbox-back')
  assert.equal(one(narrow.tree, 'data-mailbox-page').props['data-mailbox-form-open'], '0', '窄屏「‹ 返回」仍能关表单')
  assert.equal(byAttr(narrow.tree, 'data-mailbox-list-pane').length, 1)
})

test('隐藏「收起」不影响回复输入框:展开 / 收起按钮与 Esc 都在、都能收', async () => {
  const page = await mountPage({ threads: [thread('m-1-1', '甲', 'open', [{ role: 'user', text: 'x', at: 100 }])] })
  page.click('data-mailbox-thread')
  assert.equal(byAttr(page.tree, 'data-mailbox-reply-expand').length, 1, '回复框的展开按钮还在')
  assert.equal(byAttr(page.tree, 'data-mailbox-reply-collapse').length, 0, '收起态没有底部「收起」')
  page.click('data-mailbox-reply-expand')
  assert.equal(one(page.tree, 'data-mailbox-composer').props['data-mailbox-reply-expanded'], '1')
  assert.equal(byAttr(page.tree, 'data-mailbox-reply-collapse').length, 1, '回复框的收起按钮还在')
  assert.equal(textOf(one(page.tree, 'data-mailbox-reply-collapse')), '收起')
  page.click('data-mailbox-reply-collapse')
  assert.equal(one(page.tree, 'data-mailbox-composer').props['data-mailbox-reply-expanded'], '0', '点回复框的收起仍能收回一行')
  page.click('data-mailbox-reply-expand')
  one(page.tree, 'data-mailbox-composer').props.onKeyDown({ key: 'Escape', preventDefault() {} })
  page.rerender()
  assert.equal(one(page.tree, 'data-mailbox-composer').props['data-mailbox-reply-expanded'], '0', 'Esc 仍能收起回复框')
})

// ── 2026-12-15:视图记忆(切到别的页签再切回来,显示上次打开的东西) ───────────

/** 读出落盘的视图记忆(没写过给 undefined,方便断言「没写」)。 */
function viewMemoryOf(page, sessionId = 's-1') {
  const raw = page.store.get('dsh.mailbox.view:' + sessionId)
  return raw === undefined ? undefined : JSON.parse(raw)
}

/** 把左栏目录的 ref 接到假节点上(它初值是 undefined,不参与 attachScroller 的 null 认领)。 */
function attachListScroller(page, node) {
  const targets = page.runtime.cells.filter((cell) => cell.kind === 'ref' && cell.value.current === undefined)
  assert.equal(targets.length, 1, '应当恰好有一个 undefined 初值的 ref(左栏目录),实际 ' + targets.length)
  targets[0].value.current = node
  return node
}

test('视图记忆纯函数:键按会话隔离、坏数据 / 脏字段回默认、补丁不动未提字段', async () => {
  const store = new Map()
  const page = await mountPage({ store })
  const M = page.exported.__internals
  assert.equal(M.VIEW_KEY_PREFIX, 'dsh.mailbox.view:')
  assert.equal(M.viewMemoryKeyOf('s-1'), 'dsh.mailbox.view:s-1')
  assert.deepEqual(M.readViewMemory('s-1'), { scope: 'open', query: '', threadId: '', scrollTop: -1, listScrollTop: 0 })

  // 按会话分开存,互不覆盖
  M.writeViewMemory('s-1', { scope: 'closed', query: '关键字', threadId: 'm-1', scrollTop: 320.5, listScrollTop: 80 })
  M.writeViewMemory('s-2', { scope: 'all', query: '别的', threadId: 'm-2', scrollTop: 12, listScrollTop: 0 })
  assert.deepEqual(M.readViewMemory('s-1'), { scope: 'closed', query: '关键字', threadId: 'm-1', scrollTop: 320.5, listScrollTop: 80 })
  assert.deepEqual(M.readViewMemory('s-2'), { scope: 'all', query: '别的', threadId: 'm-2', scrollTop: 12, listScrollTop: 0 })
  assert.equal(JSON.parse(store.get('dsh.mailbox.view:s-1')).scope, 'closed')

  // 补丁只改提到的字段,其余原样保留(包括滚动位置)
  M.patchViewMemory('s-1', { query: '新词' })
  assert.deepEqual(M.readViewMemory('s-1'), { scope: 'closed', query: '新词', threadId: 'm-1', scrollTop: 320.5, listScrollTop: 80 })

  // 坏 JSON / 非对象 / 脏字段一律收敛到合法值,不抛错
  store.set('dsh.mailbox.view:s-3', '{not json')
  assert.deepEqual(M.readViewMemory('s-3'), M.defaultViewMemory())
  store.set('dsh.mailbox.view:s-4', JSON.stringify({ scope: 'bogus', query: 5, threadId: 7, scrollTop: -8, listScrollTop: 'x' }))
  assert.deepEqual(M.readViewMemory('s-4'), { scope: 'open', query: '', threadId: '', scrollTop: -1, listScrollTop: 0 })
  store.set('dsh.mailbox.view:s-5', JSON.stringify({ scope: 'closed', query: '保留', threadId: 'm-5', scrollTop: 0, listScrollTop: 12 }))
  assert.deepEqual(M.readViewMemory('s-5'), { scope: 'closed', query: '保留', threadId: 'm-5', scrollTop: 0, listScrollTop: 12 }, '0 是有效位置,不能当没有')
  store.set('dsh.mailbox.view:s-6', JSON.stringify([1, 2, 3]))
  assert.deepEqual(M.readViewMemory('s-6'), M.defaultViewMemory())

  // 滚动位置只记当前打开的那条串(别串的迟到事件不污染)
  M.writeViewMemory('s-7', { scope: 'all', query: 'q', threadId: 'm-6', scrollTop: 50, listScrollTop: 5 })
  M.rememberThreadScroll('s-7', 'm-old', 999)
  assert.equal(M.readViewMemory('s-7').scrollTop, 50)
  M.rememberThreadScroll('s-7', 'm-6', 222)
  assert.equal(M.readViewMemory('s-7').scrollTop, 222)
  M.rememberListScroll('s-7', 77)
  assert.equal(M.readViewMemory('s-7').listScrollTop, 77)
  assert.equal(M.readViewMemory('s-7').scrollTop, 222)
})

test('切页签回来:选中串、筛选(全部)、搜索词三样一起还原', async () => {
  const older = thread('m-ta', '甲 普通串', 'open', [{ role: 'user', text: '甲', at: 100 }])
  const hitOpen = thread('m-tb', '乙 关键词', 'open', [{ role: 'user', text: '关键词在未结', at: 200 }])
  const hitClosed = thread('m-tc', '丙 关键词', 'closed', [{ role: 'user', text: '关键词在已结', at: 300 }])
  const page = await mountPage({ threads: [older, hitOpen, hitClosed] })

  page.type('data-mailbox-search', '关键词')
  assert.deepEqual(visibleThreadIds(page.tree), ['m-tb'], '默认只看未结:搜索命中未结那串')
  page.click('data-mailbox-scope-button', 1)
  assert.deepEqual(visibleThreadIds(page.tree), ['m-tc', 'm-tb'], '切到「全部」后两串命中,按最后消息时间从新到旧')
  page.click('data-mailbox-thread')
  assert.equal(one(page.tree, 'data-mailbox-detail').props['data-mailbox-detail'], 'm-tc')
  assert.deepEqual(viewMemoryOf(page), { scope: 'all', query: '关键词', threadId: 'm-tc', scrollTop: -1, listScrollTop: 0 })

  // 切页签 = 组件卸载再挂载(hook state 全丢,只认 localStorage)
  const back = await page.remount()
  assert.equal(one(back.tree, 'data-mailbox-detail').props['data-mailbox-detail'], 'm-tc', '回来直接是上次那条串的详情')
  assert.equal(one(back.tree, 'data-mailbox-page').props['data-mailbox-scope'], 'all', '筛选还原')
  assert.equal(one(back.tree, 'data-mailbox-search').props.value, '关键词', '搜索框文字还原')
  assert.deepEqual(visibleThreadIds(back.tree), ['m-tc', 'm-tb'], '搜索 + 筛选后的列表也还原')
  const activeRows = byAttr(back.tree, 'data-mailbox-thread').filter((node) => node.props['aria-current'] === 'true')
  assert.equal(activeRows.length, 1, '只有选中的那一行高亮')
  assert.equal(activeRows[0].props['data-mailbox-thread'], 'm-tc')
})

test('换会话互不干扰:每个 sessionId 一份视图记忆,换回来仍记得各自的', async () => {
  const tOpen = thread('m-1', '甲 未结', 'open', [{ role: 'user', text: '甲', at: 100 }])
  const tClosed = thread('m-2', '乙 已结', 'closed', [{ role: 'user', text: '乙', at: 200 }])
  const page = await mountPage({ sessionId: 's-1', threads: [tOpen, tClosed] })
  page.type('data-mailbox-search', '甲')
  page.click('data-mailbox-scope-button', 1)
  page.click('data-mailbox-thread')
  assert.equal(one(page.tree, 'data-mailbox-detail').props['data-mailbox-detail'], 'm-1')
  const rememberedS1 = viewMemoryOf(page, 's-1')
  assert.deepEqual(rememberedS1, { scope: 'all', query: '甲', threadId: 'm-1', scrollTop: -1, listScrollTop: 0 })

  // 换到没有记忆的会话:一切回默认,不能把 s-1 的筛选 / 选中带过去
  page.props.sessionId = 's-2'
  page.rerender()
  assert.equal(one(page.tree, 'data-mailbox-page').props['data-mailbox-scope'], 'open')
  assert.equal(one(page.tree, 'data-mailbox-search').props.value, '')
  assert.equal(byAttr(page.tree, 'data-mailbox-detail').length, 0)
  assert.deepEqual(visibleThreadIds(page.tree), ['m-1'], '新会话默认只看未结')
  assert.equal(viewMemoryOf(page, 's-2'), undefined, '没动过的会话不写记忆')
  assert.deepEqual(viewMemoryOf(page, 's-1'), rememberedS1, 's-1 的记忆原样留着')

  // 在 s-2 里选另一条串 / 另一个筛选:写的是 s-2 自己的键
  page.click('data-mailbox-scope-button', 2)
  page.click('data-mailbox-thread')
  assert.equal(one(page.tree, 'data-mailbox-detail').props['data-mailbox-detail'], 'm-2')
  assert.deepEqual(viewMemoryOf(page, 's-2'), { scope: 'closed', query: '', threadId: 'm-2', scrollTop: -1, listScrollTop: 0 })
  assert.deepEqual(viewMemoryOf(page, 's-1'), rememberedS1)

  // 换回 s-1:它记的全回来;再换回 s-2:又回 s-2 自己的
  page.props.sessionId = 's-1'
  page.rerender()
  assert.equal(one(page.tree, 'data-mailbox-page').props['data-mailbox-scope'], 'all')
  assert.equal(one(page.tree, 'data-mailbox-search').props.value, '甲')
  assert.equal(one(page.tree, 'data-mailbox-detail').props['data-mailbox-detail'], 'm-1')
  page.props.sessionId = 's-2'
  page.rerender()
  assert.equal(one(page.tree, 'data-mailbox-page').props['data-mailbox-scope'], 'closed')
  assert.equal(one(page.tree, 'data-mailbox-search').props.value, '')
  assert.equal(one(page.tree, 'data-mailbox-detail').props['data-mailbox-detail'], 'm-2')
})

test('记忆里的串不存在:右栏回默认空态、不卡死;点别的串照常恢复交互', async () => {
  const tOpen = thread('m-open', '还开着的串', 'open', [{ role: 'user', text: '问', at: 100 }])
  const tClosed = thread('m-closed', '已经结掉的串', 'closed', [{ role: 'user', text: '问', at: 200 }])
  const store = new Map([['dsh.mailbox.view:s-1', JSON.stringify({
    scope: 'all', query: '', threadId: 'm-gone', scrollTop: 480, listScrollTop: 120,
  })]])
  const page = await mountPage({ threads: [tOpen, tClosed], store })
  assert.equal(byAttr(page.tree, 'data-mailbox-detail').length, 0, '找不到就不再显示详情')
  assert.match(textOf(one(page.tree, 'data-mailbox-detail-empty')), /从左边选一条串/u, '右栏是原来的默认引导')
  assert.deepEqual(visibleThreadIds(page.tree), ['m-closed', 'm-open'], '列表不受影响、照常列出全部')
  assert.equal(byAttr(page.tree, 'data-mailbox-thread').filter((node) => node.props['aria-current'] === 'true').length, 0)

  const picked = byAttr(page.tree, 'data-mailbox-thread')[0].props['data-mailbox-thread']
  page.click('data-mailbox-thread')
  assert.equal(one(page.tree, 'data-mailbox-detail').props['data-mailbox-detail'], picked, '点一条存在的串立刻能看')
  assert.deepEqual(viewMemoryOf(page), { scope: 'all', query: '', threadId: picked, scrollTop: -1, listScrollTop: 120 }, '记忆换成新选的,目录滚动位置没被误清')
})

test('筛选 / 搜索还原后没有任何命中:显示原来的空态文案,不崩不卡', async () => {
  const t = thread('m-1', '未结问题', 'open', [{ role: 'user', text: '问', at: 100 }])
  const store = new Map([['dsh.mailbox.view:s-1', JSON.stringify({
    scope: 'closed', query: '完全搜不到的词', threadId: '', scrollTop: -1, listScrollTop: 0,
  })]])
  const page = await mountPage({ threads: [t], store })
  assert.equal(one(page.tree, 'data-mailbox-page').props['data-mailbox-scope'], 'closed')
  assert.equal(one(page.tree, 'data-mailbox-search').props.value, '完全搜不到的词')
  const empty = one(page.tree, 'data-mailbox-empty')
  assert.equal(empty.props['data-mailbox-empty'], 'search')
  assert.match(textOf(empty), /没有命中/u)
  assert.equal(byAttr(page.tree, 'data-mailbox-detail').length, 0)
})

test('还原选中不等于重新点开:未读 / 手动未读都不会被冲掉,再点那一行才清', async () => {
  const t = thread('m-unread', '有未读的新回复', 'open', [
    { role: 'user', text: '问一句', at: 100 },
    { role: 'model', text: '答一句', at: 150 },
  ])
  const store = marksStore({ 'm-unread': markAt(t, 0) })
  store.set('dsh.mailbox.view:s-1', JSON.stringify({ scope: 'open', query: '', threadId: 'm-unread', scrollTop: 300, listScrollTop: 0 }))
  const page = await mountPage({ threads: [t], store })
  assert.equal(one(page.tree, 'data-mailbox-detail').props['data-mailbox-detail'], 'm-unread', '详情确实恢复了')
  assert.equal(one(page.tree, 'data-mailbox-thread').props['data-mailbox-thread-unread'], '1', '未读仍是 1')
  assert.equal(one(page.tree, 'data-mailbox-thread-unread-badge').props['data-mailbox-thread-unread-badge'], '1')
  const marksBefore = store.get('dsh.mailbox.read:s-1')
  assert.equal(JSON.parse(marksBefore)['m-unread'].id, markAt(t, 0).id, '已读坐标没被恢复动作往前写')
  page.rerender()
  assert.equal(store.get('dsh.mailbox.read:s-1'), marksBefore, '再多渲染一轮也不写已读')
  assert.equal(byAttr(page.tree, 'data-mailbox-thread-unread-badge').length, 1)

  // 用户真的再点这一行:照旧记已读,徽标清零
  page.click('data-mailbox-thread')
  assert.equal(one(page.tree, 'data-mailbox-thread').props['data-mailbox-thread-unread'], '0')
  assert.equal(byAttr(page.tree, 'data-mailbox-thread-unread-badge').length, 0)
  assert.equal(JSON.parse(store.get('dsh.mailbox.read:s-1'))['m-unread'].id, t.messages[1].id, '已读坐标追到最后一条')
})

test('手动「标为未读」后切走再回来:详情在、未读徽标仍在;再点同一行才清', async () => {
  const t = thread('m-forced', '手动未读的串', 'open', [
    { role: 'user', text: '问', at: 100 },
    { role: 'model', text: '答', at: 150 },
  ])
  const page = await mountPage({ threads: [t] })
  page.click('data-mailbox-thread')
  page.click('data-mailbox-mark-unread')
  assert.equal(JSON.parse(page.store.get('dsh.mailbox.read:s-1'))['m-forced'].forced, true)
  const back = await page.remount()
  assert.equal(one(back.tree, 'data-mailbox-detail').props['data-mailbox-detail'], 'm-forced', '选中也还原')
  assert.equal(one(back.tree, 'data-mailbox-thread').props['data-mailbox-thread-unread'], '1', '强制未读未清零')
  assert.equal(JSON.parse(back.store.get('dsh.mailbox.read:s-1'))['m-forced'].forced, true)
  back.click('data-mailbox-thread')
  assert.equal(one(back.tree, 'data-mailbox-thread').props['data-mailbox-thread-unread'], '0', '再点才恢复已读')
  assert.notEqual(JSON.parse(back.store.get('dsh.mailbox.read:s-1'))['m-forced'].forced, true)
})

test('滚动位置(消息区):停在中间切走再回来还在原处,新消息不把视口拽走', async () => {
  const t = unreadThread()
  const first = await mountPage({ threads: [t] })
  const node = attachScroller(first, fakeScroller())
  first.click('data-mailbox-thread')
  assert.equal(node.scrollTop, 1600, '第一次打开照旧到底')
  node.scrollTop = 620
  one(first.tree, 'data-mailbox-messages').props.onScroll()
  assert.equal(viewMemoryOf(first).scrollTop, 620, '滚动时把位置记进视图记忆')

  const back = await first.remount()
  assert.equal(one(back.tree, 'data-mailbox-detail').props['data-mailbox-detail'], 'm-unread')
  const restoredNode = attachScroller(back, fakeScroller())
  back.rerender()
  assert.equal(restoredNode.scrollTop, 620, '回来还是上次停的 620,不是顶部也不是底部')
  assert.deepEqual(restoredNode.writes, [620], '恢复只写一次')
  restoredNode.writes.length = 0

  const grown = unreadThread([{ role: 'model', text: '答五', at: 400 }])
  back.props.useProjection = () => ({ threads: [grown] })
  back.rerender()
  assert.equal(restoredNode.scrollTop, 620, '恢复的位置不在底部:新消息不跳走')
  assert.deepEqual(restoredNode.writes, [], '这一帧不写 scrollTop')
})

test('滚动位置(贴底):切走回来仍贴底,新消息照旧跟随到底并更新记忆', async () => {
  const t = unreadThread()
  const first = await mountPage({ threads: [t] })
  const node = attachScroller(first, fakeScroller())
  first.click('data-mailbox-thread')
  assert.equal(node.scrollTop, 1600)
  assert.equal(viewMemoryOf(first).scrollTop, 1600, '打开时的定位结果也记下来')

  const back = await first.remount()
  const restoredNode = attachScroller(back, fakeScroller())
  back.rerender()
  assert.equal(restoredNode.scrollTop, 1600, '回来贴在原来的底部')
  restoredNode.writes.length = 0

  const grown = unreadThread([{ role: 'model', text: '答五', at: 400 }])
  back.props.useProjection = () => ({ threads: [grown] })
  back.rerender()
  assert.equal(restoredNode.scrollTop, 2000, '新消息来了照旧跟着底部')
  assert.equal(viewMemoryOf(back).scrollTop, 2000, '跟随后的新位置也记下来')
})

test('滚动位置(左栏目录):切走回来停在原处,改筛选 / 换会话不串', async () => {
  const rows = Array.from({ length: 8 }, (_, index) =>
    thread('m-' + index, '第 ' + index + ' 条', 'open', [{ role: 'user', text: 'x', at: 100 + index }]))
  const first = await mountPage({ threads: rows })
  const listNode = attachListScroller(first, fakeScroller())
  listNode.scrollTop = 240
  one(first.tree, 'data-mailbox-list').props.onScroll()
  assert.equal(viewMemoryOf(first).listScrollTop, 240)

  first.click('data-mailbox-scope-button', 1)
  assert.equal(viewMemoryOf(first).listScrollTop, 240, '改筛选时补丁保留已记的目录位置')
  assert.equal(viewMemoryOf(first).scope, 'all')

  const back = await first.remount()
  assert.equal(byAttr(back.tree, 'data-mailbox-thread').length, 8, '「全部」筛选也还在')
  const restoredList = attachListScroller(back, fakeScroller())
  back.rerender()
  assert.equal(restoredList.scrollTop, 240, '目录回到上次滚到的位置')
  assert.ok(restoredList.writes.includes(240))

  // 换一个会话:同一个列表 DOM 也要把滚动位置清回新会话自己的 0(不继承 s-1 的 240)
  back.props.sessionId = 's-2'
  back.rerender()
  assert.equal(restoredList.scrollTop, 0, '换会话后目录回到新会话自己的位置')
  assert.equal(viewMemoryOf(back, 's-2'), undefined, '只是切过去看,不写记忆')
})

test('窄屏切回来:直接显示上次那条串的详情;「‹ 返回」清掉选中的记忆', async () => {
  const t = thread('m-1', '窄屏里的串', 'open', [{ role: 'user', text: '问', at: 100 }])
  const store = new Map([['dsh.mailbox.view:s-1', JSON.stringify({
    scope: 'open', query: '', threadId: 'm-1', scrollTop: -1, listScrollTop: 0,
  })]])
  const page = await mountPage({ threads: [t], narrow: true, store })
  assert.equal(one(page.tree, 'data-mailbox-detail').props['data-mailbox-detail'], 'm-1')
  assert.equal(byAttr(page.tree, 'data-mailbox-list-pane').length, 0, '单栏直接给详情,不是先回列表')
  assert.equal(byAttr(page.tree, 'data-mailbox-back').length, 1)

  page.click('data-mailbox-back')
  assert.equal(byAttr(page.tree, 'data-mailbox-detail').length, 0)
  assert.equal(byAttr(page.tree, 'data-mailbox-list-pane').length, 1, '返回后回列表')
  assert.equal(viewMemoryOf(page).threadId, '', '返回列表后不再记着选中的串')
  assert.equal(viewMemoryOf(page).scrollTop, -1)
})

test('新发的新串也写进视图记忆:切走回来直接显示它', async () => {
  const page = await mountPage()
  page.click('data-mailbox-new')
  page.type('data-mailbox-form-text', '新问题正文')
  page.click('data-mailbox-form-send')
  await new Promise((resolve) => setTimeout(resolve, 0))
  page.rerender()
  assert.equal(one(page.tree, 'data-mailbox-detail').props['data-mailbox-detail'], 'm-9-9999')
  assert.equal(viewMemoryOf(page).threadId, 'm-9-9999')
  assert.equal(viewMemoryOf(page).scrollTop, -1)

  const created = thread('m-9-9999', '新问题', 'open', [{ role: 'user', text: '新问题正文', at: 100 }])
  const back = await mountPage({ store: page.store, threads: [created], exported: page.exported, runtime: page.runtime, resetRuntime: true })
  assert.equal(one(back.tree, 'data-mailbox-detail').props['data-mailbox-detail'], 'm-9-9999', '回来还原刚建好的串')
})

// ── 左栏串行选中态(2026-12-16:打开过的串都留描边)──────────────────────────

test('串行边框回归:四边统一用同层 borderTop/Right/Bottom/Left,不写 border / borderColor 简写', async () => {
  const { styles, tokens } = await loadStyles()
  const SIDES = ['borderTop', 'borderRight', 'borderBottom', 'borderLeft']
  const borderKeysOf = (name) => Object.keys(styles[name])
    .filter((key) => key.startsWith('border') && key !== 'borderRadius')
    .sort()

  // React 的 setValueForStyles 对内联样式做 diff:简写与长写混用时,移除长写只清那一项,
  // 值没变的简写不会重设 —— 旧写法 `border: 1px solid transparent` + `borderColor` 在取消选中后
  // 留下 border-width:1px; border-style:solid,border-color 退回 currentColor(1px 黑框)。
  // 现在基础态 / 选中态都只写四边物理简写,单边长写仍只由「待回复」覆盖左边;三态互不跨层。
  assert.deepEqual(borderKeysOf('listRow'), [...SIDES].sort())
  assert.deepEqual(borderKeysOf('listRowActive'), [...SIDES].sort())
  assert.deepEqual(borderKeysOf('listRowUnreplied'), ['borderLeft'])

  for (const side of SIDES) {
    assert.equal(styles.listRow[side], '1px solid transparent', '初始 ' + side + ' 该透明')
    assert.equal(styles.listRowActive[side], '1px solid ' + tokens.border, '选中 ' + side + ' 该是主题描边色')
  }
  assert.equal(styles.listRow.background, 'transparent')
  assert.equal(styles.listRowActive.background, tokens.surfaceStrong)
  assert.equal(styles.listRowUnreplied.borderLeft, '3px solid ' + tokens.warn)
  assert.equal(String(styles.listRowActive.background).includes('--dsw-alias-brand-primary'), false)
  assert.equal(String(styles.listRowActive.borderTop).includes('--dsw-alias-brand-primary'), false)
})

test('左栏选中态:只有当前选中的串带浅底 + 描边,切到别的串后上一串回到初始无底色无描边(含待回复)', async () => {
  const { tokens } = await loadStyles()
  const page = await mountPage({
    threads: [
      thread('m-1-1', '甲(已回复)', 'open', [
        { role: 'user', text: '问甲', at: 100 },
        { role: 'model', text: '答甲', at: 200 },
      ]),
      thread('m-2-2', '乙(已回复)', 'open', [
        { role: 'user', text: '问乙', at: 300 },
        { role: 'model', text: '答乙', at: 400 },
      ]),
      thread('m-3-3', '丙(等回复)', 'open', [{ role: 'user', text: '等回复', at: 500 }]),
    ],
  })
  const SIDES = ['borderTop', 'borderRight', 'borderBottom', 'borderLeft']
  const rowOf = (id) => {
    const rows = byAttr(page.tree, 'data-mailbox-thread').filter((node) => node.props['data-mailbox-thread'] === id)
    assert.equal(rows.length, 1, id + ' 该恰好有一行')
    return rows[0]
  }
  const filledIds = () => byAttr(page.tree, 'data-mailbox-thread')
    .filter((node) => node.props.style.background !== 'transparent')
    .map((node) => node.props['data-mailbox-thread'])
  const expectBorder = (id, unreplied, selected) => {
    for (const side of SIDES) {
      const expected = side === 'borderLeft' && unreplied
        ? '3px solid ' + tokens.warn
        : selected ? '1px solid ' + tokens.border : '1px solid transparent'
      assert.equal(rowOf(id).props.style[side], expected, id + ' ' + side + ' 不符合预期')
    }
  }
  const expectOff = (id, unreplied) => {
    assert.equal(rowOf(id).props['aria-current'], undefined, id + ' 不该是当前串')
    assert.equal(rowOf(id).props.style.background, 'transparent', id + ' 不该有底色')
    expectBorder(id, unreplied, false)
  }
  const expectOn = (id, unreplied) => {
    assert.equal(rowOf(id).props['aria-current'], 'true', id + ' 该是当前串')
    assert.equal(rowOf(id).props.style.background, tokens.surfaceStrong, id + ' 该有选中浅底')
    expectBorder(id, unreplied, true)
  }

  // 初始:谁也没有选中底色/描边;待回复的丙保留 3px 左侧警示条
  expectOff('m-1-1', false)
  expectOff('m-2-2', false)
  expectOff('m-3-3', true)
  assert.deepEqual(filledIds(), [], '初始不该有带底色的行')

  // 点开甲 → 甲浅底 + 描边;其余保持初始
  rowOf('m-1-1').props.onClick()
  page.rerender()
  expectOn('m-1-1', false)
  expectOff('m-2-2', false)
  expectOff('m-3-3', true)
  assert.deepEqual(filledIds(), ['m-1-1'])

  // 再点开乙 → 甲回到初始(无底色、四边透明),只有乙是浅底 + 描边
  rowOf('m-2-2').props.onClick()
  page.rerender()
  expectOff('m-1-1', false)
  expectOn('m-2-2', false)
  expectOff('m-3-3', true)
  assert.deepEqual(filledIds(), ['m-2-2'])

  // 点开待回复的丙 → 选中浅底 + 上/右/下描边 + 左侧仍是 3px 警示条;乙恢复初始
  rowOf('m-3-3').props.onClick()
  page.rerender()
  expectOff('m-1-1', false)
  expectOff('m-2-2', false)
  expectOn('m-3-3', true)
  assert.deepEqual(filledIds(), ['m-3-3'])

  // 从待回复的丙切回甲 → 丙只剩待回复的左条(其余恢复初始),甲浅底 + 描边
  rowOf('m-1-1').props.onClick()
  page.rerender()
  expectOn('m-1-1', false)
  expectOff('m-2-2', false)
  expectOff('m-3-3', true)
  assert.deepEqual(filledIds(), ['m-1-1'])
})

test('左栏选中态不碰键盘焦点:行样式不写 outline,行按钮不挂 focus / blur / mouse 拦截', async () => {
  const { styles } = await loadStyles()
  for (const name of ['listRow', 'listRowActive', 'listRowUnreplied']) {
    for (const key of Object.keys(styles[name])) {
      assert.equal(key.startsWith('outline'), false, name + ' 不该写 ' + key + '(焦点环交给宿主 :focus-visible)')
    }
  }

  const page = await mountPage({
    threads: [
      thread('m-1-1', '甲', 'open', [{ role: 'user', text: 'a', at: 100 }]),
      thread('m-2-2', '乙', 'open', [{ role: 'user', text: 'b', at: 200 }]),
    ],
  })
  const checkRows = () => {
    const rows = byAttr(page.tree, 'data-mailbox-thread')
    assert.equal(rows.length, 2)
    for (const row of rows) {
      assert.equal(row.type, 'button', '仍是原生可聚焦按钮')
      assert.equal(row.props.tabIndex, undefined, '不改原生 Tab 顺序')
      for (const handler of ['onFocus', 'onBlur', 'onMouseDown', 'onPointerDown']) {
        assert.equal(row.props[handler], undefined, '不该挂 ' + handler + ' 主动 blur / 压制焦点')
      }
    }
  }
  checkRows()
  page.click('data-mailbox-thread', 0)
  checkRows()
  for (const row of byAttr(page.tree, 'data-mailbox-thread')) {
    assert.equal(row.props.style.outline, undefined, '选中/未选中都不覆盖 outline')
  }
})

// ── 2026-12-17:引用文本(划选当前串的消息正文 → 浮出「引用文本」→ 以 Markdown 引用块追加到回复框) ──
//
// 分三层钉住:① 纯函数:引用块格式 / 草稿追加 / 选区读取(只认同一条消息正文)/ 浮层定位(上下翻转 + 四边夹紧);
// ② 接线:真跑组件的 effect —— 给假 window / document 派发 mousedown → mouseup / selectionchange / scroll / resize /
//    keydown 等,读渲染树里的 data-mailbox-quote-button 是否出现 / 消失;③ 点击后:草稿(含已有文字、多条引用)只追加
//    不覆盖,写回 localStorage,聚焦输入框并把光标落到末尾,清掉选区,不自动发送;发送仍走原来的 append-message。
// 真实浏览器的 Range / Selection 行为另有手测 test/quote-selection.manual.mjs(Playwright Chromium)复核。

/**
 * 造一个假的浏览器 Selection:可变的 text / collapsed / rangeCount / rect + startBox / endBox。
 * hostFor(box) 给出一个最小元素:closest('[data-mailbox-message-text]') 只认这个 box;box 为 null 时什么都不认(正文以外)。
 * @param {object} [options] { text, collapsed, rangeCount, startBox, endBox, rect, textNodes }
 * @returns {{state: object, selection: object, hostFor: Function}} 假选区。
 */
function createFakeSelection(options = {}) {
  const hasOwn = (key) => Object.prototype.hasOwnProperty.call(options, key)
  const startBox = hasOwn('startBox') ? options.startBox : { id: 'message-text-box' }
  const state = {
    text: options.text !== undefined ? options.text : '被引用的原文',
    collapsed: options.collapsed === true,
    rangeCount: options.rangeCount !== undefined ? options.rangeCount : 1,
    startBox,
    endBox: hasOwn('endBox') ? options.endBox : startBox,
    rect: options.rect ?? { left: 500, top: 300, right: 600, bottom: 320, width: 100, height: 20 },
    removed: 0,
  }
  const hostFor = (box) => ({
    nodeType: 1,
    closest(selector) { return selector === '[data-mailbox-message-text]' ? box : null },
  })
  const endpointFor = (box) => (options.textNodes === true ? { nodeType: 3, parentElement: hostFor(box) } : hostFor(box))
  const selection = {
    get isCollapsed() { return state.collapsed },
    set isCollapsed(value) { state.collapsed = value },
    get rangeCount() { return state.rangeCount },
    set rangeCount(value) { state.rangeCount = value },
    toString() { return state.collapsed ? '' : String(state.text) },
    getRangeAt(index) {
      assert.equal(index, 0, '只该取第一个 Range')
      return {
        startContainer: endpointFor(state.startBox),
        endContainer: endpointFor(state.endBox),
        getBoundingClientRect() { return { ...state.rect } },
      }
    },
    removeAllRanges() { state.removed += 1; state.collapsed = true; state.rangeCount = 0 },
  }
  return { state, selection, hostFor }
}

/**
 * 把假的消息滚动容器 / 假 document.getSelection 接到已挂载的页面上(消息区 ref 仍是唯一初值 null 的 ref)。
 * @param {object} page mountPage 返回值(此时已打开一条串)。
 * @param {object} [options] createFakeSelection 的参数 + { outside: true 让 contains 永远 false }。
 * @returns {object} 假选区(带 state / selection / hostFor) + scroller。
 */
function installQuoteHarness(page, options = {}) {
  const fx = createFakeSelection(options)
  const scroller = {
    scrollTop: 0,
    scrollHeight: 0,
    clientHeight: 0,
    contains(node) { return options.outside !== true && (node === fx.state.startBox || node === fx.state.endBox) },
    querySelector() { return null },
    querySelectorAll() { return [] },
  }
  // 消息区 ref 是组件里第一个 useRef(初值 null,排在最前);不直接用 attachScroller 的「唯一 null」认法:
  // 点开一条串之后 restoreScrollRef 也会被既有逻辑置 null,那时「唯一 null」已经是两条了。
  const messagesCell = page.runtime.cells.find((cell) => cell.kind === 'ref')
  assert.ok(messagesCell !== undefined, '找不到消息区的 ref')
  assert.equal(messagesCell.value.current, null, '第一个 ref 应当是消息区(初值 null)')
  messagesCell.value.current = scroller
  page.document.getSelection = () => fx.selection
  fx.scroller = scroller
  return fx
}

/**
 * 模拟一次鼠标拖选:mousedown(按在 startBox 的正文上)→ mouseup(移动了坐标)。可选 noMove = 原地单击。
 * @param {object} page 页面把手。
 * @param {object} fx installQuoteHarness 的返回值。
 * @param {object} [options] { noMove, detail, shiftKey, downBox, upBox, fromX, fromY, toX, toY }
 * @returns {void}
 */
function dragSelectQuote(page, fx, options = {}) {
  const downTarget = options.downTarget ?? fx.hostFor(options.downBox !== undefined ? options.downBox : fx.state.startBox)
  const upTarget = options.upTarget ?? fx.hostFor(options.upBox !== undefined ? options.upBox : fx.state.endBox)
  const fromX = options.fromX ?? 120
  const fromY = options.fromY ?? 140
  page.document.dispatch('mousedown', { button: 0, target: downTarget, clientX: fromX, clientY: fromY, shiftKey: options.shiftKey === true })
  page.document.dispatch('mouseup', {
    button: 0,
    target: upTarget,
    clientX: options.noMove === true ? fromX : (options.toX ?? fromX + 90),
    clientY: options.noMove === true ? fromY : (options.toY ?? fromY + 12),
    detail: options.detail ?? 1,
    shiftKey: options.shiftKey === true,
  })
  page.rerender()
}

/**
 * 把回复输入框那个 ref(初值 0,不与消息区的 null / 左栏目录的 undefined 混)接到假 textarea 上。
 * value 用 getter 读当前 localStorage 里的回复草稿 —— 模拟受控 textarea 在 React 提交后已经是最新值,effect 量到的长度才是真的。
 * @param {object} page 页面把手。
 * @param {string} [key] 回复草稿的 localStorage 键。
 * @returns {object} 假 textarea:calls.focus / calls.ranges / scrollTop 记账。
 */
function attachReplyInput(page, key = 'dsh.mailbox.reply:s-1:m-1') {
  const calls = { focus: [], ranges: [] }
  const node = {
    calls,
    scrollHeight: 120,
    scrollTop: 0,
    focus(arg) { calls.focus.push(arg) },
    setSelectionRange(start, end) { calls.ranges.push([start, end]) },
  }
  Object.defineProperty(node, 'value', { get() { return String(page.store.get(key) ?? '') }, configurable: true })
  const targets = page.runtime.cells.filter((cell) => cell.kind === 'ref' && cell.value.current === 0)
  assert.equal(targets.length, 1, '应当恰好有一个初值 0 的 ref(回复输入框),实际 ' + targets.length)
  targets[0].value.current = node
  return node
}

/** 一个按钮的「假 DOM 目标」:closest 只认浮层按钮属性,用来派发点按钮自己的 mousedown / mouseup。 */
function quoteButtonTarget() {
  return { nodeType: 1, closest(selector) { return selector === '[data-mailbox-quote-button]' ? { id: 'quote-button' } : null } }
}

/** 正文以外(标题 / 串行 / 输入框)的假目标:什么 closest 都认不到。 */
function outsideQuoteTarget() {
  return { nodeType: 1, closest() { return null } }
}

// ── 纯函数:引用块格式与草稿追加(对齐 btw 的 formatAsBlockquote / setDraft 分支) ─────────────────────

test('引用文本·格式①:单行 / 多行 / CRLF·CR / 空行 / 缩进,每行都加 `> ` 前缀;空白输入给空串', async () => {
  const M = await loadStyles()
  assert.equal(M.QUOTE_BUTTON_LABEL, '引用文本')
  assert.equal(M.formatQuoteBlock('  只有一行  '), '> 只有一行')
  assert.equal(M.formatQuoteBlock('  第一行\r\n第二行\r\n\r\n  缩进三\r  第四  '), '> 第一行\n> 第二行\n> \n>   缩进三\n>   第四')
  assert.equal(M.formatQuoteBlock('a\nb'), '> a\n> b', '普通换行每行各自带前缀')
  assert.equal(M.formatQuoteBlock('a\r\nb\rc'), '> a\n> b\n> c', 'CRLF 与单独的 CR 都规范成 LF')
  assert.equal(M.formatQuoteBlock(' \r\n\t '), '', '纯空白不算选段')
  assert.equal(M.formatQuoteBlock(''), '')
  assert.equal(M.formatQuoteBlock(null), '')
})

test('引用文本·格式②:追加只往后加 —— 有草稿隔空行接在后面,没草稿从引用块开头,块尾留空行给用户接着写', async () => {
  const M = await loadStyles()
  assert.equal(M.appendQuoteToDraft('', '第一句\n第二句'), '> 第一句\n> 第二句\n\n')
  assert.equal(M.appendQuoteToDraft('已经写好的草稿', '补充一句'), '已经写好的草稿\n\n> 补充一句\n\n')
  assert.equal(M.appendQuoteToDraft('已经写好的草稿  \n\n', '补充一句'), '已经写好的草稿\n\n> 补充一句\n\n', '只去掉草稿末尾空白,不改已有文字')
  assert.equal(M.appendQuoteToDraft('  \n\t', '只引用'), '> 只引用\n\n', '纯空白草稿等同于空')
  assert.equal(M.appendQuoteToDraft('保留原样', '  \n\t'), '保留原样', '选中空白时草稿一个字节不动')
  const once = M.appendQuoteToDraft('先说一句', '第一条')
  const twice = M.appendQuoteToDraft(once, '第二条\n续行')
  assert.equal(twice, '先说一句\n\n> 第一条\n\n> 第二条\n> 续行\n\n', '连续引用两条:不覆盖前一条引用也不覆盖原草稿')
})

// ── 纯函数:只认同一条消息正文的选区 ────────────────────────────────────────────────

test('引用文本·选区①:合法选段取 trim 后的文本与 rect;文本节点端点取父元素;字数含换行不丢', async () => {
  const M = await loadStyles()
  const box = { id: 'msg-text' }
  const messages = { contains(node) { return node === box } }
  const fx = createFakeSelection({
    text: '  第一行\n第二行  ',
    startBox: box,
    rect: { left: 12.5, top: 20, right: 52.5, bottom: 40, width: 40, height: 20 },
  })
  const picked = M.readMessageQuoteSelection(messages, { getSelection: () => fx.selection })
  assert.deepEqual(picked, { text: '第一行\n第二行', rect: { left: 12.5, top: 20, right: 52.5, bottom: 40, width: 40, height: 20 } })
  const withTextNode = createFakeSelection({ text: '文字节点里选的', textNodes: true })
  const parentNode = { contains(node) { return node === withTextNode.state.startBox } }
  const fromText = M.readMessageQuoteSelection(parentNode, { getSelection: () => withTextNode.selection })
  assert.equal(fromText !== null && fromText.text, '文字节点里选的', 'Text 节点端点走 parentElement 找到正文容器')
})

test('引用文本·选区②:折叠 / 空白 / 多 Range / 起点不在正文 / 起点终点分属两条消息 / 正文不在当前消息区 —— 一律不接管', async () => {
  const M = await loadStyles()
  const box = { id: 'msg-text' }
  const other = { id: 'other-msg-text' }
  const messages = { contains(node) { return node === box || node === other } }
  const read = (options) => M.readMessageQuoteSelection(messages, { getSelection: () => createFakeSelection(options).selection })
  assert.equal(read({ text: '选中的', collapsed: true }), null, '折叠选区')
  assert.equal(read({ text: ' \n\t ' }), null, '纯空白不算选段')
  assert.equal(read({ text: '选中的', rangeCount: 0 }), null, '没有 Range')
  assert.equal(read({ text: '选中的', rangeCount: 2 }), null, '多个 Range 不猜')
  assert.equal(M.readMessageQuoteSelection(messages, { getSelection: () => createFakeSelection({ text: '选中的', startBox: null, endBox: null }).selection }), null, '标题 / 按钮 / 输入框里选的字不在正文容器内')
  assert.equal(M.readMessageQuoteSelection(messages, { getSelection: () => createFakeSelection({ text: '跨两条', startBox: box, endBox: other }).selection }), null, '跨消息不支持,不拿一半')
  const outside = M.readMessageQuoteSelection({ contains() { return false } }, { getSelection: () => createFakeSelection({ text: '别的页签' }).selection })
  assert.equal(outside, null, '选区所在的正文节点不属于当前串的消息滚动容器')
  assert.equal(M.readMessageQuoteSelection(null, { getSelection: () => createFakeSelection({ text: 'x' }).selection }), null, '还没有消息区节点时不接管')
  assert.equal(M.readMessageQuoteSelection(messages, { getSelection: () => null }), null, '拿不到 Selection 不抛错')
})

// ── 纯函数:浮层定位(上方优先 / 不够翻到下方 / 左右与上下都夹在视口留白内) ─────────────────────

test('引用文本·定位①:默认在选区上方居中;上方放不下翻到下方;贴左右边与底部都夹在视口里', async () => {
  const M = await loadStyles()
  const viewport = { width: 1280, height: 800 }
  assert.deepEqual(M.quoteMenuPosition({ left: 500, top: 300, right: 600, bottom: 320 }, viewport), { left: 510, top: 262, placement: 'above' })
  assert.deepEqual(M.quoteMenuPosition({ left: 500, top: 20, right: 600, bottom: 40 }, viewport), { left: 510, top: 48, placement: 'below' }, '上方只剩 12px 放不下 30px 高的按钮 → 翻到选区下方')
  assert.deepEqual(M.quoteMenuPosition({ left: -10, top: 300, right: 20, bottom: 320 }, viewport), { left: 8, top: 262, placement: 'above' }, '贴左边不越过 8px 留白')
  assert.deepEqual(M.quoteMenuPosition({ left: 1270, top: 300, right: 1290, bottom: 320 }, viewport), { left: 1192, top: 262, placement: 'above' }, '贴右边:left + 80 = 1272 = 1280 - 8')
  const bottom = M.quoteMenuPosition({ left: 500, top: 770, right: 600, bottom: 790 }, viewport)
  assert.equal(bottom.placement, 'above')
  assert.equal(bottom.top, 732)
  assert.ok(bottom.top >= 8 && bottom.top + 30 <= 800 - 8, '按钮整个在视口里')
  const lowTop = M.quoteMenuPosition({ left: 500, top: 6, right: 600, bottom: 26 }, { width: 1280, height: 70 })
  assert.equal(lowTop.placement, 'below', '矮视口里上方下方都不够时选下方')
  assert.ok(lowTop.top >= 8 && lowTop.top + 30 <= 70 - 8, '夹紧后仍不溢出视口')
})

test('引用文本·定位②:窄窗口(320 / 600 宽)按钮不跑出屏;按钮宽高 / 间距 / 留白可通过 options 覆盖', async () => {
  const M = await loadStyles()
  const narrow = M.quoteMenuPosition({ left: 280, top: 300, right: 310, bottom: 320 }, { width: 320, height: 480 })
  assert.deepEqual(narrow, { left: 232, top: 262, placement: 'above' })
  assert.ok(narrow.left >= 8 && narrow.left + M.QUOTE_MENU_WIDTH <= 320 - 8, '320px 宽:按钮右沿 312 ≤ 312')
  const mid = M.quoteMenuPosition({ left: 570, top: 300, right: 600, bottom: 320 }, { width: 600, height: 800 })
  assert.equal(mid.left, 512)
  assert.ok(mid.left >= 8 && mid.left + M.QUOTE_MENU_WIDTH <= 600 - 8)
  const custom = M.quoteMenuPosition({ left: 100, top: 100, right: 200, bottom: 120 }, { width: 300, height: 200 }, { width: 100, height: 40, gap: 4, margin: 10 })
  assert.deepEqual(custom, { left: 100, top: 56, placement: 'above' })
  assert.equal(M.QUOTE_MENU_WIDTH, 80)
  assert.equal(M.QUOTE_MENU_HEIGHT, 30)
  assert.equal(M.QUOTE_MENU_GAP, 8)
  assert.equal(M.QUOTE_MENU_MARGIN, 8)
})


// ── 接线:真跑组件 effect,派发事件读渲染树 ────────────────────────────────────────────

test('引用文本·浮出①:在消息正文里拖选一段 → 出现唯一的「引用文本」按钮(fixed 胶囊,居中在选区上方,不挡原文)', async () => {
  const page = await mountPage({
    threads: [thread('m-1', '主题', 'open', [{ role: 'model', text: '模型回复原文', at: 100 }, { role: 'user', text: '我的追问', at: 200 }])],
  })
  page.click('data-mailbox-thread')
  assert.equal(byAttr(page.tree, 'data-mailbox-quote-button').length, 0, '打开串但还没选区时没有按钮')
  const fx = installQuoteHarness(page, {
    text: ' 被引用的原文 ',
    rect: { left: 500, top: 300, right: 600, bottom: 320, width: 100, height: 20 },
  })
  assert.ok(page.document.listenerCount('mouseup') >= 1, '打开串后已挂上选区监听')
  dragSelectQuote(page, fx)
  const button = one(page.tree, 'data-mailbox-quote-button')
  assert.equal(textOf(button), '引用文本')
  assert.equal(button.type, 'button')
  assert.equal(button.props.type, 'button', 'type=button, 不会当成表单提交')
  assert.equal(button.props['data-mailbox-quote-placement'], 'above')
  const style = button.props.style
  assert.equal(style.position, 'fixed')
  assert.equal(style.left, '510px', '选区中心 550 - 按钮宽 80/2 = 510')
  assert.equal(style.top, '262px', '选区顶 300 - 间距 8 - 按钮高 30 = 262, 不盖住选中的那一行')
  assert.equal(style.width, '80px')
  assert.equal(style.height, '30px')
  assert.equal(style.borderRadius, '999px', '与 btw / 宿主悬浮按钮同款胶囊圆角')
  assert.equal(style.zIndex, 3500)
  assert.equal(byAttr(page.tree, 'data-mailbox-quote-button').length, 1)
  assert.equal(byAttr(page.tree, 'data-mailbox-message-text').length, 2, '两条消息的正文容器照常渲染,没被浮层替换')
})

test('引用文本·浮出②:折叠 / 空白 / 跨消息 / 从正文以外起手 / 原地单击 都不出现;点别处后消失且旧选区不会把按钮弹回来', async () => {
  const threads = [thread('m-1', '主题', 'open', [{ role: 'model', text: '正文', at: 100 }])]
  const absent = async (options, dragOptions = {}) => {
    const page = await mountPage({ threads })
    page.click('data-mailbox-thread')
    const fx = installQuoteHarness(page, options)
    dragSelectQuote(page, fx, dragOptions)
    assert.equal(byAttr(page.tree, 'data-mailbox-quote-button').length, 0)
    return { page, fx }
  }
  await absent({ text: '没选中的旧文字', collapsed: true })
  await absent({ text: ' \n\t ' })
  await absent({ text: '跨两条消息的一半', startBox: { id: 'box-a' }, endBox: { id: 'box-b' } })
  await absent({ text: '正文以外选的不算', startBox: null, endBox: null })
  // 选区本身合法,但鼠标是从正文以外按下的(不是划选正文起手)→ 不浮出
  const foreign = await mountPage({ threads })
  foreign.click('data-mailbox-thread')
  const fxForeign = installQuoteHarness(foreign)
  dragSelectQuote(foreign, fxForeign, { downTarget: outsideQuoteTarget(), upBox: fxForeign.state.startBox })
  assert.equal(byAttr(foreign.tree, 'data-mailbox-quote-button').length, 0)

  // 点别处:先正常拖选浮出 → 在正文里原地单击(没拖动)→ 收起,而且旧选区还在也不会重新弹出来
  const page = await mountPage({ threads })
  page.click('data-mailbox-thread')
  const fx = installQuoteHarness(page)
  dragSelectQuote(page, fx)
  one(page.tree, 'data-mailbox-quote-button')
  dragSelectQuote(page, fx, { noMove: true, detail: 1 })
  assert.equal(byAttr(page.tree, 'data-mailbox-quote-button').length, 0, '单击别处后按钮消失')
  assert.equal(fx.state.collapsed, false, '浏览器里的旧选区还在(模拟不自动折叠的环境),按钮也不该自己弹回来')
  // 再真正拖选一次仍然能浮出(收起不是一次性失效)
  dragSelectQuote(page, fx)
  one(page.tree, 'data-mailbox-quote-button')
})

test('引用文本·样式与反馈:成对主题令牌的胶囊,悬停 / 键盘聚焦换浮层悬停底色并描边;按钮 mousedown 阻止默认与冒泡且不清选区', async () => {
  const page = await mountPage({ threads: [thread('m-1', '主题', 'open', [{ role: 'model', text: '正文', at: 100 }])] })
  page.click('data-mailbox-thread')
  const fx = installQuoteHarness(page)
  dragSelectQuote(page, fx)
  let button = one(page.tree, 'data-mailbox-quote-button')
  const base = button.props.style
  assert.ok(String(base.background).includes('--dsw-alias-button-floating-fill'), '常态底色用宿主浮层按钮令牌(与 btw 选区条同套)')
  assert.ok(String(base.color).includes('--dsw-alias-label-primary'), '文字用主文字色,随主题成对翻转')
  assert.ok(String(base.boxShadow).includes('--dsw-elevation-panel'), '有浮层投影')
  assert.equal(base.whiteSpace, 'nowrap')
  assert.equal(base.cursor, 'pointer')
  assert.equal(base.outline, 'none')
  assert.ok(String(base.transition).includes('background-color'), '底色有过渡')
  assert.ok(String(base.maxWidth).includes('100vw'), '窄屏宽度上限不超出视口')

  button.props.onMouseEnter()
  page.rerender()
  button = one(page.tree, 'data-mailbox-quote-button')
  assert.ok(String(button.props.style.background).includes('--dsw-alias-button-floating-hover'), '悬停换浮层悬停底色')
  assert.ok(String(button.props.style.outline).includes('--dsw-alias-state-business-primary'), '悬停 / 聚焦有主题色描边')
  button.props.onMouseLeave()
  page.rerender()
  button = one(page.tree, 'data-mailbox-quote-button')
  assert.equal(button.props.style.background, base.background)
  assert.equal(button.props.style.outline, 'none')

  button.props.onFocus()
  page.rerender()
  button = one(page.tree, 'data-mailbox-quote-button')
  assert.ok(String(button.props.style.background).includes('--dsw-alias-button-floating-hover'), '键盘聚焦同样给反馈')
  button.props.onBlur()
  page.rerender()
  button = one(page.tree, 'data-mailbox-quote-button')
  assert.ok(String(button.props.style.background).includes('--dsw-alias-button-floating-fill'))

  let prevented = 0
  let stopped = 0
  const press = { preventDefault() { prevented += 1 }, stopPropagation() { stopped += 1 } }
  button.props.onMouseDown(press)
  assert.equal(prevented, 1, 'mousedown preventDefault:按按钮时浏览器不清选区、不移焦点')
  assert.equal(stopped, 1, 'mousedown stopPropagation:不冒泡给原控件')
  button.props.onPointerDown(press)
  assert.equal(prevented, 2)
  assert.equal(stopped, 2)
  assert.equal(fx.state.removed, 0, '按浮层按钮不会清掉选区')
  assert.equal(fx.state.collapsed, false)
  // 点在浮层按钮自己身上:document 级 mousedown / mouseup 不清浮层(交给 click 插入)
  page.document.dispatch('mousedown', { button: 0, target: quoteButtonTarget(), clientX: 0, clientY: 0 })
  page.document.dispatch('mouseup', { button: 0, target: quoteButtonTarget(), clientX: 0, clientY: 0, detail: 1 })
  page.rerender()
  one(page.tree, 'data-mailbox-quote-button')
})

test('引用文本·插入①:空草稿 → 引用块进入回复框;聚焦、光标落末尾、滚到底、清选区、不自动发送、不展开', async () => {
  const page = await mountPage({ threads: [thread('m-1', '主题', 'open', [{ role: 'model', text: '模型正文', at: 100 }])] })
  page.click('data-mailbox-thread')
  const fx = installQuoteHarness(page, { text: '第一行\n第二行' })
  const input = attachReplyInput(page)
  assert.equal(one(page.tree, 'data-mailbox-reply-input').props.value, '')
  dragSelectQuote(page, fx)
  let button = one(page.tree, 'data-mailbox-quote-button')
  assert.equal(byAttr(page.tree, 'data-mailbox-reply-expand').length, 1)
  assert.equal(one(page.tree, 'data-mailbox-composer').props['data-mailbox-reply-expanded'], '0')
  let prevented = 0
  let stopped = 0
  button.props.onClick({ preventDefault() { prevented += 1 }, stopPropagation() { stopped += 1 } })
  page.rerender()
  const expected = '> 第一行\n> 第二行\n\n'
  assert.equal(one(page.tree, 'data-mailbox-reply-input').props.value, expected, '受控输入框的值就是追加后的草稿')
  assert.equal(page.store.get('dsh.mailbox.reply:s-1:m-1'), expected, '草稿照常写进 localStorage(按会话 + 串)')
  assert.equal(prevented, 1, 'click preventDefault')
  assert.equal(stopped, 1, 'click stopPropagation:不触犯任何原点击处理')
  assert.equal(byAttr(page.tree, 'data-mailbox-quote-button').length, 0, '点完浮层收起')
  assert.equal(fx.state.removed, 1, '插入后清掉浏览器选区')
  assert.equal(fx.state.collapsed, true)
  assert.ok(input.calls.focus.length >= 1, '输入框确实被聚焦')
  assert.deepEqual(input.calls.focus[0], { preventScroll: true })
  assert.deepEqual(input.calls.ranges[input.calls.ranges.length - 1], [expected.length, expected.length], '光标放到整段草稿末尾(引用块下面的空行)')
  assert.equal(input.scrollTop, 120, '输入框滚到末尾,光标可见')
  assert.equal(page.fetchLog.calls.length, 0, '只加引用,不自动发送')
  assert.equal(one(page.tree, 'data-mailbox-composer').props['data-mailbox-reply-expanded'], '0', '不自动展开')
  assert.equal(byAttr(page.tree, 'data-mailbox-pending-images').length, 0)
  page.click('data-mailbox-reply-expand')
  assert.equal(one(page.tree, 'data-mailbox-reply-input').props.value, expected, '展开后同一份草稿原样带着引用块')
})

test('引用文本·插入②:已有草稿保留并追加;可连续引用两条;接着打字后发送仍走原 append-message 带整段组合文本', async () => {
  const page = await mountPage({ threads: [thread('m-1', '主题', 'open', [{ role: 'model', text: '模型正文', at: 100 }])] })
  page.click('data-mailbox-thread')
  page.type('data-mailbox-reply-input', '我先写好的草稿\n')
  const fx = installQuoteHarness(page, { text: '第一条引用' })
  attachReplyInput(page)
  dragSelectQuote(page, fx)
  page.click('data-mailbox-quote-button')
  let expected = '我先写好的草稿\n\n> 第一条引用\n\n'
  assert.equal(one(page.tree, 'data-mailbox-reply-input').props.value, expected, '原草稿「我先写好的草稿」保留,引用块隔空行接在后面')
  // 第二次拖选:改选段内容(模拟用户又划了另一段)
  fx.state.collapsed = false
  fx.state.rangeCount = 1
  fx.state.text = '第二条引用\n续行'
  dragSelectQuote(page, fx)
  one(page.tree, 'data-mailbox-quote-button')
  page.click('data-mailbox-quote-button')
  expected = '我先写好的草稿\n\n> 第一条引用\n\n> 第二条引用\n> 续行\n\n'
  assert.equal(one(page.tree, 'data-mailbox-reply-input').props.value, expected, '连续引用两条都不覆盖已有文字')
  assert.equal(page.store.get('dsh.mailbox.reply:s-1:m-1'), expected)
  // 用户在引用块下面接着打字,然后照常发送
  page.type('data-mailbox-reply-input', expected + '我接着问')
  page.click('data-mailbox-reply-send')
  await new Promise((resolve) => setTimeout(resolve, 0))
  page.rerender()
  const writes = page.fetchLog.calls.filter((call) => call.url === '/api/mailbox/write')
  assert.equal(writes.length, 1)
  const payload = JSON.parse(String(writes[0].body))
  assert.equal(payload.op, 'append-message')
  assert.equal(payload.threadId, 'm-1')
  assert.equal(payload.text, expected + '我接着问', '发出去的就是包含引用块的整段正文,由原来的 mailbox append-message 转发')
  assert.equal(Object.prototype.hasOwnProperty.call(payload, 'createTask'), false)
})

test('引用文本·收起:选区折叠 / 滚动 / Esc / resize / 失焦 / 展开 / 切串 都消失;其它键不误收;收起后旧浮层不复活', async () => {
  const page = await mountPage({
    threads: [
      thread('m-1', '主题', 'open', [{ role: 'model', text: '正文一', at: 100 }]),
      thread('m-2', '别的串', 'open', [{ role: 'model', text: '正文二', at: 200 }]),
    ],
  })
  page.click('data-mailbox-thread', 0)
  const fx = installQuoteHarness(page)
  const count = () => byAttr(page.tree, 'data-mailbox-quote-button').length
  const show = () => { dragSelectQuote(page, fx); one(page.tree, 'data-mailbox-quote-button') }
  show()
  fx.state.collapsed = true
  fx.state.rangeCount = 0
  page.document.dispatch('selectionchange', {})
  page.rerender()
  assert.equal(count(), 0, '选区被浏览器清掉 → 收起')
  fx.state.collapsed = false
  fx.state.rangeCount = 1
  show()
  page.document.dispatch('scroll', { target: { nodeType: 1, closest() { return null } } })
  page.rerender()
  assert.equal(count(), 0, '消息区 / 页面滚动 → 收起')
  show()
  page.document.dispatch('keydown', { key: 'Escape' })
  page.rerender()
  assert.equal(count(), 0, 'Esc → 收起')
  show()
  page.document.dispatch('keydown', { key: 'a' })
  page.rerender()
  assert.equal(count(), 1, '别的键不误收')
  page.window.dispatch('resize', {})
  page.rerender()
  assert.equal(count(), 0, '窗口 resize → 收起(旧坐标不再可信)')
  show()
  page.window.dispatch('blur', {})
  page.rerender()
  assert.equal(count(), 0, '窗口失焦 → 收起')
  show()
  page.click('data-mailbox-reply-expand')
  assert.equal(count(), 0, '展开成全屏编辑器 → 收起')
  page.click('data-mailbox-reply-collapse')
  assert.equal(count(), 0, '收起编辑器后旧浮层不会自己复活')
  fx.scroller.contains = () => true
  show()
  page.click('data-mailbox-thread', 1)
  assert.equal(count(), 0, '切到另一条串 → 旧串的选区浮层作废')
})

test('引用文本·窄屏:600px 宽窗口里按钮仍夹在屏内;贴顶的选区翻到下方,贴右的居中夹回右留白内', async () => {
  const page = await mountPage({ narrow: true, threads: [thread('m-1', '主题', 'open', [{ role: 'model', text: '正文', at: 100 }])] })
  page.click('data-mailbox-thread')
  const fx = installQuoteHarness(page, { rect: { left: 570, top: 300, right: 600, bottom: 320, width: 30, height: 20 } })
  dragSelectQuote(page, fx)
  let button = one(page.tree, 'data-mailbox-quote-button')
  assert.equal(button.props.style.left, '512px', '600 - 80 - 8 = 512,右沿正好留 8px')
  assert.equal(button.props.style.top, '262px')
  assert.equal(button.props['data-mailbox-quote-placement'], 'above')
  assert.ok(512 >= 8 && 512 + 80 <= 600 - 8)
  fx.state.rect = { left: 570, top: 6, right: 600, bottom: 26, width: 30, height: 20 }
  dragSelectQuote(page, fx)
  button = one(page.tree, 'data-mailbox-quote-button')
  assert.equal(button.props['data-mailbox-quote-placement'], 'below', '贴顶放不下 → 翻到选区下方')
  assert.equal(button.props.style.top, '34px', '26 + 8 = 34')
  assert.equal(button.props.style.left, '512px')
 assert.ok(34 >= 8 && 34 + 30 <= 800 - 8)
})

// ── 2026-12-17:主会话归档串的来源角标与首见已读 ─────────────────────────────

test('主会话归档·纯函数:isMainArchivedThread 只认 metadata.source=main-session-archive,老串 / 别的来源都是 false', async () => {
  const spec = await loadBundle()
  const M = spec.factory(() => createReactRuntime().react).__internals
  assert.equal(M.isMainArchivedThread({ metadata: { source: 'main-session-archive' } }), true)
  assert.equal(M.isMainArchivedThread({ metadata: { source: 'user' } }), false)
  assert.equal(M.isMainArchivedThread({ metadata: null }), false)
  assert.equal(M.isMainArchivedThread({}), false)
  assert.equal(M.isMainArchivedThread(null), false)
  assert.equal(M.isMainArchivedThread('x'), false)
})

test('主会话归档①:左栏与详情都带「主会话归档」中性角标;首见按已读、落时间组不置顶未读组,多行/引用/代码块照常渲染', async () => {
  const userText = '部署脚本报 502 怎么办?\n第二行细节'
  const replyText = '是网关超时。\n\n> 先查上游\n\n```bash\ncurl -v http://127.0.0.1/health\n```'
  const base = thread('m-arch-1', '部署排查留档', 'open', [
    { role: 'user', text: userText, at: 1900 },
    { role: 'model', text: replyText, at: 2000 },
  ])
  const archived = {
    ...base,
    metadata: { source: 'main-session-archive', sessionId: 's-1', contentHash: 'a'.repeat(64), timeSource: 'clock' },
  }
  const page = await mountPage({ threads: [archived] })
  // 未见过的归档串沿用既有首见补已读:两条消息中 model 那条不算未读;因此落「一天内」时间组,不被置顶进「未读」组
  assert.deepEqual(groupKeys(page.tree), ['day'])
  assert.deepEqual(groupThreadIds(page.tree, 'day'), ['m-arch-1'])
  const row = one(page.tree, 'data-mailbox-thread')
  assert.equal(row.props['data-mailbox-thread-unread'], '0')
  assert.equal(row.props['data-mailbox-thread-unreplied'], '0')
  const rowBadge = one(row, 'data-mailbox-thread-archived')
  assert.equal(textOf(rowBadge), '主会话归档')
  assert.match(String(rowBadge.props.title), /从主会话对话归档/u)
  assert.match(String(rowBadge.props.title), /不是信箱新来信/u)
  assert.equal(rowBadge.props.style.color, page.exported.__internals.styles.badgeMuted.color, '中性色,不抢未读/待回复的告警色')
  // 点开:详情的标题行也有且只有一颗同样的来源角标
  page.click('data-mailbox-thread')
  const detail = one(page.tree, 'data-mailbox-detail')
  assert.equal(detail.props['data-mailbox-detail'], 'm-arch-1')
  assert.equal(findAllByAttr(detail, 'data-mailbox-detail-archived').length, 1)
  assert.equal(textOf(one(detail, 'data-mailbox-detail-archived')), '主会话归档')
  // 两种角色的消息按原有样式渲染:user = 「我」, model = 「主会话」;原多行文本逐字在内
  const messageNodes = findAllByAttr(detail, 'data-mailbox-message')
  assert.equal(messageNodes.length, 2)
  assert.equal(messageNodes[0].props['data-mailbox-message-role'], 'user')
  assert.equal(messageNodes[1].props['data-mailbox-message-role'], 'model')
  const userNode = findAll(messageNodes[0], (node) => node.props !== undefined && node.props['data-mailbox-message-text'] !== undefined)[0]
  const modelNode = findAll(messageNodes[1], (node) => node.props !== undefined && node.props['data-mailbox-message-text'] !== undefined)[0]
  assert.equal(textOf(userNode), userText)
  assert.equal(textOf(modelNode).includes('是网关超时。'), true)
  assert.equal(textOf(modelNode).includes('先查上游'), true, '引用块里的文字照常显示')
  assert.equal(textOf(messageNodes[0]).includes('我'), true)
  assert.equal(textOf(messageNodes[1]).includes('主会话'), true)
  const pre = findAll(modelNode, (node) => node.type === 'pre')
  assert.equal(pre.length, 1, '代码块照常渲染成 pre')
  assert.equal(textOf(pre[0]).includes('curl -v http://127.0.0.1/health'), true)
  assert.equal(findAll(modelNode, (node) => node.type === 'blockquote').length, 1, '引用块照常渲染')
  // 回复框仍在,归档串可继续回复
  assert.equal(one(page.tree, 'data-mailbox-reply-input').props.disabled, false)
})

test('主会话归档②:普通串不显示归档角标;已归档串被用户标为未读 / 后续回复仍按原规则显示未读与待回复', async () => {
  const plain = await mountPage({ threads: [thread('m-plain', '普通串', 'open', [{ role: 'user', text: '问', at: 2000 }])] })
  assert.equal(findAllByAttr(plain.tree, 'data-mailbox-thread-archived').length, 0)
  plain.click('data-mailbox-thread')
  assert.equal(findAllByAttr(one(plain.tree, 'data-mailbox-detail'), 'data-mailbox-detail-archived').length, 0)
  // 归档串 + 用户后来在信箱里回复:正常变「待回复」,归档角标不掩盖待回复徽标
  const base = thread('m-arch-2', '归档后追问', 'open', [
    { role: 'user', text: '原问', at: 1800 },
    { role: 'model', text: '原答', at: 1900 },
    { role: 'user', text: '用户在信箱里的追问', at: 2000 },
  ])
  const archived = { ...base, metadata: { source: 'main-session-archive', sessionId: 's-1', contentHash: 'b'.repeat(64), timeSource: 'clock' } }
  const page = await mountPage({ threads: [archived] })
  const row = one(page.tree, 'data-mailbox-thread')
  assert.equal(row.props['data-mailbox-thread-unreplied'], '1')
  assert.equal(textOf(row).includes('待回复'), true)
  assert.equal(findAllByAttr(row, 'data-mailbox-thread-archived').length, 1)
})
