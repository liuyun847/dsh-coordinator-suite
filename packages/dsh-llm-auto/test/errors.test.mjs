/**
 * 失败分类判据:窗口额度耗尽(0.9.1 起)。
 *
 * 这个判据是**两个调用方共用的唯一入口** —— 宿主拿它决定"要不要补查额度、要不要冷却"
 * (lib/index.js 的 `onRouteFailure`),适配器拿它决定"要不要原地重试"(lib/adapter.js 的
 * `canRetry`)。所以两侧都要钉住:0.8.0 漏掉的那条真实报文必须命中,而瞬时限流必须别误伤
 * (误伤 = 白白跳过 5 次重试)。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { isQuotaExhaustedFailure, isQuotaWindowMessage } from '../lib/errors.js'

/** Command Code 周窗口耗尽的**真实报文**(2026-10-09 10:02 现场,取自 `/routes` 的 `reason` 原文)。 */
const CC_WEEKLY = 'RATE_LIMIT: 429: {"message":"You\'ve reached your weekly usage limit for your plan. Your limit resets at 2026-10-11T14:03:03.630Z. Please wait for the window to reset or upgrade your plan to continue.","type":"rate_limit_error","code":"RATE_LIMITED"}'

/** 合成的余额不足 HTTP 402 报文（结构仿 new-api；金额为占位，不含真实账号与请求标识）。 */
const PAYG_402_BODY = '{"error":{"message":"预扣金额不足，当前可用余额：¥0.00，本次需预扣：¥1.00。请充值后重试，或减少请求用量。","type":"new_api_error","param":"","code":"insufficient_user_quota"}}'

describe('isQuotaWindowMessage:窗口额度耗尽判据(0.9.1)', () => {
  it('Command Code 的周窗口文案(动词在最前、窗口名与 limit 拆开)⇒ 命中 —— 0.8.0 漏掉的正是它', () => {
    assert.equal(isQuotaWindowMessage(CC_WEEKLY), true)
  })

  it('0.8.0 的两条原文案照旧命中(逐字保留,不许回归)', () => {
    const messages = [
      'insufficient credits',
      'Insufficient quota',
      'insufficient balance',
      'usage limit reached',
      'quota exceeded',
      'quota exhausted',
      'Usage-Limit Exceeded',
    ]
    for (const message of messages) assert.equal(isQuotaWindowMessage(message), true, message)
  })

  it('更多窗口写法:窗口词 + 额度词 + 耗尽/重置词任一成立即可(词序不限)', () => {
    const messages = [
      'You have reached your monthly limit',
      'daily quota exhausted',
      'your 5-hour usage limit has been reached',
      'rolling window limit exceeded',
      'Weekly credit limit reached',
      'monthly quota used up',
      'Weekly limit: no remaining requests',
      'You hit your daily limit',
      'weekly usage limit reached, resets in 3 days',
      'monthly quota is gone, resets at 2026-11-01T00:00:00Z',
    ]
    for (const message of messages) assert.equal(isQuotaWindowMessage(message), true, message)
  })

  it('**瞬时**速率限制不命中(没有窗口语义)—— 误判会让它白丢 5 次重试', () => {
    const messages = [
      '429 too many requests',
      'Rate limit exceeded, retry after 5s',
      'slow down',
      'calm down',
      'please retry later',
      'upstream overloaded',
      'request timed out',
      '',
    ]
    for (const message of messages) assert.equal(isQuotaWindowMessage(message), false, message)
  })

  it('只有窗口词、没有额度或耗尽语义 ⇒ 不命中(防"出现 weekly 就算"这种过宽判据)', () => {
    const messages = ['weekly report is ready', 'the daily job failed', 'weekly maintenance window', 'monthly invoice attached']
    for (const message of messages) assert.equal(isQuotaWindowMessage(message), false, message)
  })

  it('坏形状一律 false,绝不抛', () => {
    for (const value of [undefined, null, 42, {}, [], true, () => {}]) assert.equal(isQuotaWindowMessage(value), false, String(value))
  })
})

describe('isQuotaExhaustedFailure:错误码与报文的合取(0.9.1)', () => {
  it('码是 QUOTA ⇒ 无条件成立(报文可以缺席)', () => {
    assert.equal(isQuotaExhaustedFailure({ code: 'QUOTA' }), true)
    assert.equal(isQuotaExhaustedFailure({ code: 'QUOTA', message: 'whatever' }), true)
    assert.equal(isQuotaExhaustedFailure({ code: 'QUOTA', message: '' }), true)
  })

  it('码不是 QUOTA,但报文是窗口额度耗尽 ⇒ 也成立(CC 走的就是这一条)', () => {
    assert.equal(isQuotaExhaustedFailure({ code: 'RATE_LIMIT', message: CC_WEEKLY }), true)
    assert.equal(isQuotaExhaustedFailure({ code: 'SERVER', status: 429, message: 'weekly usage limit reached' }), true)
  })

  it('码不是 QUOTA、报文只是瞬时限流 ⇒ 不成立(照旧原地重试)', () => {
    assert.equal(isQuotaExhaustedFailure({ code: 'RATE_LIMIT', message: '429 too many requests' }), false)
    assert.equal(isQuotaExhaustedFailure({ code: 'SERVER', message: 'boom' }), false)
  })

  it('坏形状(undefined / 标量 / 无 message)一律 false', () => {
    for (const value of [null, undefined, 'nope', 42, {}, { code: 'RATE_LIMIT' }, { code: 'RATE_LIMIT', message: 42 }]) {
      assert.equal(isQuotaExhaustedFailure(value), false, String(value))
    }
  })
})

describe('isQuotaWindowMessage:余额不足错误码的常见变体(2026-12-14)', () => {
  it('下划线/空格/连字符的错误码变体都判额度（含 user 限定词、大小写、单复数）', () => {
    const messages = [
      'insufficient_user_quota',
      'insufficient_quota',
      'insufficient_balance',
      'insufficient_credits',
      'insufficient_user_credit',
      'INSUFFICIENT_USER_QUOTA',
      'insufficient-user-quota',
      'insufficient user quota',
      '{"error":{"code":"insufficient_user_quota","message":"预扣金额不足"}}',
      PAYG_402_BODY,
      '预扣金额不足，当前可用余额：¥0.00',
    ]
    for (const message of messages) assert.equal(isQuotaWindowMessage(message), true, message)
  })

  it('不把 insufficient_permissions / insufficient_funds_for_refund 等语义不同的报错误判成额度', () => {
    const messages = [
      'insufficient_permissions',
      'insufficient_funds_for_refund',
      'insufficient permissions',
      'insufficient funds',
      'insufficient_user_permissions',
      'insufficient_credit_score',
      'insufficient_scope',
      'insufficient_storage_capacity',
      'insufficient',
    ]
    for (const message of messages) assert.equal(isQuotaWindowMessage(message), false, message)
  })

  it('HTTP 402 的码仍是 PI_AI_ERROR：报文命中 ⇒ isQuotaExhaustedFailure 为 true（宿主据此冷却）', () => {
    assert.equal(isQuotaExhaustedFailure({ code: 'PI_AI_ERROR', status: 402, message: PAYG_402_BODY }), true)
    assert.equal(isQuotaExhaustedFailure({ code: 'PI_AI_ERROR', status: 402, message: 'insufficient_permissions' }), false)
  })
})
