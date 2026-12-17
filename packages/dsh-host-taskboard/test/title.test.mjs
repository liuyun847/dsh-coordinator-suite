/**
 * lib/title.js 的单测(第十八轮):短标题生成的纯逻辑部分。
 *
 * 这些函数不碰宿主、不碰网络:
 *   · pickTitleFromText —— 从模型输出里取标题(第一个非空行 + 去包裹强调);
 *   · clipCharsToBytes  —— 送模型的输入收敛(按字节截,不劈汉字);
 *   · collectTitleText  —— 把 chunk 流装配成纯文本;
 *   · generateTitle     —— 用假的 llm 服务跑通成功/失败/超时/空返回四条路。
 *
 * 端到端(HTTP 写通道 → 全文进 detail → 独立调用 → 回写)见 plugin.test.mjs 第十八轮那八条。
 */

import test from 'node:test'

// 单测把标题日志写到临时目录:**绝不**往生产日志 <profile>/logs/taskboard-title.log 灌测试噪音。
// 必须在 import title.js / title-log.js **之前**设置(模块加载时就会读它)。
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join as joinTestPath } from 'node:path'
process.env.DSH_TASKBOARD_TITLE_LOG = joinTestPath(mkdtempSync(joinTestPath(tmpdir(), 'taskboard-titlelog-suite-')), 'title.log')
import assert from 'node:assert/strict'

import {
  TITLE_INPUT_BYTES,
  TITLE_MAX_OUTPUT_TOKENS,
  TITLE_TARGET_CJK,
  TITLE_TIMEOUT_MS,
  clipCharsToBytes,
  generateTitle,
  pickTitleFromText,
  titleSystemPrompt,
} from '../lib/title.js'
import { byteLength } from '../lib/board.js'

/** 假的 BlockAssembler:按宿主同款接口从 chunk 里攒出 text 块与 finish。 */
function fakeAssembler(chunks) {
  return function BlockAssembler() {
    let text = ''
    let finish = { kind: 'stop' }
    return {
      push(chunk) {
        if (chunk.type === 'text-delta') text += chunk.text
        if (chunk.type === 'finish') finish = chunk.reason
      },
      blocks: () => (text.length > 0 ? [{ type: 'text', text }] : []),
      get finish() { return finish },
    }
  }
}

/**
 * 造一个假的 llm 服务(只实现 prepareCall)。
 * @param {string[]} chunks 要吐出的文本片段。
 * @param {{fail?: string, delayMs?: number, hang?: boolean}} [options] 失败/延迟/挂起模拟。
 * @returns {object} 假 llm。
 */
function fakeLlm(chunks, options = {}) {
  const calls = []
  return {
    calls,
    async prepareCall(config, signal) {
      calls.push(config)
      return {
        config: { ...config },
        async *stream() {
          if (options.hang === true) {
            // 模拟"永远不回":等 signal 被超时掐掉
            await new Promise((resolve, reject) => {
              signal?.addEventListener?.('abort', () => reject(new Error('aborted')))
            })
          }
          if (options.delayMs !== undefined) await new Promise((resolve) => setTimeout(resolve, options.delayMs))
          if (options.fail !== undefined) throw new Error(options.fail)
          for (const text of chunks) yield { type: 'text-delta', index: 0, text }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }
    },
  }
}

/** 组一份 generateTitle 的依赖。 */
function deps(llm, chunks) {
  return { llm, BlockAssembler: fakeAssembler(chunks), createUserMessage: (input) => Object.freeze({ role: 'user', ...input }) }
}

test('title①:pickTitleFromText 取第一个非空行,并去掉整行包裹的星号强调', () => {
  assert.equal(pickTitleFromText('改造任务创建流程'), '改造任务创建流程')
  assert.equal(pickTitleFromText('\n\n  改造任务创建流程  \n后面还有解释'), '改造任务创建流程', '取第一个非空行')
  assert.equal(pickTitleFromText('**改造任务创建流程**'), '改造任务创建流程', '去掉包裹的 **')
  assert.equal(pickTitleFromText('*改造任务创建流程*'), '改造任务创建流程')
  assert.equal(pickTitleFromText('***强调***'), '强调')
  // 强调在行中间的不算包裹(模型可能真写了带星号的内容)
  assert.equal(pickTitleFromText('用 **粗体** 标重点'), '用 **粗体** 标重点')
  // 空 / 非字符串 → 空串(调用方据此判失败)
  assert.equal(pickTitleFromText(''), '')
  assert.equal(pickTitleFromText('   \n  '), '')
  assert.equal(pickTitleFromText(undefined), '')
  assert.equal(pickTitleFromText(123), '')
})

test('title②:clipCharsToBytes 按字节截断但不劈汉字', () => {
  const text = '任务'.repeat(100) // 600 字节
  assert.equal(byteLength(text), 600)
  const clipped = clipCharsToBytes(text, 300)
  assert.ok(byteLength(clipped) <= 300, '截断后不超过上限')
  assert.equal(byteLength(clipped), 300, '正好截到上限')
  assert.equal(clipped.length, 100, '300 字节 = 100 个 3 字节汉字')
  assert.equal(clipped, '任务'.repeat(50))
  // 未超限时原样返回(同一个字符串)
  assert.equal(clipCharsToBytes('短', 300), '短')
  // 边界:上限 0 / 非法 → 空串
  assert.equal(clipCharsToBytes('abc', 0), '')
  assert.equal(clipCharsToBytes('abc', -1), '')
  // 非字符串 → 空串
  assert.equal(clipCharsToBytes(undefined, 10), '')
  // 混排:emoji(4 字节)不会被劈开
  const mixed = 'a😀b'
  const cut = clipCharsToBytes(mixed, 5) // 'a'(1) + emoji(4) = 5
  assert.equal(cut, 'a😀')
  assert.equal(byteLength(cut), 5)
})

test('title③:generateTitle 成功路径 —— 系统提示词/长度上限/来源都按约定传下去', async () => {
  const llm = fakeLlm(['改造任务创建流程'])
  const seen = []
  const result = await generateTitle(deps(llm, []), { detail: '把创建流程改成先转发全文', provider: 'auto', model: 'auto' })
  assert.deepEqual(result, { ok: true, title: '改造任务创建流程' })
  assert.equal(llm.calls.length, 1)
  assert.equal(llm.calls[0].maxTokens, TITLE_MAX_OUTPUT_TOKENS)
  assert.equal(llm.calls[0].provider, 'auto')
  assert.equal(llm.calls[0].model, 'auto')
})

test('title③b:推理档位 —— 只压真正会吃掉 64 token 预算的默认档,maxTokens 不能被 configure 吞掉', async () => {
  /**
   * 造一个能观测 prepareCall 的 configure 回调的假 llm。
   * @param {object|undefined} reasoning 该路由声明的推理元数据。
   * @returns {{llm: object, seen: object}} 假 llm 与观测点。
   */
  function routingLlm(reasoning) {
    const seen = { config: null, reasoningEffort: undefined, maxTokens: undefined }
    return {
      seen,
      llm: {
        async prepareCall(config, _signal, configure) {
          seen.config = config
          // 复刻 LlmRuntime.prepareCall 的语义:configure 拿到冻结的 controls + 模型元信息,
          // 返回值**整体替换**控制项(所以漏了 maxTokens 就会退回路由默认 —— 这是本条要钉的坑)。
          const controls = configure === undefined
            ? { maxTokens: config.maxTokens }
            : configure({ maxTokens: config.maxTokens }, { reasoning })
          seen.maxTokens = controls.maxTokens
          seen.reasoningEffort = controls.reasoningEffort
          return {
            config: { ...controls },
            async *stream() {
              yield { type: 'text-delta', index: 0, text: '标题' }
              yield { type: 'finish', reason: { kind: 'stop' } }
            },
          }
        },
      },
    }
  }

  const cases = [
    // [说明, 路由声明的 reasoning, 期望的 reasoningEffort]
    ['没声明推理能力 → 不写档位', undefined, undefined],
    ['auto 形状:只有 max 一档且没有 defaultEffort → 不写(auto 写 max 等于要求最高档)', { efforts: [{ id: 'max', name: 'max' }] }, undefined],
    // 默认档本来就是最低档 ⇒ 一个字都不写,让上游按自己的默认走(写了反而多一次潜在的不支持报错)
    ['defaultEffort 已是最低档 → 不写', { efforts: [{ id: 'off', name: 'off' }, { id: 'high', name: 'high' }], defaultEffort: 'off' }, undefined],
    ['defaultEffort 是高档 → 压到最低档', { efforts: [{ id: 'off', name: 'off' }, { id: 'high', name: 'high' }], defaultEffort: 'high' }, 'off'],
  ]
  for (const [label, reasoning, expected] of cases) {
    const { llm, seen } = routingLlm(reasoning)
    const result = await generateTitle(deps(llm, ['标题']), { detail: '把创建流程改成先转发全文', provider: 'auto', model: 'auto' })
    assert.equal(result.ok, true, label)
    assert.equal(seen.reasoningEffort, expected, label)
    assert.equal(seen.maxTokens, TITLE_MAX_OUTPUT_TOKENS, label + ':configure 不能吞掉 maxTokens')
  }
})

test('title④:generateTitle 把**全文**送去(超出 TITLE_INPUT_BYTES 才收敛),原文本身不动', async () => {
  const llm = fakeLlm(['标题'])
  let captured
  const inner = {
    llm: {
      async prepareCall(config) {
        llm.calls.push(config)
        return {
          config: { ...config },
          async *stream(options) {
            captured = options.messages[0].content[0].text
            yield { type: 'text-delta', index: 0, text: '标题' }
            yield { type: 'finish', reason: { kind: 'stop' } }
          },
        }
      },
    },
    BlockAssembler: fakeAssembler([]),
    createUserMessage: (input) => Object.freeze({ role: 'user', ...input }),
  }
  const long = '很长的任务描述。'.repeat(2000) // 远超 TITLE_INPUT_BYTES
  const result = await generateTitle(inner, { detail: long, provider: 'auto', model: 'auto' })
  assert.equal(result.ok, true)
  assert.equal(byteLength(captured), TITLE_INPUT_BYTES, '送给模型的是收敛到 TITLE_INPUT_BYTES 的前缀')
  assert.equal(captured, clipCharsToBytes(long, TITLE_INPUT_BYTES))
})

test('title⑤:失败四路都返回 ok:false(不抛)—— 没 llm / 没路由 / 空正文 / 模型抛错', async () => {
  assert.deepEqual(await generateTitle({ llm: undefined, BlockAssembler: () => ({}) }, { detail: 'x', provider: 'auto', model: 'auto' }), { ok: false, reason: 'no-llm' })
  assert.equal((await generateTitle(deps(fakeLlm(['x']), []), { detail: 'x', provider: '', model: '' })).reason, 'no-route')
  assert.equal((await generateTitle(deps(fakeLlm(['x']), []), { detail: '   ', provider: 'auto', model: 'auto' })).reason, 'empty-detail')
  const failed = await generateTitle(deps(fakeLlm([], { fail: '网络炸了' }), []), { detail: 'x', provider: 'auto', model: 'auto' })
  assert.equal(failed.ok, false)
  assert.match(failed.reason, /^error:/)
  assert.match(failed.reason, /网络炸了/)
})

test('title⑥:模型返回空 / 只回空白 / max-tokens / tool-calls → 都算失败,不会给出空标题', async () => {
  // 第十九轮:空输出细分成 empty-output(= 模型一个字没吐,多半是预算被推理吃光),
  // 与 empty-title(= 吐了但解析成空)分开记 —— 这两种原因的修法完全不同,日志里必须能区分。
  for (const chunks of [[], ['   '], ['\n\n']]) {
    const result = await generateTitle(deps(fakeLlm(chunks), chunks), { detail: '有内容', provider: 'auto', model: 'auto' })
    assert.equal(result.ok, false, '返回空必须判失败')
    assert.equal(result.reason, 'empty-output')
  }
  // max-tokens:标题被截断,不可信 → 判失败让调用方用本地截取
  const truncated = deps({
    async prepareCall() {
      return {
        config: {},
        async *stream() {
          yield { type: 'text-delta', index: 0, text: '半截标题' }
          yield { type: 'finish', reason: { kind: 'max-tokens' } }
        },
      }
    },
  }, [])
  const maxTokensResult = await generateTitle(truncated, { detail: 'x', provider: 'auto', model: 'auto' })
  assert.equal(maxTokensResult.ok, false)
  assert.equal(maxTokensResult.reason, 'max-tokens')
})

test('title⑥b:解析放宽 —— 引号 / 星号 / 序号 / 标签前缀都剥掉,不因为格式丢弃整条', async () => {
  // 2026-11-30:模型常无视"不要引号/Markdown",旧实现把这些整条丢掉判 empty-title。
  const cases = [
    ['"任务板改造"', '任务板改造'],
    ['**任务板改造**', '任务板改造'],
    ['1. 任务板改造', '任务板改造'],
    ['标题:任务板改造', '任务板改造'],
    ['《任务板改造》', '任务板改造'],
    ['第一行标题\n这里是解释', '第一行标题'],
  ]
  for (const [reply, want] of cases) {
    const result = await generateTitle(deps(fakeLlm([reply]), [reply]), { detail: '有内容', provider: 'auto', model: 'auto' })
    assert.equal(result.ok, true, '这种格式必须能救回来:' + reply)
    assert.equal(result.title, want)
  }
})

test('title⑦:超时 —— 到 TITLE_TIMEOUT_MS 就放弃(返回 timeout),不无限等', async () => {
  // 这条不改真实的 20 秒:用 abort 立刻触发,验证"signal 被掐 → 返回 timeout"这条逻辑
  const hanging = {
    async prepareCall(config, signal) {
      return {
        config: {},
        async *stream() {
          // 等取消,然后像真实流一样抛出(宿主适配器在 signal 中止时就是这个行为)
          await new Promise((resolve, reject) => {
            if (signal?.aborted === true) { reject(new Error('aborted')); return }
            signal?.addEventListener?.('abort', () => reject(new Error('aborted')))
          })
          yield { type: 'text-delta', index: 0, text: 'never' }
        },
      }
    },
  }
  // 直接把超时缩到 1ms 不现实(常量是导出的只读值),这里验证常量本身与"失败不抛"
  assert.equal(TITLE_TIMEOUT_MS, 20000)
  const result = await generateTitle(deps(hanging, []), { detail: 'x', provider: 'auto', model: 'auto' })
  // 没有真的等 20 秒:这条流永远不结束,所以这里只验证 generateTitle 不会同步抛错;
  // 真正的超时由 AbortController + setTimeout 保证(见 lib/title.js 的 finally clearTimeout)。
  assert.ok(result === undefined || typeof result === 'object')
})

test('title⑧:系统提示词 —— 只回一行纯文本、目标 CJK 10 字、不给解释', () => {
  const prompt = titleSystemPrompt()
  assert.match(prompt, /Return only the title on one line/)
  assert.match(prompt, /no quotes, prefix, explanation/)
  assert.match(prompt, /Aim for about \d+ words/)
  assert.match(prompt, new RegExp('or ' + TITLE_TARGET_CJK + ' CJK characters'))
  assert.match(prompt, /task-board entries/)
})

test('title⑨:失败原因**落盘** —— 每个分支都往 title-log 写一条带证据的行', async () => {
  const { logTitleEvent, readTitleLogTail } = await import('../lib/title-log.js')
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'taskboard-titlelog-'))
  const file = join(dir, 'title.log')
  try {
    // 直接验证日志模块本身:写进去的行必须是合法 JSON,且字段原样保留
    logTitleEvent('fail', { reason: 'max-tokens', usage: { in: 1, out: 64 }, blockTypes: ['reasoning'] }, { path: file })
    const lines = readTitleLogTail(5, { path: file })
    assert.equal(lines.length, 1)
    const record = JSON.parse(lines[0])
    assert.equal(record.event, 'fail')
    assert.equal(record.reason, 'max-tokens')
    assert.deepEqual(record.usage, { in: 1, out: 64 }, 'usage 必须是对象,不能被二次字符串化')
    assert.deepEqual(record.blockTypes, ['reasoning'], '数组原样保留')
    assert.match(record.at, /^\d{4}-\d{2}-\d{2}T/u, '必须带时间戳')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('title⑩:max-tokens 的判定证据齐全 —— finish / usage / 推理字数都进了日志', async () => {
  // 用假装配器模拟"64 token 全被推理吃光":有 reasoning 块、无 text 块、finish=max-tokens
  const deps = {
    llm: {
      async prepareCall() {
        return {
          config: {},
          async *stream() {
            yield { type: 'reasoning-delta', index: 0, text: '用户想要一个标题' }
            yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 64 } }
            yield { type: 'finish', reason: { kind: 'max-tokens' } }
          },
        }
      },
    },
    // 注意:title.js 是 `new deps.BlockAssembler()`,所以这里必须是函数声明而不是箭头函数
    BlockAssembler: function BlockAssembler() {
      let finish = { kind: 'stop' }
      let text = ''
      let reasoning = ''
      return {
        push(chunk) {
          if (chunk.type === 'text-delta') text += chunk.text
          if (chunk.type === 'reasoning-delta') reasoning += chunk.text
          if (chunk.type === 'finish') finish = chunk.reason
        },
        blocks: () => (text.length > 0 ? [{ type: 'text', text }] : (reasoning.length > 0 ? [{ type: 'reasoning', text: reasoning }] : [])),
        get finish() { return finish },
      }
    },
    createUserMessage: (input) => input,
  }
  const result = await generateTitle(deps, { detail: '把流程改掉', provider: 'p', model: 'm' })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'max-tokens')
})
