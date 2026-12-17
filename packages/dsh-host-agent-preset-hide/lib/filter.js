/**
 * dsh-host-agent-preset-hide —— 纯函数部分（零 import、无副作用，便于单测）。
 *
 * 两件事：把隐藏集合里的 preset id 从 `agentPresets/list` 的返回里摘掉；
 * 校验本行的配置。
 */

/**
 * 从花名册里摘掉隐藏项。
 *
 * 未命中任何隐藏项时**返回入参引用本身**（identity 不变）—— 让"没配隐藏 / 没匹配到"
 * 与"改过"在调用侧可区分，也避免给连接侧制造无谓的新对象。
 *
 * 形状不认（null / 非对象 / presets 不是数组）时原样返回，**绝不抛错**：
 * 本插件不能把一次界面拉列表变成失败。
 *
 * @param {unknown} roster - 宿主 `agentPresets/list` 的返回值：`{ presets: [{ id, ... }] }`。
 * @param {ReadonlySet<string> | { has(id: string): boolean } | null | undefined} hidden -
 *   隐藏集合；空集 / 缺省 ⇒ no-op。
 * @returns {unknown} 过滤后的花名册，或入参本身。
 */
export function filterRoster(roster, hidden) {
  if (roster === null || typeof roster !== 'object') return roster
  if (hidden === null || hidden === undefined || typeof hidden.has !== 'function') return roster
  if (hidden.size === 0) return roster
  const presets = /** @type {{ presets?: unknown }} */ (roster).presets
  if (!Array.isArray(presets)) return roster
  const kept = presets.filter((preset) => {
    const id = preset !== null && typeof preset === 'object' ? preset.id : undefined
    return typeof id !== 'string' || !hidden.has(id)
  })
  if (kept.length === presets.length) return roster
  return { .../** @type {object} */ (roster), presets: kept }
}

/**
 * 校验并规整配置。
 *
 * 失败语义：**不抛错**。`apply()` 跑在宿主启动路径上（`dsh-app-boot` 的 `root.update()`），
 * 抛错会打断冷启动；调用侧拿到 `{ok:false}` 后只打一条 error、本插件不生效，其余插件照常。
 *
 * @param {unknown} config - 本行 `cordis.patch.yml` 的 `config`。
 * @returns {{ ok: true, hidden: string[] } | { ok: false, reason: string }}
 */
export function resolveConfig(config) {
  if (config === undefined || config === null) return { ok: true, hidden: [] }
  if (typeof config !== 'object' || Array.isArray(config)) return { ok: false, reason: 'config 必须是对象' }
  for (const key of Object.keys(config)) {
    if (key !== 'hidden') return { ok: false, reason: `不认得的配置键：${key}（只支持 hidden）` }
  }
  const raw = /** @type {{ hidden?: unknown }} */ (config).hidden
  if (raw === undefined) return { ok: true, hidden: [] }
  if (!Array.isArray(raw)) return { ok: false, reason: 'hidden 必须是 preset id 的字符串数组' }
  const hidden = []
  for (const entry of raw) {
    if (typeof entry !== 'string' || entry.trim() === '') return { ok: false, reason: 'hidden 里每一项都必须是非空字符串' }
    if (!hidden.includes(entry.trim())) hidden.push(entry.trim())
  }
  return { ok: true, hidden }
}
