/**
 * 信箱串的**短标题生成器**(2026-12-14):把用户写进新串的**全文**交给一次**独立**的模型调用,
 * 拿回一句短标题。
 *
 * ## 为什么照抄 dsh-host-taskboard 的 lib/title.js
 * 任务板那套是「会话标题的实测修好版」:参数(512 输出预算 / 20 秒超时 / 首行 + 剥引号书名号序号)
 * 每一条都有真实网络取证。信箱与任务板是同一个形状的问题(用户一段话 → 一句短标题),
 * 所以这里**逐项照抄**,只改三处:system 提示词(信箱的串是问答串)、日志文件、source.kind。
 *
 * ## 为什么不占主会话轮次
 * 不走 agent.followup / steer,也不同 Agent 对话:直接 `ctx.llm.prepareCall()` 拿一次一次性调用句柄,
 * 自己消费流(宿主 LlmRuntime.prepareCall 返回 PreparedLlmCall,取证见任务板 lib/title.js 顶部)。
 * 主会话在跑还是在等都不影响它;每个串的生成是各自独立的 Promise(plugin.js 的 titleJobs 记账),
 * 多个串同时建 = 多个独立调用,互不排队、互不覆盖。
 *
 * ## 失败一律降级,绝不冒泡
 * 拿不到 ctx.llm、路由为空、超时、模型回空、被截断 —— 任何一种都只让标题退回
 * **本地截取**(正文首行 / 180 字节),并记 thread.titleError + 一行文件日志;
 * **绝不**让建串失败,也**绝不**碰主会话的轮次。
 *
 * ## 成本 / 延迟量级
 *   · 输入被收敛(见 TITLE_INPUT_BYTES,前 6000 字节 ≈ 2000 汉字):标题只需要"看出来是件什么事";
 *   · 输出预算 512 token(不是 64:本机路由默认会先吐推理 token,64 会被推理吃光,正文为空 ——
 *     任务板 2026-11-30 用真实网络把三家通道都实测过);实际正文通常只有 10~20 token;
 *   · 端到端 = 一次普通首字延迟 + 几十个 token,本机 deepseek 通道通常 1~3 秒;
 *   · 失败率 ≈ 该模型通道的正常失败率;另有 20 秒硬超时 + 空标题判定兜底。
 */

import { logTitleEvent } from './title-log.js'

/** 送给标题模型的最大输入字节(≈2000 汉字;超出部分不参与生成,**原文仍完整存在 thread.messages**)。 */
export const TITLE_INPUT_BYTES = 6000

/**
 * 标题调用的输出 token 上限(**照抄任务板的实测值,别改回 64**)。
 *
 * 64 是本机失败的真因,已被真实网络实测钉死:本机路由是 auto,适配器"默认档"由上游自己决定,
 * 而链上几家默认都会先吐推理 token —— out=64 全被推理吃光(推理 130~600 字),finish=max-tokens,正文 0。
 * 把预算提到 512 之后三家全部 finish=stop,正文正常。
 *
 * 为什么不"压推理档":本机会话路由是 auto,而 dsh-llm-auto 只声明一档 max,写 reasoningEffort:'max'
 * 恰恰是"逐条路由取最高档"——最坏情况;而请求里带任何别的档位,各 provider 声明里没有就会被
 * resolveCallWithInfo 以 UNSUPPORTED_REASONING_EFFORT 直接拒。所以唯一稳的写法是:
 * **不写档位(除非默认档明显更高),把预算放大到够用**。
 */
export const TITLE_MAX_OUTPUT_TOKENS = 512

/** 端到端硬超时(毫秒)。超时即走本地截取兜底,不重试(重试会把"标题还没回来"拖得更久)。 */
export const TITLE_TIMEOUT_MS = 20000

/** CJK 标题目标字数(照抄宿主 session-title-all-prompts-llm 的 targetCjkCharacters)。 */
export const TITLE_TARGET_CJK = 10

/** 非 CJK 标题目标词数(同上,targetWords)。 */
export const TITLE_TARGET_WORDS = 5

/**
 * 标题 agent 的 system 提示词。
 *
 * 逐条对应宿主 session-title 的既有口径(只回一行纯文本、不加引号/前缀/解释/Markdown),
 * 外加本场景特有的两条:输入是**用户写进信箱新串的一段话**(不是对话历史);
 * 模型忽略指令回了一堆时,取第一行(见 pickTitleFromText)。
 *
 * @returns {string} system 提示词。
 */
export function titleSystemPrompt() {
  return [
    'You name mailbox threads. The user wrote one message to start a Q&A thread; return a short title for it.',
    'Return only the title on one line, in plain text of natural language, with no quotes, prefix, explanation, Markdown, XML, or terminal control codes. No code is allowed.',
    'Use the language of the message.',
    'Aim for about ' + TITLE_TARGET_WORDS + ' words in non-CJK languages or ' + TITLE_TARGET_CJK + ' CJK characters.',
    'Describe what the thread is about, not the fact that it was asked. Drop greetings, filler, and meta words such as "please", "help me", or "I want to".',
    'If the message is too vague to name, still return a short best-effort title instead of explaining.',
  ].join('\n')
}

/**
 * 从模型输出里取标题:第一个非空行,去掉"整行包裹"的强调/引号/中文书名号与行首前缀。
 *
 * **照抄任务板 2026-11-30 的放宽口径**:模型很常见地无视"不要引号/不要 Markdown",
 * 回 `"信箱改造"`、`**标题:信箱改造**`、`1. 信箱改造`、`标题:信箱改造`。
 * 旧口径遇到这些会把整条**丢掉**判 empty-title —— 那是"格式问题被当成失败"。
 * 现在尽量捞出来,只在真的什么都没有时才返回空串。
 *
 * 清理顺序(每一步都只动"包裹整行的东西",不动行内内容):
 *   1. 取第一个非空行;
 *   2. 反复剥掉整行包裹的 ``"`` / `'` / 中文引号 / 中文书名号 / 反引号;
 *   3. 剥掉整行包裹的 1~3 个星号(可嵌套在引号里外都行);
 *   4. 剥掉行首序号与标签前缀(`1.` / `- ` / `标题:` / `Title:` …);
 *   5. 再做一轮 2~3(因为 `"**标题**"` 这种嵌套顺序不定)。
 *
 * @param {unknown} text 模型回的全部文本。
 * @returns {string} 标题(取不到时为空串)。
 */
export function pickTitleFromText(text) {
  const raw = typeof text === 'string' ? text : ''
  const first = raw.split(/\r?\n/u).map((item) => item.trim()).find((item) => item.length > 0) ?? ''
  if (first.length === 0) return ''
  let line = first
  for (let pass = 0; pass < 3; pass += 1) {
    const before = line
    line = stripWrappingQuotes(line)
    line = stripWrappingEmphasis(line)
    if (line === before) break
  }
  line = stripLabelPrefix(line)
  for (let pass = 0; pass < 3; pass += 1) {
    const before = line
    line = stripWrappingQuotes(line)
    line = stripWrappingEmphasis(line)
    if (line === before) break
  }
  return line.trim()
}

/** 整行被一对引号/书名号/反引号包住时的内层(正则见下)。 */
const WRAPPING_QUOTE = /^(?:["'\u201c\u201d\u2018\u2019\u300c\u300d\u300e\u300f\u300a\u300b\u00ab\u00bb`])(\S(?:.*\S)?)(?:["'\u201c\u201d\u2018\u2019\u300c\u300d\u300e\u300f\u300a\u300b\u00ab\u00bb`])$/u

/**
 * 剥掉整行包裹的一对引号(英文直引号、中文引号、书名号、反引号)。
 * @param {string} line 一整行。
 * @returns {string} 剥掉后的内容(没包裹就原样返回)。
 */
function stripWrappingQuotes(line) {
  const hit = WRAPPING_QUOTE.exec(line)
  return hit === null ? line : hit[1].trim()
}

/**
 * 剥掉整行包裹的 1~3 个星号强调(如 `**标题**`)。
 * @param {string} line 一整行。
 * @returns {string} 剥掉后的内容(没包裹就原样返回)。
 */
function stripWrappingEmphasis(line) {
  const hit = /^(\*{1,3})(\S(?:.*\S)?)\1$/u.exec(line)
  return hit === null ? line : hit[2].trim()
}

/**
 * 剥掉行首的序号/标签前缀:`1. `、`- `、`标题:`、`Title:`、`短标题:`。
 *
 * 只剥**一次**(不做循环):模型写 `标题: 1. xxx` 这种双前缀极罕见,而多剥一次就可能
 * 把标题本身开头的 `-` 吃掉。
 *
 * @param {string} line 一整行。
 * @returns {string} 剥掉前缀后的内容。
 */
function stripLabelPrefix(line) {
  const hit = /^(?:[-*\u2022]\s+|\d{1,2}[.)、]\s*|(?:短?标题|title|name)\s*[:：]\s*)/iu.exec(line)
  if (hit === null) return line
  const rest = line.slice(hit[0].length).trim()
  return rest.length === 0 ? line : rest
}

/**
 * 把一段流式输出装配成纯文本(只取 text 块,忽略 reasoning / tool-call)。
 *
 * 依赖注入的 assembler 由 lib/index.js 从宿主 dsh-llm 懒加载后传进来:
 * 本文件保持"零宿主 import",纯 node 下可直接加载做单测。
 *
 * 同时把**可观测性字段**一起带出来:只报 finishKind 时,失败原因只能是"max-tokens"这四个字;
 * 带上 usage 的 outputTokens、推理块字数、块类型分布之后,才能一眼看出"预算是被推理吃光的"
 * 还是"模型压根没吐正文"。
 *
 * @param {AsyncIterable<object>} stream 宿主的原始 chunk 流。
 * @param {object} deps 依赖:`BlockAssembler` 构造器。
 * @param {{signal?: AbortSignal}} [deps2] 取消信号。
 * @returns {Promise<{text: string, finishKind: string, usage?: object, reasoningChars: number, blockTypes: string[], finishFailure?: string}>} 文本与终止原因。
 */
export async function collectTitleText(stream, deps, deps2) {
  const options = deps2 ?? {}
  const assembler = new deps.BlockAssembler()
  let usage
  let reasoningChars = 0
  for await (const chunk of stream) {
    options.signal?.throwIfAborted?.()
    // 推理块不进正文,但**长度**是关键证据:预算常常正好被它吃光
    if (chunk !== null && typeof chunk === 'object' && chunk.type === 'reasoning-delta') {
      reasoningChars += typeof chunk.text === 'string' ? chunk.text.length : 0
    }
    if (chunk !== null && typeof chunk === 'object' && chunk.type === 'usage' && chunk.usage !== null && typeof chunk.usage === 'object') {
      usage = chunk.usage
    }
    assembler.push(chunk)
  }
  const blocks = assembler.blocks()
  const text = blocks
    .filter((block) => block !== null && typeof block === 'object' && block.type === 'text')
    .map((block) => (typeof block.text === 'string' ? block.text : ''))
    .join(' ')
  const blockTypes = blocks
    .filter((block) => block !== null && typeof block === 'object')
    .map((block) => String(block.type ?? '?'))
  const finish = assembler.finish
  const failure = finish?.failure
  return {
    text,
    finishKind: typeof finish?.kind === 'string' ? finish.kind : 'unknown',
    usage: usage === undefined ? undefined : { in: usage.inputTokens, out: usage.outputTokens },
    reasoningChars,
    blockTypes,
    ...failure === undefined || failure === null ? {} : { finishFailure: String(failure.code ?? '') + ':' + String(failure.message ?? '') },
  }
}

/**
 * 生成一个短标题(一次独立的模型调用;不经过任何 Agent / 会话轮次)。
 *
 * 失败一律返回 `{ok: false, reason}`,**不抛异常**给调用方:调用方(plugin.js)拿到 false
 * 就走本地截取兜底并记 titleError。这样"模型不可用"永远不会变成"串建不出来"。
 *
 * @param {object} deps 宿主依赖(由 index.js / plugin.js 懒加载注入)。
 * @param {object} deps.llm 宿主的 llm 服务(`ctx.llm`,只用到 prepareCall)。
 * @param {Function} deps.BlockAssembler 宿主 dsh-llm 的装配器构造器。
 * @param {Function} deps.createUserMessage 宿主 dsh-llm 造用户消息的函数。
 * @param {{detail: string, provider: string, model: string}} request 全文与路由。
 * @returns {Promise<{ok: boolean, title?: string, reason?: string}>} 结果。
 */
export async function generateTitle(deps, request) {
  const startedAt = Date.now()
  const detail = typeof request?.detail === 'string' ? request.detail.trim() : ''
  const provider = typeof request?.provider === 'string' ? request.provider : ''
  const model = typeof request?.model === 'string' ? request.model : ''
  /**
   * 收口:先把结果**落盘**再返回。五个判失败分支 + 成功分支都过这里,一处都不漏。
   * 绝不抛(logTitleEvent 自己吞错),所以它不会把"标题失败"变成"建串失败"。
   *
   * @param {{ok: boolean, reason?: string, title?: string}} result 结果。
   * @param {object} extra 证据字段(finish / usage / reasoningChars …)。
   * @returns {object} 原样返回 result(便于 `return finish(...)`)。
   */
  const finish = (result, extra) => {
    logTitleEvent(result.ok === true ? 'ok' : 'fail', { provider, model, ms: Date.now() - startedAt, ...extra, ...result })
    return result
  }
  if (detail.length === 0) return finish({ ok: false, reason: 'empty-detail' }, {})
  const llm = deps?.llm
  if (llm === undefined || llm === null || typeof llm.prepareCall !== 'function') {
    return finish({ ok: false, reason: 'no-llm' }, {})
  }
  if (provider.length === 0 || model.length === 0) return finish({ ok: false, reason: 'no-route' }, {})
  // 输入收敛:只送前 TITLE_INPUT_BYTES 字节(按字符切,不劈汉字);原文完整保存在 thread.messages。
  const input = clipCharsToBytes(detail, TITLE_INPUT_BYTES)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('title-timeout')), TITLE_TIMEOUT_MS)
  try {
    // 推理档位:**只在路由默认档会吃掉预算时才压到最低档**(照抄任务板 2026-11-30 的口径)。
    //   · 路由没声明推理能力              → 什么都不写;
    //   · 没给 defaultEffort              → 什么都不写(交给上游默认;auto 正是这条);
    //   · 给了 defaultEffort 且它就是最低档 → 什么都不写(本来就对);
    //   · 给了 defaultEffort 但不是最低档   → 压到 efforts[0]。
    // 必须把 controls 原样带上:configure 的返回值**整体替换**控制项,漏了 maxTokens 会退回路由默认。
    const configure = (controls, routeModel) => {
      const efforts = routeModel?.reasoning?.efforts
      const lowest = Array.isArray(efforts) && efforts.length > 0 ? efforts[0]?.id : undefined
      const configured = routeModel?.reasoning?.defaultEffort
      if (lowest === undefined || configured === undefined || configured === lowest) return controls
      return { ...controls, reasoningEffort: lowest }
    }
    const call = await llm.prepareCall({ provider, model, maxTokens: TITLE_MAX_OUTPUT_TOKENS }, controller.signal, configure)
    const messages = [deps.createUserMessage({
      content: [{ type: 'text', text: input }],
      // 与宿主 session-title 一样用独立 source:消息只进这次调用,不落进主会话的对话流
      source: { kind: 'dsh-mailbox-title' },
    })]
    const collected = await collectTitleText(
      call.stream({
        ...call.config,
        messages,
        system: titleSystemPrompt(),
        signal: controller.signal,
        purpose: 'session-title',
      }),
      deps,
      { signal: controller.signal },
    )
    // 每次判失败都带**证据**落盘:只有 finishKind 时排障等于盲猜(见 lib/title-log.js 顶部)
    const evidence = {
      maxTokens: TITLE_MAX_OUTPUT_TOKENS,
      finish: collected.finishKind,
      ...collected.usage === undefined ? {} : { usage: collected.usage },
      reasoningChars: collected.reasoningChars,
      blockTypes: collected.blockTypes,
      ...collected.finishFailure === undefined ? {} : { failure: collected.finishFailure },
      textSample: collected.text.slice(0, 120),
      detailBytes: byteLengthOf(detail),
      inputBytes: byteLengthOf(input),
    }
    if (collected.finishKind === 'max-tokens') return finish({ ok: false, reason: 'max-tokens' }, evidence)
    if (collected.finishKind === 'tool-calls') return finish({ ok: false, reason: 'tool-calls' }, evidence)
    if (collected.finishKind === 'error') return finish({ ok: false, reason: 'error:' + (collected.finishFailure ?? 'stream') }, evidence)
    if (collected.finishKind === 'aborted') return finish({ ok: false, reason: 'aborted' }, evidence)
    const title = pickTitleFromText(collected.text)
    // 空标题再分两种:模型一个字没吐(预算/上游问题)与"吐了但解析成空"(解析太死板)
    if (title.length === 0) {
      return finish({ ok: false, reason: collected.text.trim().length === 0 ? 'empty-output' : 'empty-title' }, evidence)
    }
    return finish({ ok: true, title }, evidence)
  } catch (error) {
    const aborted = controller.signal.aborted
    return finish(
      { ok: false, reason: aborted ? 'timeout' : 'error:' + String(error?.message ?? error) },
      { maxTokens: TITLE_MAX_OUTPUT_TOKENS, errorName: String(error?.name ?? ''), ...(aborted ? { abortedAt: Date.now() - startedAt } : {}) },
    )
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 一段文本的 UTF-8 字节数(证据字段用;拿不到就 0)。
 * @param {unknown} text 任意值。
 * @returns {number} 字节数。
 */
function byteLengthOf(text) {
  try {
    return new TextEncoder().encode(typeof text === 'string' ? text : '').length
  } catch {
    return 0
  }
}

/**
 * 按 UTF-8 字节上限截断字符串(逐字符累加,**不劈汉字**)。
 *
 * @param {string} text 原文。
 * @param {number} maxBytes 字节上限。
 * @returns {string} 截断后的文本(不补省略号:它要当模型输入,不是给人看的)。
 */
export function clipCharsToBytes(text, maxBytes) {
  const source = typeof text === 'string' ? text : ''
  const limit = Number.isSafeInteger(maxBytes) && maxBytes > 0 ? maxBytes : 0
  if (limit === 0) return ''
  const encoder = new TextEncoder()
  if (encoder.encode(source).length <= limit) return source
  let out = ''
  let used = 0
  for (const char of source) {
    const size = encoder.encode(char).length
    if (used + size > limit) break
    out += char
    used += size
  }
  return out
}
