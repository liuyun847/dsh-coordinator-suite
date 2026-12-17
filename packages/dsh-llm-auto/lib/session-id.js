/**
 * dsh-llm-auto —— 出站会话标识的兜底（`x-opencode-session` 的 `sessionId`）。
 *
 * 背景（2026-12-17）：自建标题器直接 `call.stream({...call.config, messages, system, signal, purpose})`，
 * `call.config` 来自 `llm.prepareCall()` 的控件（只有 provider/model/推理档位/输出上限等），不含 sessionId；
 * rc.3 的 `dsh-llm-pi-ai` 只在 `options.sessionId !== undefined` 时把它交给 pi-ai，pi-ai 只在
 * `sessionId` 为真且目标是 OpenCode（provider `opencode` / `opencode-go`，或 baseUrl 主机 opencode.ai）时
 * 补 `x-opencode-session`。所以标题这类漏传调用一旦走到 `opencode-go` 就会 400 missing_session_id。
 *
 * auto / auto-fast 是经手所有候选路由的网关：在交给嵌套 `ctx.llm.stream` 的**出站副本**上补这个字段。
 * 优先级：
 *  1. 调用方带来的非空 `sessionId` —— 原样保留，绝不覆盖（主循环/宿主内置标题器走这一条）；
 *  2. 调用方漏传/给了空白，且本跳 provider 需要 OpenCode 会话头 —— 用请求内容的确定性指纹派生一个
 *     36 字符 UUID 形状的匿名标识。
 *
 * 为什么是内容指纹而不是每次随机：同一请求在 AutoAdapter 内的原地重试、以及回退到需要该头的
 * provider 时 options 相同 ⇒ 永远是同一个 id；进程重启后也相同；auto 与 auto-fast 对同一请求也相同。
 * 真实会话 id 在 rc.3 的 `GenerateOptions` 里只有 `sessionId` 这一个字段，`LlmAdapter.stream(options)`
 * 拿不到全局 ctx / 当前会话；标题调用连 messages 里都只带新生成的随机 message.id 与截断后的正文，
 * 没有任何真实会话身份可取，所以这里只能稳定派生、不能冒充真实会话。
 *
 * 碰撞边界（如实）：指纹只覆盖 purpose、system、messages 的语义内容（消息顶层随机 `id` 被剔除，
 * 否则每次新建消息都会变）。两个内容完全相同的标题请求（例如不同信箱串正文都是同一句「hi」）会得到
 * 同一个 fallback id —— 它只影响 OpenCode 侧的路由/缓存亲和性，不是鉴权或数据隔离边界。要让它们
 * 各自独立，需要调用方把真实逻辑会话 id 传进来；网关无法凭空恢复没收到的事实。
 *
 * 隐私：上报给 OpenCode 的是 SHA-256 派生出的 UUID 形状伪标识，不直接包含正文；但上游本来就收到
 * 正文，指纹可被知道候选正文的人枚举验证，不能当秘密/匿名化承诺。只在发往需要该头的 provider 时
 * 计算与写入，不落盘、不写日志。
 */
import { createHash } from 'node:crypto'

/** 需要在出站请求上带 OpenCode 会话标识的 provider id（与 pi-ai `isOpenCode` 的 id 两支一致）。 */
export const SESSION_ID_PROVIDERS = Object.freeze(['opencode-go', 'opencode'])
/** 指纹命名空间：换算法或覆盖范围时改版本号，避免新旧 fallback id 混为一谈。 */
export const OUTBOUND_SESSION_NAMESPACE = 'dsh-llm-auto/outbound-session/v1'

/**
 * 该 provider 的嵌套调用是否需要网关兜底会话标识。
 * ⚠ pi-ai 还会把 baseUrl 主机是 opencode.ai 的自定义别名当作 OpenCode；插件配置只有 provider id，
 *    看不到自定义别名的 baseUrl，因此这里只能识别约定的 id。
 * @param provider - 候选路由的 provider id。
 * @returns 需要时为 true。
 */
export function requiresOutboundSessionId(provider) {
  return typeof provider === 'string' && SESSION_ID_PROVIDERS.includes(provider)
}

/** 把 JSON 形状的值序列化成与对象键插入顺序无关的稳定文本（请求消息都是可 JSON 化的冻结数据）。 */
function canonicalJson(value) {
  if (value === null) return 'null'
  const kind = typeof value
  if (kind === 'string' || kind === 'boolean') return JSON.stringify(value)
  if (kind === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null'
  if (kind !== 'object') return 'null'
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item === undefined ? null : item)).join(',')}]`
  const keys = Object.keys(value).filter((key) => {
    const item = value[key]
    return item !== undefined && typeof item !== 'function' && typeof item !== 'symbol'
  }).sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
}

/**
 * 一条消息的会话指纹投影：只剔除消息顶层易变身份 `id`（`createUserMessage` 每次 randomUUID），
 * 其余 role / content / source 等语义字段原样参与。嵌套块里的 id（如工具调用 callId）是内容的一部分，不剔。
 */
function fingerprintMessage(message) {
  if (message === null || typeof message !== 'object' || Array.isArray(message)) return message
  const { id: _volatileId, ...semantic } = message
  return semantic
}

/**
 * 由请求的语义内容派生确定性的匿名会话标识（UUID 形状：36 字符、小写 hex 与连字符、版本位 4 / 变体位 10）。
 *
 * 输入只有 `purpose`、`system`、`messages`（缺省按空处理）：不掺 provider/model/时间/随机数/AbortSignal，
 * 所以 auto 与 auto-fast、原地重试、回退到 opencode-go 时同一请求都得到同一个 id；不同内容/用途/系统提示
 * 得到不同 id。派生绝不抛（无法序列化的异常内容退化成不含 messages 的指纹，仍然非空稳定）。
 * @param options - `GenerateOptions` 形状的原始调用请求（只读）。
 * @returns 稳定的 UUID 形状字符串。
 */
export function deriveFallbackSessionId(options) {
  const hash = createHash('sha256')
  hash.update(OUTBOUND_SESSION_NAMESPACE)
  hash.update('\u0000purpose\u0000')
  hash.update(typeof options?.purpose === 'string' ? options.purpose : '')
  hash.update('\u0000system\u0000')
  hash.update(typeof options?.system === 'string' ? options.system : '')
  hash.update('\u0000messages\u0000')
  let messages = '[]'
  try {
    const list = Array.isArray(options?.messages) ? options.messages : []
    messages = canonicalJson(list.map(fingerprintMessage))
  } catch {
    // 只有畸形/循环引用等异常形状才会到这里：仍给出稳定非空值，不让标识派生拖垮请求本身。
  }
  hash.update(messages)
  const bytes = hash.digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

/**
 * 网关出站 `sessionId` 的唯一决策口：调用方非空原值 > 需要该头的 provider 的确定性 fallback。
 * @param options - 调用方交给适配器的原始请求（不改入参）。
 * @param route - 本次候选路由 `{ provider, model, ... }`。
 * @returns 应写入出站副本的字符串；不需要补且调用方没给时 undefined。
 */
export function resolveOutboundSessionId(options, route) {
  const supplied = options?.sessionId
  if (typeof supplied === 'string' && supplied.trim().length > 0) return supplied
  if (!requiresOutboundSessionId(route?.provider)) return undefined
  return deriveFallbackSessionId(options)
}
