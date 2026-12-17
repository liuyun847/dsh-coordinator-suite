/**
 * 短标题生成器(第十八轮):把用户输入**全文**交给一次**独立**的模型调用,拿回一句短标题。
 *
 * ## 为什么要单开一个文件
 * 这一块的职责与看板本身无关(看板是纯逻辑 + 会话记录),而它需要宿主依赖
 * (@deepseek-ai/dsh-llm 的类型/装配器)与网络,必须能整体降级:
 * 拿不到 ctx.llm、调用超时、模型回空 —— 任何一种都只让标题退回"本地截取",
 * **绝不**让新建任务失败,也**绝不**碰主会话的轮次。
 *
 * ## 为什么它不占主会话轮次(用户 2026-11-26 的关键约束)
 * 它不走 agent.followup / steer,也不同 agent 对话:直接 `ctx.llm.prepareCall()` 拿一次
 * 一次性调用句柄,自己消费流。宿主里的证据:
 *   · `LlmRuntime.prepareCall(config, signal, configure)`(dsh-llm/src/index.ts,类 LlmRuntime)
 *     返回 `PreparedLlmCall`,注释原文"Resolve one call under its current adapter registration.
 *     The returned one-shot handle keeps that registration across header logging and dispatch";
 *   · 那条路的取证里**没有** Agent / session 轮次参与,所以主会话在跑还是在等都不影响它 ——
 *     两个方向都不阻塞:主会话不会等标题,标题也不等主会话;
 *   · 每个任务的生成是**各自独立**的 Promise(在 plugin.js 的 titleJobs 里按任务 id 记账),
 *     多个任务同时建 = 多个独立的 llm 调用,互不排队、互不覆盖。
 *
 * ## 成本 / 延迟量级(给用户交代用)
 *   · 输入被**收敛**(见 TITLE_INPUT_BYTES,取前 6000 字节 ≈ 2000 汉字):标题只需要"看出来是件什么事",
 *     不必读完 20KB 正文;这一步同时把 token 成本钉死在一个小常数上;
 *   · 输出 maxTokens = 64(与宿主自带的会话标题插件同一档,见 dsh-experimental-session-titles-bundle
 *     的 cordepatch config:maxOutputTokens 64),实际产出通常只有 10~20 token;
 *   · 端到端延迟 = 一次普通模型首字延迟 + 生成几十个 token,本机 deepseek 通道通常在 1~3 秒;
 *   · 失败率 ≈ 该模型通道的正常失败率;这里再加 20 秒硬超时 + 空标题判定,兜底是本地截取。
 *
 * ## 与宿主自带 session-title 的区别(为什么不复用它)
 * 宿主的 `dsh-session-title-*` 是给**会话**起标题的:它绑定一次会话的 user/message 序列,
 * 产出写进会话标题投影,与"某一条看板任务的标题"不是同一个东西(一条会话里会建很多任务)。
 * 但它把"怎么问模型、怎么限长、怎么拒空"全都踩过一遍,所以这里的 prompt 与长度目标**照抄**它的口径:
 * system 要求"只回一行纯文本、不加引号/前缀/解释/Markdown",CJK 目标 10 字
 * (dsh-session-title-all-prompts-llm 的 targetCjkCharacters: 10)。
 */

import { logTitleEvent } from './title-log.js'

/** 送给标题模型的最大输入字节(≈2000 汉字;超出部分不参与生成,**原文仍完整存在 task.detail**)。 */
export const TITLE_INPUT_BYTES = 6000

/**
 * 标题调用的输出 token 上限。
 *
 * 取 512:部分推理模型在较低输出预算下会先把额度花在推理上,导致 finish=max-tokens、正文为空。
 * 把预算提到 128/256/512 后正文可以正常收尾,因此这里固定用 512。
 *
 * 为什么不是"压推理档":会话路由是 auto,而 dsh-llm-auto 只声明最高档;请求里带 provider
 * 未声明的档位可能被 resolveCallWithInfo 以 UNSUPPORTED_REASONING_EFFORT 直接拒绝。
 * 所以这里不写档位,把预算放大到够用。
 *
 * 代价:推理 token 也按输出计费,一次标题调用会比 64 预算多花少量 token,但能稳定出标题。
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
 * 逐条对应宿主 session-title 的既有口径(见 dsh-session-title-all-prompts-llm 的 systemPrompt),
 * 外加本场景特有的两条:输入是**用户写给任务看板的一句话/一段话**,不是对话历史;
 * 模型忽略指令回了一堆时,取第一行(见 pickTitleFromText)。
 *
 * @returns {string} system 提示词。
 */
export function titleSystemPrompt() {
  return [
    'You name task-board entries. The user wrote one task description; return a short title for it.',
    'Return only the title on one line, in plain text of natural language, with no quotes, prefix, explanation, Markdown, XML, or terminal control codes. No code is allowed.',
    'Use the language of the task description.',
    'Aim for about ' + TITLE_TARGET_WORDS + ' words in non-CJK languages or ' + TITLE_TARGET_CJK + ' CJK characters.',
    'Describe what the task is about, not the fact that it was requested. Drop greetings, filler, and meta words such as "please", "help me", or "I want to".',
    'If the description is too vague to name, still return a short best-effort title instead of explaining.',
  ].join('\n')
}

/**
 * 从模型输出里取标题:第一个非空行,去掉"整行包裹"的强调/引号/中文书名号与行首前缀。
 *
 * **2026-11-30 放宽**(原先只剥星号强调):模型很常见地无视"不要引号/不要 Markdown",
 * 回 `"任务板改造"`、`**标题:任务板改造**`、`1. 任务板改造`、`标题:任务板改造`。
 * 旧实现遇到这些会把整条**丢掉**判 empty-title —— 这是"格式问题被当成失败"的典型。
 * 现在的口径是:**尽量捞出来**,只在真的什么都没有时才返回空串。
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
 * 依赖注入的 assembler 由 plugin.js 从宿主 dsh-llm 懒加载后传进来:
 * 本文件保持"零宿主 import",纯 node 下可直接加载做单测。
 *
 * 同时把**可观测性字段**一起带出来(2026-11-30):只报 finishKind 时,失败原因只能是
 * "max-tokens"这四个字;带上 usage 的 outputTokens、推理块字数、块类型分布之后,才能一眼看出
 * "预算是被推理吃光的"还是"模型压根没吐正文"。
 *
 * @param {AsyncIterable<object>} stream 宿主的原始 chunk 流。
 * @param {object} deps 依赖:`BlockAssembler` 构造器,以及可选的超时/取消。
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
    // 推理块不进正文,但**长度**是关键证据:64 token 的预算常常正好被它吃光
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
 * 就走本地截取兜底。这样"模型不可用"永远不会变成"任务建不出来"。
 *
 * @param {object} deps 宿主依赖(由 plugin.js 懒加载注入)。
 * @param {object} deps.llm 宿主的 llm 服务(`ctx.llm`)。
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
   * 绝不抛(logTitleEvent 自己吞错),所以它不会把"标题失败"变成"建任务失败"。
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
  // 输入收敛:只送前 TITLE_INPUT_BYTES 字节(按字符切,不劈汉字);原文完整保存在 task.detail。
  const input = clipCharsToBytes(detail, TITLE_INPUT_BYTES)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('title-timeout')), TITLE_TIMEOUT_MS)
  try {
    // 推理档位(2026-11-30 修):**只在路由默认档会吃掉 64 token 预算时才压到最低档**。
    //
    // 风险:输出预算只有 64 token。若路由的默认档是"思考",推理 token 会先进这 64 的预算,
    // 正文一个 token 都轮不到 → finish=max-tokens → 判失败 → 退回自动截取(看着就像"又失败了")。
    //
    // 但不能无脑写 efforts[0]:本机会话路由是 auto,而 auto 适配器**只声明一个档位 max**
    // (dsh-llm-auto/lib/routes.js 的 AUTO_EFFORTS),且刻意不给 defaultEffort。对 auto 写
    // reasoningEffort:'max' 恰恰是"逐条路由取最高档"的最坏情况(见该包 #nestedOptions 的两档规则)。
    //
    // 所以口径是:
    //   · 路由没声明推理能力            → 什么都不写;
    //   · 没给 defaultEffort            → 什么都不写(交给上游默认;auto 正是这条,便宜且正确);
    //   · 给了 defaultEffort 且它就是最低档 → 什么都不写(本来就对);
    //   · 给了 defaultEffort 但不是最低档 → 压到 efforts[0](宿主 session-title 的同款口径)。
    // 必须把 controls 原样带上:configure 的返回值**整体替换**控制项,漏了 maxTokens 会退回路由默认。
    const configure = (controls, model) => {
      const efforts = model?.reasoning?.efforts
      const lowest = Array.isArray(efforts) && efforts.length > 0 ? efforts[0]?.id : undefined
      const configured = model?.reasoning?.defaultEffort
      if (lowest === undefined || configured === undefined || configured === lowest) return controls
      return { ...controls, reasoningEffort: lowest }
    }
    const call = await llm.prepareCall({ provider, model, maxTokens: TITLE_MAX_OUTPUT_TOKENS }, controller.signal, configure)
    const messages = [deps.createUserMessage({
      content: [{ type: 'text', text: input }],
      // 与宿主 session-title 一样用独立 source:消息只进这次调用,不落进主会话的对话流
      source: { kind: 'dsh-taskboard-title' },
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
      detailBytes: new TextEncoder().encode(detail).length,
      inputBytes: new TextEncoder().encode(input).length,
    }
    if (collected.finishKind === 'max-tokens') return finish({ ok: false, reason: 'max-tokens' }, evidence)
    if (collected.finishKind === 'tool-calls') return finish({ ok: false, reason: 'tool-calls' }, evidence)
    if (collected.finishKind === 'error') return finish({ ok: false, reason: 'error:' + (collected.finishFailure ?? 'stream') }, evidence)
    if (collected.finishKind === 'aborted') return finish({ ok: false, reason: 'aborted' }, evidence)
    const title = pickTitleFromText(collected.text)
    // 空标题再分两种:模型一个字没吐(=预算/上游问题)与"吐了但解析成空"(=解析太死板)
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
 * 按 UTF-8 字节上限截断字符串(逐字符累加,**不劈汉字**)。
 *
 * 与 board.js 的 clipBytes 同样的算法,但这里不复用:board.js 是本包的纯逻辑层,
 * 而 title.js 要被单测单独加载,少一条依赖就少一处能坏的地方。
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
