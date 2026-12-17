/**
 * dsh-host-agent-preset-hide v0.1.0
 *
 * 宿主插件：把**配置里列出的 preset id** 从 `agentPresets/list`（界面花名册）里摘掉。
 * 用途只有一个 —— 让「只供内部派活」的预设不再出现在：
 *   · 新会话右下角的预设选择器；
 *   · 设置页「Agent 预设」的列表。
 *
 * ## 为什么需要它（机制事实，改行为前先读）
 * 预设一旦被 `@deepseek-ai/dsh-agent-preset` 注册进 `agentPresets` 注册表，
 * `dsh-agent-preset-registry` 的 `list()`（`Remote('list')` ⇒ `remoteExportList`）
 * 就**无差别**列出全部声明，没有"隐藏/私有"这个概念（0.2.1-rc.5 实测：
 * `AgentPreset` 的 Config 只有 id / name / description / order / plugins），
 * 界面侧 `presetOptions()` 只再滤掉 `broken` 与非编码工具相关的内置项 ⇒ 私有预设必然露头。
 *
 * 而"内部预设"又**必须**留在注册表里：`tool-subagent` 的 `agentPreset: executor`
 * 走的是 `agentPresets.readDocument()` / `mount()`，不经过 `list()`。
 * ⇒ 唯一干净的切点就是花名册这一条出口：只改"界面看得见什么"，
 *   不动注册、不动派活链路。
 *
 * ## 实现：给 `remoteExportList` 打一层只读投影
 * `dsh-api-gateway` 派发 Remote 是**每次调用现取方法**：
 * `Reflect.get(callReceiver, implementation)`（`lib/types/index.js:601-602`），
 * `implementation` 缺省 = 方法名 `remoteExportList`。所以在服务实例上盖一个同名自有属性即可
 * 拦下这一次调用，**不需要**碰 app.asar 里的随包代码，也不需要重启宿主。
 *
 * 语义边界（如实）：
 *   · 只影响 `agentPresets/list`；`read` / `select` / 派活时的 `mount` 一概不动；
 *   · 隐藏项**仍然存在**：知道 id 的人照样能 select、能读到声明 YAML，这不是权限门；
 *   · 上游若改了方法名 / 派发方式，这里会打一条 error 并**静默不生效**（fail-open，
 *     绝不把一次界面拉列表变成失败，也绝不抛错打断宿主启动）；
 *   · 插件卸载时把盖上去的属性撤掉（撤不掉也只是多一层恒等包装，行为无变化）。
 *
 * ## 生效方式
 * 本插件的行来自包内 `cordis.patch.yml`（bundle 层）⇒ 装/卸本包由 DSH 的插件管理改
 * `dsh.profile.bundles` 触发重组合，**不用重启宿主**；改 `config.hidden` 后若没反应，
 * 在 profile 的 cordis.patch.yml 改一处非 volatile 键（或重启）即可重读全部 bundle 层。
 */

import { filterRoster, resolveConfig } from './filter.js'

// 配置校验与过滤都住在 filter.js（纯函数、零依赖、有单测）；这里只是转出，方便外部按包入口取用。
export { filterRoster, resolveConfig }

export const name = 'preset-hide'

const VERSION = '0.1.0'
/** Cordis 的 traceable 代理用它交出底层服务实例（`@deepseek-ai/cordis` 的 symbols.original）。 */
const ORIGINAL = Symbol.for('cordis.original')

/**
 * 当前生效的隐藏集合。
 *
 * 放在模块作用域而不是闭包里：配置热重载会重跑 `apply()`，但已盖在服务实例上的包装函数
 * 不会跟着换；包装函数每次调用都读这张"活表"，改配置即改行为。
 * @type {Set<string>}
 */
const hiddenIds = new Set()

/**
 * 已盖过补丁的服务实例 → 还原所需的信息（原方法 + 它原本是不是自有属性）。
 * 服务被重建后是新实例，需要重新打补丁，故用 WeakMap 而不是模块级布尔量。
 * @type {WeakMap<object, { original: Function, own: boolean }>}
 */
const patches = new WeakMap()

/**
 * 把 `remoteExportList` 换成"摘掉隐藏项"的投影（幂等）。
 *
 * @param {unknown} service - `agentPresets` 服务（可能是 traceable 代理）。
 * @param {(fn: 'info'|'warn'|'error', message: string) => void} log - 双通路日志出口。
 * @returns {{ raw: object, fresh: boolean } | undefined} 成功时返回底层实例与"本次是否新盖上"。
 */
function mount(service, log) {
  if (service === null || typeof service !== 'object') return undefined
  const raw = /** @type {any} */ (service)[ORIGINAL] ?? service
  if (patches.has(raw)) return { raw, fresh: false }
  const original = Reflect.get(raw, 'remoteExportList')
  if (typeof original !== 'function') {
    log('error', 'agentPresets 上没有 remoteExportList ⇒ 无法接管花名册（上游可能改过派发方式），本插件不生效')
    return undefined
  }
  const own = Object.prototype.hasOwnProperty.call(raw, 'remoteExportList')
  const wrapper = async function remoteExportList(...args) {
    const roster = await original.apply(raw, args)
    return filterRoster(roster, hiddenIds)
  }
  try {
    Object.defineProperty(raw, 'remoteExportList', {
      value: wrapper,
      configurable: true,
      writable: true,
      enumerable: false,
    })
  } catch (error) {
    log('error', `无法接管 agentPresets.remoteExportList：${error?.message ?? String(error)}`)
    return undefined
  }
  patches.set(raw, { original, own })
  return { raw, fresh: true }
}

/**
 * 撤掉盖在服务实例上的属性（插件卸载时用）。
 *
 * @param {object} raw - 打过补丁的服务实例。
 * @returns {void}
 */
function restore(raw) {
  const patch = patches.get(raw)
  if (patch === undefined) return
  patches.delete(raw)
  try {
    if (patch.own) {
      Object.defineProperty(raw, 'remoteExportList', {
        value: patch.original,
        configurable: true,
        writable: true,
        enumerable: false,
      })
    } else {
      delete /** @type {any} */ (raw).remoteExportList
    }
  } catch { /* 撤不掉也只是多一层恒等包装：行为不变 */ }
}

/**
 * 插件入口。
 *
 * @param {object} ctx - Cordis 上下文。
 * @param {unknown} [config] - 本行 `config`（`{ hidden: string[] }`）。
 * @returns {void} 无论配置是否合法都正常返回（见 `resolveConfig` 的失败语义）。
 */
export function apply(ctx, config) {
  // 日志双写：ctx.logger 通路 + 宿主 stdout（由桌面端收集）。任一路不可用都不影响另一路。
  const log = (fn, message) => {
    const line = `[${name}] ${message}`
    try { ctx.logger?.[fn]?.(line) } catch { /* logger 不可用时忽略 */ }
    try {
      if (fn === 'error') console.error(line)
      else if (fn === 'warn') console.warn(line)
      else console.log(line)
    } catch { /* stdout 不可用时忽略 */ }
  }

  const resolved = resolveConfig(config)
  if (!resolved.ok) {
    log('error', `配置非法：${resolved.reason} ⇒ 本插件不生效（不隐藏任何预设）`)
    return
  }
  hiddenIds.clear()
  for (const id of resolved.hidden) hiddenIds.add(id)
  if (hiddenIds.size === 0) {
    log('info', 'hidden 为空 ⇒ 不隐藏任何预设（插件静默）')
    return
  }

  const hiddenText = [...hiddenIds].join('、')
  /** 本次 apply 新盖上的实例（卸载时只撤自己盖的那几个）。 */
  const touched = []

  /**
   * 服务可能晚到（inject 回调）也可能被重建（internal/service 兜底）。
   * @param {unknown} service - 当前 `agentPresets` 实例。
   * @returns {void}
   */
  const attach = (service) => {
    const mounted = mount(service, log)
    if (mounted === undefined || !mounted.fresh) return
    touched.push(mounted.raw)
    log('info', `v${VERSION} 已接管 agentPresets/list：界面花名册隐藏 ${hiddenText}`
      + '（预设本身仍注册，read / select / 派活全部不受影响）')
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['agentPresets'], (child) => {
      attach(typeof child.get === 'function' ? child.get('agentPresets') : child.agentPresets)
    })
  } else {
    attach(typeof ctx.get === 'function' ? ctx.get('agentPresets') : undefined)
  }

  // 兜底：service provider 换了实例时，上面的 inject 若没被重跑，这层按需补挂。
  if (typeof ctx.on === 'function') {
    ctx.on('internal/service', () => {
      const service = typeof ctx.get === 'function' ? ctx.get('agentPresets') : undefined
      if (service !== undefined) attach(service)
    })
  }

  // 卸载即撤：把盖上去的 own property 拿掉（服务若已被重建则无操作）。
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      for (const raw of touched) restore(raw)
      touched.length = 0
    }, 'agent-preset-hide: restore remoteExportList')
  }
}
