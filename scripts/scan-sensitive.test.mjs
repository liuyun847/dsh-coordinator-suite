import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { scanRepository, scanText } from './scan-sensitive.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// 旧敏感样例在运行时拼接，测试源码本身保持干净、可被同一扫描器放行。
const j = (...parts) => parts.join('')

const MUST_BLOCK = [
  ['个人项目与嵌套代理名', j('kle', 'ins/verify-2'), 'personal-name'],
  ['个人项目长名', j('kle', 'ins-resume-autopilot-1216'), 'personal-name'],
  ['旧内部代理名（小写）', j('fs', '4-flight'), 'fs-agent-name'],
  ['旧内部代理名（后缀）', j('fs', '4-flight-2'), 'fs-agent-name'],
  ['旧内部代理名（大写变体）', j('FS', '4-FLIGHT'), 'fs-agent-name'],
  ['旧内部代理名（下划线变体）', j('fs', '4_flight'), 'fs-agent-name'],
  ['同类其它 fs 代理名', j('fs', '3-telemetry'), 'fs-agent-name'],
  ['同类 fs 系 hud 名', j('fs', '4-hud'), 'fs-agent-name'],
  ['个人模型名 astra', j('gpt-', '6-astra'), 'personal-model-name'],
  ['个人模型名 sol', j('gpt-', '6.1-sol'), 'personal-model-name'],
  ['旧个人 provider 词边界', j("provider: '", 'w', 'w', "'"), 'legacy-provider-name'],
  ['真实活动会话 UUID', j('53f0', '41e5', '-e139-45f6-a4d0-a89855e75d60'), 'real-session-uuid'],
  ['真实活动会话 UUID 同时命中通用 UUID', j('session-53f0', '41e5', '-e139-45f6-a4d0-a89855e75d60'), 'uuid-literal'],
  ['旧内部自动备份名（中文）', j('auto-fast', '备份'), 'backup-name'],
  ['旧内部自动备份名（英文）', j('auto-fast', '-backup'), 'backup-name'],
  ['内部设计文档名', j('FIX-A-', 'DESIGN.md'), 'internal-name'],
  ['内部采集目录名', j('auto-route-', 'capture/FIX-A-', 'DESIGN.md'), 'internal-name'],
  ['旧内部诊断报告名', j('goal-command-', 'coordinator-20260929'), 'internal-name'],
  ['旧本地工具名', j('dsh', 'pm.mjs'), 'internal-name'],
  ['内部膨胀文档名', j('ANTI-', 'BLOAT'), 'internal-name'],
  ['本机用户名', j('ML', 'TZ'), 'local-username'],
]

for (const [label, sample, expectedRule] of MUST_BLOCK) {
  test('旧敏感样例被阻断：' + label, () => {
    const result = scanText(sample, { file: '<sample>' })
    assert.ok(result.findings.length > 0, '应当产生阻断项：' + label)
    assert.ok(result.findings.some((item) => item.rule === expectedRule), '缺少期望规则 ' + expectedRule + '；实际 ' + result.findings.map((item) => item.rule).join(','))
  })
}

test('明显合成 UUID 与显式测试占位被放行，不误报', () => {
  const safe = [
    j('const STUB = ', "'sk-", "TEST-ONLY-0123456789abcdef'"),
    j('authorization: ', "'Bearer ", "sk-TEST-ONLY-0123456789abcdef'"),
    j('00000000', '-0000-4000-8000-', '000000000001'),
    j('abcdef12', '-3456-7890-', 'abcd-ef1234567890'),
    j('3f2a9c1b', '-0000-4000-8000-', '123456789abc'),
    j('1e505766', '-4bbb-436d-', '8af1-9c6cef9b6491'),
  ].join('\n')
  const result = scanText(safe, { file: '<safe>' })
  assert.deepEqual(result.findings, [])
  assert.equal(result.allowed, 7, 'sk 常量 1 + Bearer 占位 2 + 合成/派生 UUID 4')
})

test('仓库文本中的普通技术词不误报（非删除断言）', () => {
  const clean = 'Update profile with Auto Fast model router; backup provider for fallback; taskboard/mailbox snapshot.'
  assert.deepEqual(scanText(clean, { file: '<clean>' }).findings, [])
})

test('仓库级扫描：当前工作树 0 阻断且允许项仅为声明占位', () => {
  const result = scanRepository(ROOT)
  assert.equal(result.findings.length, 0, JSON.stringify(result.findings.slice(0, 5)))
  assert.ok(result.scannedText >= 120)
  assert.ok(result.allowed >= 3)
})

test('仓库级扫描 canary：临时目录里放入旧词与日志文件名会被发现', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-scan-canary-'))
  try {
    fs.writeFileSync(path.join(dir, 'note.md'), j('see ', 'fs', '4-flight', ' and ', 'kle', 'ins', '\n'), 'utf8')
    fs.writeFileSync(path.join(dir, 'run.log'), 'plain', 'utf8')
    const result = scanRepository(dir)
    const rules = new Set(result.findings.map((item) => item.rule))
    assert.ok(rules.has('fs-agent-name'))
    assert.ok(rules.has('personal-name'))
    assert.ok(rules.has('log-file'))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
