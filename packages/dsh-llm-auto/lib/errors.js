/**
 * dsh-llm-auto —— 失败分类与聚合错误。
 *
 * ## 判定「可回退」的口径(实测 + 源码双向确认后定稿)
 *
 * 真机观测(dsh 0.1.6-alpha.2,嵌套 `ctx.llm.stream`):
 *  - 不存在的 provider ⇒ 终止分片 `finish{kind:'error', failure:{code:'NO_ADAPTER'}}`;
 *  - 存在 provider + 错误 model id ⇒ `UNKNOWN_MODEL`;
 *  - 缺凭据 ⇒ `MISSING_CREDENTIAL`;
 *  - 上游 5xx ⇒ `SERVER`(且**已先发过一个全零 usage 分片**再报错)。
 *
 * 由此得出两条硬约束:
 *  1. 失败**不是抛异常**来到调用方的,而是终止分片里的 `failure.code`;
 *  2. 上游错误码空间是开放的(各 SDK 会带来自定义码),所以**白名单式**判定会把
 *     `SERVER` 这类真实错误漏成"不回退"。
 *
 * 因此本插件采用「黑名单 + 默认回退」:只要**还没向调用方交出任何内容**,
 * 除少数明确不该换路由的错误码外一律回退。最坏后果只是多发一条上游请求,
 * 而"半截回答 + 重新回答"由适配器的 committed 判定从结构上排除。
 *
 * ## 可回退码 ≠ 可重试码
 *
 * "换下一条路由"是黑名单式(错误码空间开放,白名单会漏),但"原地重试"是**白名单式**
 * —— 重试比切换贵(同一路由重复计费),永久错误(NO_ADAPTER / UNKNOWN_MODEL /
 * MISSING_CREDENTIAL 等)不值得白撞 N 次。可重试码不在本模块,而是随重试策略
 * (见 `retry.js`,默认值复用官方 `resolveRetryPolicy`)走,默认集合为
 * `EMPTY_RESPONSE / RATE_LIMIT / SERVER / TIMEOUT / TRANSPORT`。
 *
 * ## 窗口额度耗尽:既是"可回退"、也是"不可重试"(0.9.1 起)
 *
 * 上游用 `429 RATE_LIMITED` 表达"这个窗口的额度已经用尽"时,错误码落在瞬时白名单里 ⇒
 * 适配器会白重试 5 次(时间窗的重置在几天后,重试等不到)。判据见
 * {@link isQuotaExhaustedFailure},认定之后:① 适配器**不原地重试**,直接切下一条;
 * ② 宿主据此补查额度、确认后冷却该 provider(见 lib/index.js 的 `onRouteFailure`)。
 * 两处共用同一个判据函数,避免"一头认、一头不认"。
 */

/** 本插件在全部路由耗尽时抛出的错误码(稳定、可路由)。 */
export const EXHAUSTED_CODE = 'AUTO_ROUTES_EXHAUSTED'

/**
 * 绝不回退的错误码。
 *
 * - `ABORTED` —— 调用方主动取消,换路由违背意图;
 * - `CONTEXT_WINDOW_EXCEEDED` —— 请求本身超窗,换一条只会再撞一次(且应交给压缩链路处理);
 * - `IMAGE_OFFLOAD_REQUIRED` —— 官方约定:按 `offloadImages` 卸图后重试**同一条**路由。
 */
export const NEVER_FALLBACK_CODES = new Set([
  'ABORTED',
  'CONTEXT_WINDOW_EXCEEDED',
  'IMAGE_OFFLOAD_REQUIRED',
])

/**
 * 常见的「上游不可用」错误码,仅用于日志分级与 README 说明(判定逻辑不依赖它)。
 * 取值来源:`@deepseek-ai/dsh-llm` 的 error.js / types,以及 pi-ai、llm-deepseek、
 * 真机观测到的 SDK 码。
 */
export const KNOWN_UNAVAILABLE_CODES = new Set([
  'RATE_LIMIT',
  'QUOTA',
  'AUTH',
  'MISSING_CREDENTIAL',
  'INVALID_CREDENTIAL',
  'NO_CREDENTIAL_STORE',
  'TIMEOUT',
  'SERVER',
  'NO_ADAPTER',
  'UNKNOWN_MODEL',
  'EMPTY_RESPONSE',
  'STREAM_CLOSED',
  'DISCOVERY_FAILED',
  'DISCOVERY_UNSUPPORTED',
  'NETWORK',
  'CONNECT_FAILED',
  'OVERLOADED',
  'UNAVAILABLE',
  'BAD_GATEWAY',
  'UNKNOWN',
])

/**
 * 这条失败是否允许「换下一条路由」。
 *
 * 注意:调用方还必须额外满足「尚未交出任何内容」—— 那条约束由适配器负责,
 * 这里只看错误码本身。
 * @param code - 终止分片 `reason.failure.code`(可能是 undefined)。
 * @returns 允许回退时为 true。
 */
export function isFallbackCode(code) {
  if (typeof code !== 'string' || code.length === 0) return true // 拿不到码:宁可多试一条
  return !NEVER_FALLBACK_CODES.has(code)
}

/**
 * 把一次失败压成一行摘要(写日志与聚合消息共用),并做长度截断。
 * @param failure - `{ code, message, status? }` 或 undefined。
 * @param maxChars - 单行上限。
 * @returns 形如 `SERVER(502): OpenAI API error (502): 502 status code`。
 */
export function summarizeFailure(failure, maxChars = 200) {
  if (failure === null || failure === undefined) return '未知失败'
  const code = typeof failure.code === 'string' && failure.code.length > 0 ? failure.code : 'UNKNOWN'
  const status = Number.isInteger(failure.status) ? `(${failure.status})` : ''
  const raw = typeof failure.message === 'string' && failure.message.length > 0 ? failure.message : '(无消息)'
  const message = raw.length > maxChars ? `${raw.slice(0, maxChars)}…` : raw
  return `${code}${status}: ${message}`
}

/** 从任意抛出物里取出可序列化的失败事实。 */
export function failureFromThrown(error) {
  const code = typeof error?.code === 'string' && error.code.length > 0 ? error.code : 'UNKNOWN'
  const message = typeof error?.message === 'string' && error.message.length > 0 ? error.message : String(error)
  return { code, message }
}

/**
 * 构造「全部路由都失败」的聚合错误。
 *
 * 返回 `LlmError`(而不是裸 AggregateError):`LlmRuntime` 的最终边界
 * (`adapterFailureChunk` → `normalizeLlmFailure`)只信任 `instanceof HarnessError`
 * 的错误码,裸 AggregateError 会把码降级成 `UNKNOWN`。用 `LlmError` 既能保留
 * 可路由的码,又能通过 `cause` 挂上逐条的原始失败。
 *
 * @param attempts - 逐条路由的最终失败记录 `[{ index, try, provider, model, code, message, status?, elapsedMs }]`;
 *   `try` 为该路由的总尝试次数(1 = 没重试过);每条路由只应有一条(重试记录不进聚合)。
 * @param LlmErrorClass - `@deepseek-ai/dsh-llm` 的 `LlmError`(由调用方注入,便于单测替换)。
 * @param prefix - 日志/错误消息前缀(入口名:`auto` 缺省保持原文案,`auto-fast` 用于区分两个入口);只影响文案,错误码与结构不变。
 * @returns 可直接 throw 的 LlmError。
 */
export function buildExhaustedError(attempts, LlmErrorClass, prefix = 'auto') {
  const lines = attempts.map((a) => {
    const status = Number.isInteger(a.status) ? `(HTTP ${a.status})` : ''
    const raw = typeof a.message === 'string' && a.message.length > 0 ? a.message : '(上游未给出原因)'
    const message = raw.length > 300 ? `${raw.slice(0, 300)}…` : raw
    const tries = Number.isInteger(a.try) && a.try > 1 ? `，共 ${a.try} 次尝试` : ''
    return `  ${a.index}) ${a.provider}/${a.model} → ${a.code}${status}: ${message}（${a.elapsedMs} ms${tries}）`
  })
  const message = [`${prefix}: 全部 ${attempts.length} 条路由均失败`, ...lines].join('\n')
  const causes = attempts.map((a) => Object.assign(new Error(`${a.provider}/${a.model}: ${a.message}`), { code: a.code }))
  return new LlmErrorClass(message, EXHAUSTED_CODE, { cause: new AggregateError(causes, `${prefix}: ${attempts.length} 条路由全部失败`) })
}

/**
 * 上游报文是不是在说「某个**窗口**的额度用完了」。
 *
 * 为什么需要它(0.9.1 的修复):0.8.0 只认 `insufficient quota/balance/credits`
 * 与 `(quota|usage limit) exceeded/exhausted/reached` 两种写法,而 Command Code 的实际文案把
 * 动词放在最前、窗口名与 `limit` 拆开:
 * `You've reached your weekly usage limit for your plan. Your limit resets at 2026-10-11T14:03:03.630Z.`
 * ⇒ 旧判据对它是 **false**:一次都不补查、永不冷却,于是每次请求都先白撞 CC 并原地重试 6 次
 * (2026-10-09 真机现场:`used 35.03 / cap 35`、`exceeded: true`,额度快照里本来就是耗尽态)。
 *
 * 判据四条**取或**(全部大小写不敏感):
 *  ① `insufficient` + 分隔符 + 可选**一个**限定词 + 额度词(0.8.0 原文案保留,2026-12-14 扩展):
 *     分隔符 = 空白/下划线/连字符;末尾仍必须是 `quota|balance|credit(s)`(单复数都认)。
 *     例:`insufficient_user_quota`、`insufficient_quota`、`insufficient_balance`、`insufficient_credits`
 *     命中;`insufficient_permissions`、`insufficient_funds_for_refund` 不命中(语义不是余额/额度耗尽);
 *  ② `(quota|usage limit) exceeded|exhausted|reached`(0.8.0 原文案,逐字保留);
 *  ③ **窗口词 + 额度词 + 耗尽/重置词三者同时成立**(词序不限)—— 覆盖 CC 那种写法;
 *  ④ 上游中文原文 `预扣金额不足`(new-api 的 HTTP 402;真实报文同时带
 *     `insufficient_user_quota` 已由 ① 命中,这条兜住只剩中文 message、码被省略的形态)。
 *
 * ① 的边界:只允许额度词前有一个限定词(如 `user`),不是把 `insufficient` 后任意内容都算额度。
 * 宿主 app.asar 的 `isQuotaExceededError` 是内置的、不能为本修复改动;本函数是 llm-auto 自己那层。
 * ⚠ 对没有额度查询接口的 provider(按量计费通道),补查立即返回、拿不到重置时刻 ⇒ 这里命中后只记
 * `DEFAULT_GATE_MS`(5 分钟)短闸门(见 lib/index.js 的 onRouteFailure),不是永久冷却。
 *
 * ⚠ 判据要求明确的额度词,不是"出现 insufficient 就算":`429 rate limit exceeded, retry after 5s` 这类
 * **瞬时速率限制**没有额度词 ⇒ 仍是 false(它该由路由内重试兜着)。
 * ⚠ 这一条只决定"要不要补查额度 / 要不要原地重试"。命中后先记 5 分钟短闸门(见 index.js 的
 * `onRouteFailure`);补查确认有档位耗尽才改成到重置时刻,查不到则只保留这条短闸门,不改记确认终点。
 * @param message - 失败报文(任意值,坏形状给 false)。
 * @returns 疑似窗口额度耗尽为 true。
 */
export function isQuotaWindowMessage(message) {
  if (typeof message !== 'string' || message.length === 0) return false
  // ①：分隔符 + 至多一个限定词（如 user） + 额度词；词边界防止把 insufficient_permissions 等误判成额度。
  if (/\binsufficient[\s_-]+(?:[a-z][a-z0-9]*[\s_-]+)?(?:quota|balance|credits?)\b/iu.test(message)) return true
  // ④：上游 HTTP 402 的中文原文（即使 code 丢失，只凭 message 也能判成额度）。
  if (/预扣金额不足/u.test(message)) return true
  if (/(?:quota|usage[-_ ]?limit) (?:exceeded|exhausted|reached)/iu.test(message)) return true
  const window = /(?:daily|weekly|monthly|hourly|rolling|5[-_ ]?hour|five[-_ ]?hour)/iu
  const quota = /(?:quota|usage[-_ ]?limit|\blimits?\b|credits?)/iu
  const spent = /(?:reached|exceeded|exhausted|\bhit\b|used up|no (?:remaining|left)|resets? (?:at|in)\b)/iu
  return window.test(message) && quota.test(message) && spent.test(message)
}

/**
 * 这条失败是不是「窗口额度耗尽」(判据 + `QUOTA` 码的合取)。
 *
 * 两个调用方共用它,免得判据分叉:
 *  · lib/index.js 的 `onRouteFailure` —— 要不要补查额度、要不要冷却;
 *  · lib/adapter.js 的 `canRetry` —— 额度耗尽**不原地重试**(重试 5 次也等不到窗口重置,
 *    纯粹白撞上游 + 白等退避)。
 * @param failure - `{ code, message }`(可省;坏形状给 false)。
 * @returns 是窗口额度耗尽为 true。
 */
export function isQuotaExhaustedFailure(failure) {
  if (failure === null || typeof failure !== 'object') return false
  if (failure.code === 'QUOTA') return true
  return isQuotaWindowMessage(failure.message)
}
