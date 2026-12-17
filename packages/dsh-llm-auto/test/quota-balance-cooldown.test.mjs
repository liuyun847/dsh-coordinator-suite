/**
 * 余额不足 HTTP 402 的冷却链路回归（2026-12-14）。
 *
 * 宿主的 `isQuotaExceededError` 在 app.asar 里，不能为这次修复改动；这里验证 llm-auto
 * 自己那层 `isQuotaExhaustedFailure` 已经认得上游报文：第一次 402 后把该 provider 记入
 * 冷却（gate），第二次请求由 buildOrder 过滤掉同一家、不再撞它。
 * 全程用假报文 + 假 llm/fetch，零真实网络、零真实付费请求。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { apply, ROUTES_PATH } from '../lib/index.js'
import { chunk, drain, makeFakeCtx, successScript } from './helpers.mjs'

/** 合成的余额不足 HTTP 402 报文（结构仿 new-api；金额为占位，不含真实账号与请求标识）。 */
const RAW_402_BODY = '{"error":{"message":"预扣金额不足，当前可用余额：¥0.00，本次需预扣：¥1.00。请充值后重试，或减少请求用量。","type":"new_api_error","param":"","code":"insufficient_user_quota"}}'

/** 按路径取端点处理器。 */
function findRoute(routes, path) {
  const route = routes.find((item) => item.path === path)
  assert.ok(route !== undefined, `端点 ${path} 没登记`)
  return route
}

/** 造一个最小 req/res，把 /routes handler 的响应收下来。 */
function invoke(handler, url) {
  const captured = { status: undefined, headers: undefined, body: '' }
  const res = {
    writeHead(status, headers) {
      captured.status = status
      captured.headers = headers
    },
    end(text) {
      captured.body = text ?? ''
    },
  }
  handler({ url }, res)
  return { ...captured, json: captured.body.length > 0 ? JSON.parse(captured.body) : undefined }
}

describe('余额不足 HTTP 402 的冷却链路：第二次请求不再撞同一家(2026-12-14)', () => {
  it('第一次 PI_AI_ERROR 402 报文命中额度判据 ⇒ 记 gate；第二次只走 backup，不再调用 payg', async () => {
    const originalFetch = globalThis.fetch
    let fetchCalls = 0
    globalThis.fetch = async () => {
      fetchCalls += 1
      throw new Error('测试禁止真实网络')
    }
    try {
      const calls = []
      const llmStream = async function* stream(options) {
        calls.push(options.provider)
        if (options.provider === 'payg') {
          yield chunk.finishError('PI_AI_ERROR', RAW_402_BODY, 402)
          return
        }
        yield* successScript('from backup')
      }
      const { ctx, registered, routes, logs } = makeFakeCtx({ llmStream })
      apply(ctx, {
        routes: [
          { provider: 'payg', model: 'DeepSeek-V4.1-flash' },
          { provider: 'backup', model: 'backup-model' },
        ],
      })
      const adapter = registered[0].adapter
      const endpoint = findRoute(routes, ROUTES_PATH).handler

      assert.deepEqual(invoke(endpoint, ROUTES_PATH).json.ordering.cooldown, [], '失败前没有冷却')

      // 第一次请求：payg 402 → 不原地重试 → 切到 backup 成功；同时宿主同步记 gate。
      const first = await drain(adapter.stream({ provider: 'auto', model: 'auto', messages: [] }))
      assert.equal(first.thrown, undefined)
      assert.deepEqual(first.chunks, successScript('from backup'))
      assert.deepEqual(calls, ['payg', 'backup'], '402 不原地重试，切到 backup 成功')

      await new Promise((resolve) => setTimeout(resolve, 5))
      const cooling = invoke(endpoint, ROUTES_PATH).json.ordering.cooldown
      assert.equal(cooling.length, 1, '命中额度判据 ⇒ 写入冷却表')
      assert.equal(cooling[0].provider, 'payg')
      assert.equal(cooling[0].source, 'gate', '无额度查询接口的 provider 先记短闸门，不伪造确认结论')
      const remaining = cooling[0].until - Date.now()
      assert.ok(remaining > 290000 && remaining <= 300000, `gate 应是约 5 分钟(实际剩余 ${remaining} ms)`)
      assert.ok(logs.warn.some((line) => /短闸门/u.test(line)), '日志应说明写了短闸门')

      // 第二次请求：同一错误本会再次由 payg 产生，但冷却过滤让它一次都不被调用。
      const second = await drain(adapter.stream({ provider: 'auto', model: 'auto', messages: [] }))
      assert.equal(second.thrown, undefined)
      assert.deepEqual(second.chunks, successScript('from backup'))
      assert.deepEqual(calls, ['payg', 'backup', 'backup'], '第二次已在冷却期 ⇒ 只调 backup，不再撞 payg')
      assert.equal(fetchCalls, 0, '全程没有真实网络请求')
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
