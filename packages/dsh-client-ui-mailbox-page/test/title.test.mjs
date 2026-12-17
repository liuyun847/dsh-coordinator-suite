/**
 * lib/title.js 的单测(2026-12-14):短标题生成的纯逻辑部分。
 *
 * 这些函数不碰宿主、不碰网络:
 *   · pickTitleFromText —— 从模型输出里取标题(第一个非空行 + 剥包裹的引号/星号/序号/标签);
 *   · clipCharsToBytes  —— 送模型的输入收敛(按字节截,不劈汉字);
 *   · collectTitleText  —— 把 chunk 流装配成纯文本 + 证据字段;
 *   · generateTitle     —— 用假的 llm 服务跑通 成功 / max-tokens / 空返回 / 抛错 / 超时 五条路。
 *
 * 参数是**照抄 dsh-host-taskboard 实测值**的(TITLE_MAX_OUTPUT_TOKENS=512 / TITLE_TIMEOUT_MS=20000),
 * 所以这里也把常量钉住:有人改回 64 会直接红(64 会被推理 token 吃光,正文为空 —— 真实网络实测过)。
 *
 * 端到端(HTTP 写通道 → 生成 → 回写 thread.title)见 plugin.test.mjs 的「短标题」那几条。
 *
 * 跑法:`node --test test/title.test.mjs`(Node 24 在 Windows 上要给文件路径)。
 */

import test from 'node:test'

// 单测把标题日志写到临时目录:**绝不**往生产日志 <profile>/logs/mailbox-title.log 灌测试噪音。
// 路径在第一次写日志时才读环境变量,所以这里在 import 之后设置也来得及(见 title-log.js 的 currentTitleLogPath)。
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join as joinPath } from 'node:path'

import assert from 'node:assert/strict'

const LOG_FILE = joinPath(mkdtempSync(joinPath(tmpdir(), 'mailbox-titlelog-suite-')), 'title.log')
process.env.DSH_MAILBOX_TITLE_LOG = LOG_FILE

const {
  TITLE_INPUT_BYTES,
  TITLE_MAX_OUTPUT_TOKENS,
  TITLE_TARGET_CJK,
  TITLE_TIMEOUT_MS,
  clipCharsToBytes,
  collectTitleText,
  generateTitle,
  pickTitleFromText,
  titleSystemPrompt,
} = await import('../lib/title.js')

/** 假的 BlockAssembler:按宿主同款接口从 chunk 里攒出 text 块与 finish。 */
function fakeAssembler() {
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
 * @param {{fail?: string, hang?: boolean, finish?: string, reasoning?: string}} [options] 失败/挂起/截断模拟。
 * @returns {object} 假 llm(带 calls 数组,记录每次 prepareCall 的参数)。
 */
function fakeLlm(chunks, options = {}) {
  const calls = []
  return {
    calls,
    async prepareCall(config, signal, configure) {
      // 真宿主也是"先给 configure 一个改控制项的机会",这里照做(测推理档位的口径)
      const patched = typeof configure === 'function' ? configure({ ...config }, undefined) : config
      calls.push({ config, patched })
      return {
        config: { ...patched },
        async *stream() {
          if (options.hang === true) {
            await new Promise((resolve, reject) => {
              // 已经中止过的 signal 不会再触发事件:先查一次,否则"先 abort 后起流"会永远卡住
              if (signal?.aborted === true) { reject(new Error('aborted')); return }
              signal?.addEventListener?.('abort', () => reject(new Error('aborted')))
            })
          }
          if (options.reasoning !== undefined) yield { type: 'reasoning-delta', text: options.reasoning }
          if (options.fail !== undefined) throw new Error(options.fail)
          for (const text of chunks) yield { type: 'text-delta', index: 0, text }
          yield { type: 'finish', reason: { kind: options.finish ?? 'stop' } }
        },
      }
    },
  }
}

/**
 * 组一份 generateTitle 的依赖。
 * @param {object} llm 假 llm 服务。
 * @returns {object} deps。
 */
function depsOf(llm) {
  return {
    llm,
    BlockAssembler: fakeAssembler(),
    createUserMessage: (input) => Object.freeze({ role: 'user', ...input }),
  }
}

/** 读回测试日志的最后一行(JSON)。 */
function lastLogLine() {
  const text = readFileSync(LOG_FILE, 'utf8').trim().split(/\r?\n/u).filter((line) => line.length > 0)
  return text.length === 0 ? undefined : JSON.parse(text[text.length - 1])
}

test('title①:实测参数与任务板逐项一致(512 输出预算 / 20 秒 / 6000 字节输入 / 10 个汉字)', () => {
  assert.equal(TITLE_MAX_OUTPUT_TOKENS, 512, '64 会被推理 token 吃光,正文为空 —— 别改回去')
  assert.equal(TITLE_TIMEOUT_MS, 20000)
  assert.equal(TITLE_INPUT_BYTES, 6000)
  assert.equal(TITLE_TARGET_CJK, 10)
})

test('title②:pickTitleFromText 取第一个非空行,剥掉整行包裹的引号/书名号/星号/序号/标签', () => {
  assert.equal(pickTitleFromText('部署脚本报 502'), '部署脚本报 502')
  assert.equal(pickTitleFromText('\n\n  部署脚本报 502  \n后面还有解释'), '部署脚本报 502', '取第一个非空行')
  assert.equal(pickTitleFromText('**部署脚本报 502**'), '部署脚本报 502', '剥 **')
  assert.equal(pickTitleFromText('*部署脚本报 502*'), '部署脚本报 502')
  assert.equal(pickTitleFromText('"部署脚本报 502"'), '部署脚本报 502', '剥英文引号')
  assert.equal(pickTitleFromText('“部署脚本报 502”'), '部署脚本报 502', '剥中文引号')
  assert.equal(pickTitleFromText('「部署脚本报 502」'), '部署脚本报 502', '剥中文直角引号')
  assert.equal(pickTitleFromText('《部署脚本报 502》'), '部署脚本报 502', '剥书名号')
  assert.equal(pickTitleFromText('`部署脚本报 502`'), '部署脚本报 502', '剥反引号')
  assert.equal(pickTitleFromText('1. 部署脚本报 502'), '部署脚本报 502', '剥序号')
  assert.equal(pickTitleFromText('- 部署脚本报 502'), '部署脚本报 502', '剥项目符号')
  assert.equal(pickTitleFromText('标题:部署脚本报 502'), '部署脚本报 502', '剥中文标签')
  assert.equal(pickTitleFromText('Title: deploy 502'), 'deploy 502', '剥英文标签')
  assert.equal(pickTitleFromText('**"标题: 部署脚本报 502"**'), '部署脚本报 502', '嵌套包裹也要剥干净')
  assert.equal(pickTitleFromText('用 **粗体** 标重点'), '用 **粗体** 标重点', '行中间的星号不动')
  assert.equal(pickTitleFromText(''), '')
  assert.equal(pickTitleFromText('   \n  '), '')
  assert.equal(pickTitleFromText(undefined), '')
  assert.equal(pickTitleFromText(123), '')
})

test('title③:clipCharsToBytes 按字节截但绝不劈汉字/emoji(输入收敛用)', () => {
  const text = '任务'.repeat(100) // 600 字节
  const clipped = clipCharsToBytes(text, 300)
  assert.equal(clipped, '任务'.repeat(50), '300 字节 = 100 个汉字的前 50 个"任务"')
  assert.equal(clipCharsToBytes('短', 300), '短', '没超限原样返回')
  assert.equal(clipCharsToBytes('abc', 0), '')
  assert.equal(clipCharsToBytes('abc', -1), '')
  assert.equal(clipCharsToBytes(undefined, 10), '')
  assert.equal(clipCharsToBytes('a😀b', 5), 'a😀', 'emoji(4 字节)不会被劈开')
})

test('title④:collectTitleText 只取 text 块,并把推理字数/用量/finish 一起带出来', async () => {
  async function* stream() {
    yield { type: 'reasoning-delta', text: '先想一想' }
    yield { type: 'text-delta', text: '部' }
    yield { type: 'text-delta', text: '署 502' }
    yield { type: 'usage', usage: { inputTokens: 12, outputTokens: 34 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const collected = await collectTitleText(stream(), { BlockAssembler: fakeAssembler() })
  assert.equal(collected.text, '部署 502', '推理块不进正文')
  assert.equal(collected.reasoningChars, 4)
  assert.equal(collected.finishKind, 'stop')
  assert.deepEqual(collected.usage, { in: 12, out: 34 })
  assert.deepEqual(collected.blockTypes, ['text'])
})

test('title⑤:generateTitle 成功 —— 只回一次独立调用、预算 512、输入被收敛、日志落 ok 行', async () => {
  const llm = fakeLlm(['**部署脚本报 502 排查**'])
  const result = await generateTitle(depsOf(llm), { detail: '部署脚本报了 502,\n日志里是网关超时', provider: 'p', model: 'm' })
  assert.equal(result.ok, true)
  assert.equal(result.title, '部署脚本报 502 排查', '剥掉星号')
  assert.equal(llm.calls.length, 1, '一个串只调一次')
  assert.equal(llm.calls[0].config.maxTokens, 512)
  assert.equal(llm.calls[0].config.provider, 'p')
  assert.equal(llm.calls[0].config.model, 'm')
  assert.equal(lastLogLine().event, 'ok')
})

test('title⑥:generateTitle 各条失败路径都返回 ok:false(不抛),并把**证据**写进日志', async () => {
  const cases = [
    { llm: fakeLlm(['被截断了'], { finish: 'max-tokens' }), reason: 'max-tokens' },
    { llm: fakeLlm([], {}), reason: 'empty-output' },
    { llm: fakeLlm(['   '], {}), reason: 'empty-output' },
    { llm: fakeLlm(['解释一下'], { fail: '网络断了' }), reason: 'error:网络断了' },
  ]
  for (const item of cases) {
    const result = await generateTitle(depsOf(item.llm), { detail: '正文', provider: 'p', model: 'm' })
    assert.equal(result.ok, false, JSON.stringify(result))
    assert.equal(result.reason, item.reason)
    const log = lastLogLine()
    assert.equal(log.event, 'fail')
    assert.equal(log.reason, item.reason)
    assert.equal(log.maxTokens, 512, '失败也要记下预算,否则排障只能盲猜')
  }
  // 输入为空 / 没有 llm / 没有路由:三条都不发网络请求
  assert.equal((await generateTitle(depsOf(fakeLlm(['x'])), { detail: '   ', provider: 'p', model: 'm' })).reason, 'empty-detail')
  assert.equal((await generateTitle({ BlockAssembler: fakeAssembler(), createUserMessage: () => ({}) }, { detail: 'x', provider: 'p', model: 'm' })).reason, 'no-llm')
  assert.equal((await generateTitle(depsOf(fakeLlm(['x'])), { detail: 'x', provider: '', model: '' })).reason, 'no-route')
})

test('title⑦:generateTitle 超时 —— 到 TITLE_TIMEOUT_MS 就 abort,判 timeout,不无限等', async (t) => {
  // 不真等 20 秒:用 node:test 的假定时器把钟拨过去,验证"到点 abort → 返回 timeout"这条逻辑。
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const llm = fakeLlm([], { hang: true })
  const pending = generateTitle(depsOf(llm), { detail: '正文', provider: 'p', model: 'm' })
  t.mock.timers.tick(TITLE_TIMEOUT_MS + 1)
  const result = await pending
  t.mock.timers.reset()
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'timeout')
})

test('title⑧:system 提示词要求只回一行纯文本、CJK 目标 10 字', () => {
  const prompt = titleSystemPrompt()
  assert.match(prompt, /one line/u)
  assert.match(prompt, /no quotes/u)
  assert.match(prompt, new RegExp(String(TITLE_TARGET_CJK) + ' CJK characters', 'u'))
})
