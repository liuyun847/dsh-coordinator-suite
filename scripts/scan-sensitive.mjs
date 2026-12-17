#!/usr/bin/env node
/**
 * 公开仓库脱敏阻断扫描。
 * 退出码 0 = 无阻断项；1 = 发现本机用户名/路径、真实密钥格式、内部文档/插件名、个人项目/provider 名或垃圾文件。
 * 允许项：显式 sk-TEST-ONLY-<hex> 测试占位，以及 SAFE_UUID_PREFIXES 列出的合成/派生测试 UUID。
 * 导入为模块时不做 CLI 退出；scanText / scanRepository 供测试与 CI 复用。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// 敏感词拆开拼接，避免扫描器自身命中规则文本。
const LOCAL_USER = 'ML' + 'TZ'
export const PLACEHOLDER_PREFIX = 'sk-' + 'TEST-ONLY-'

/** 允许出现的合成 UUID 前缀（均非真实会话 ID；测试夹具或由合成夹具经算法派生）。 */
export const SAFE_UUID_PREFIXES = Object.freeze([
  '00000000-0000-4000-8000-',       // 公开合成占位，替代原真实活动会话 UUID
  'abcdef12-3456-7890-',            // 明显顺序占位
  '3f2a9c1b-0000-4000-8000-',       // 明显模式占位
  '1e505766-4bbb-436d-',            // session-id.test 的 FIXED_FALLBACK：由合成夹具经 deriveFallbackSessionId 确定性派生
])

/** 个人项目/环境标识（小写子串匹配，避免泄露作者其它项目名或被搬运的内部代理名）。 */
const PERSONAL_NAME_PARTS = [
  ['kle', 'ins'], ['wuther', 'ing'], ['ok', 'w', 'w'], ['ok-', 'w', 'w'], ['wawa', 'pii'],
  ['adaptive-', 'reader'], ['arena-', 'bot'], ['cmd-', 'lesson'], ['text', '2video'], ['crafting-', 'calculator'],
  ['lambda-', 'calculus'], ['statemachine-', 'check'], ['path-to-', 'nowhere'],
].map((parts) => parts.join(''))

/** 内部文档、内部插件、旧本地工具与报告名。 */
const INTERNAL_NAME_PARTS = [
  ['ANTI-', 'BLOAT'], ['DECISIONS', '.md'], ['BASELINE', '.md'], ['preset_', 'check'], ['preset_', 'diff'], ['dsh', 'pm'],
  ['ju-', 'liu'], ['JU_', 'LIU'], ['dsh-super', 'agent'], ['dsh-host-', 'sl'], ['dsh-skill-', 'toggle'],
  ['dsh-host-', 'restart'], ['dsh-host-minimal-', 'tool-gate'], ['minimal-', 'tool-gate'], ['turn-', 'chime'],
  ['peak-', 'valley'], ['web-search-', 'uapi'], ['dsh-', 'email'], ['dsh-chat-', 'lite'], ['dsh-host-tool-', 'layering'],
  ['dsh-host-', 'task-board'], ['dsh-host-ptc-', 'interactive-wait'], ['dsh-', 'diagram'], ['dsh-web-', 'entry'],
  ['godot-tool-', 'layering'], ['FIX-A-', 'DESIGN'], ['auto-route-', 'capture'], ['goal-command-', 'coordinator-20260929'],
].map((parts) => parts.join(''))

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const namesRe = (names) => new RegExp(names.slice().sort((a, b) => b.length - a.length).map(escapeRe).join('|'), 'gi')

/** 扫描规则（导出供自测断言规则名）。 */
export const RULES = Object.freeze([
  { id: 'local-username', re: new RegExp(LOCAL_USER, 'gi') },
  { id: 'windows-user-path', re: /[A-Za-z]:[\\/]{1,2}(?:Users|Documents and Settings)[\\/]/gi },
  { id: 'local-run-path', re: new RegExp('[A-Za-z]:[\\\\/]{1,2}run[\\\\/]', 'gi') },
  { id: 'desktop-workspace-path', re: /\bDesktop[\\/]+code\b/gi },
  { id: 'local-profile-path', re: /profiles[\\/]+(?:desktop|headless|web)\b/gi },
  { id: 'home-dsh-path', re: /~[\\/]\.dsh[\\/]/g },
  { id: 'file-url', re: /file:\/\/\//g },
  { id: 'private-key-block', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/g },
  { id: 'openai-like-key', re: /\bsk-[A-Za-z0-9_-]{16,}\b/g },
  { id: 'github-token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { id: 'aws-access-key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { id: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { id: 'slack-token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g },
  { id: 'bearer-token', re: /Bearer\s+[A-Za-z0-9._~-]{16,}/g },
  { id: 'email-address', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g },
  { id: 'private-ip', re: /\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/g },
  { id: 'uuid-literal', re: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi },
  { id: 'real-session-uuid', re: new RegExp('53f0' + '41e5', 'gi') },
  { id: 'personal-name', re: namesRe(PERSONAL_NAME_PARTS) },
  { id: 'internal-name', re: namesRe(INTERNAL_NAME_PARTS) },
  { id: 'fs-agent-name', re: /\bfs\d+(?:[-_][A-Za-z0-9]+)*\b/gi },
  { id: 'personal-model-name', re: new RegExp('gpt-' + '6-' + 'astra' + '|' + 'gpt-' + '6' + '\\.1-' + 'sol', 'gi') },
  { id: 'legacy-provider-name', re: new RegExp('\\b' + 'w' + 'w' + '\\b', 'gi') },
  { id: 'backup-name', re: new RegExp('auto-' + 'fast' + '[\\s_-]*' + '(?:备份|backup|bak)', 'gi') },
])

const TEXT_EXT = new Set(['.md', '.txt', '.json', '.js', '.mjs', '.cjs', '.yml', '.yaml', '.svg', '.html', '.css', '.toml', '.ini', '.xml', '.csv'])

/** 判断命中是否属于明确允许的测试占位/合成 UUID。 */
export function isAllowed(ruleId, matched) {
  if (ruleId === 'openai-like-key') return matched.startsWith(PLACEHOLDER_PREFIX)
  if (ruleId === 'bearer-token') return matched.slice('Bearer '.length).startsWith(PLACEHOLDER_PREFIX)
  if (ruleId === 'uuid-literal') return SAFE_UUID_PREFIXES.some((prefix) => matched.toLowerCase().startsWith(prefix))
  return false
}

function detailFor(ruleId, matched) {
  const secretLike = /key|token|bearer/.test(ruleId)
  return secretLike ? matched.slice(0, 6) + '…' : matched.slice(0, 60)
}

/** 扫描一段文本（内存字符串），返回阻断项与允许项计数。 */
export function scanText(text, options = {}) {
  const file = options.file ?? '<memory>'
  const found = []
  let allowed = 0
  const lines = String(text ?? '').split(/\r?\n/)
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    for (const rule of RULES) {
      rule.re.lastIndex = 0
      for (const match of line.matchAll(rule.re)) {
        if (isAllowed(rule.id, match[0])) { allowed += 1; continue }
        found.push({ rule: rule.id, file, line: i + 1, detail: detailFor(rule.id, match[0]) })
      }
    }
  }
  return { findings: found, allowed }
}

function forbiddenName(rel) {
  const base = rel.split('/').pop()
  if (/(?:\.bak|\.backup|\.orig)(?:[-.]|$)/i.test(base)) return 'backup-file'
  if (/\.log$/i.test(base)) return 'log-file'
  if (base === '.DS_Store' || base === 'Thumbs.db') return 'os-junk'
  if ([['ANTI-', 'BLOAT'].join('') + '.md', ['DECISIONS', '.md'].join(''), ['BASELINE', '.md'].join('')].includes(base)) return 'internal-document'
  if (/\.ps1$/i.test(base)) return 'internal-script'
  return null
}

/** 递归扫描仓库根（跳过根 .git；发现 node_modules / 嵌套 .git 等直接记为阻断）。 */
export function scanRepository(root = ROOT) {
  const findings = []
  let allowed = 0
  let scannedText = 0
  let totalFiles = 0
  const add = (rule, file, line, detail) => findings.push({ rule, file, line, detail })
  const norm = (p) => p.replaceAll('\\', '/')

  function walk(dir, relBase) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      const rel = norm(relBase ? relBase + '/' + entry.name : entry.name)
      if (entry.isDirectory()) {
        if (entry.name === '.git' && relBase === '') continue
        if (entry.name === 'node_modules') { add('forbidden-dir', rel, 0, 'node_modules 不应提交'); continue }
        if (entry.name === '.git') { add('forbidden-dir', rel, 0, '嵌套 .git 不应提交'); continue }
        if (/^\.?(?:bak|backup)/i.test(entry.name)) { add('forbidden-dir', rel, 0, '备份目录不应提交'); continue }
        if (entry.name === 'logs') { add('forbidden-dir', rel, 0, '日志目录不应提交'); continue }
        walk(full, rel)
        continue
      }
      totalFiles += 1
      const bad = forbiddenName(rel)
      if (bad) { add(bad, rel, 0, '文件名命中禁止模式'); continue }
      let content
      try { content = fs.readFileSync(full, 'utf8') } catch { continue }
      if (content.includes('\u0000')) continue
      const ext = path.extname(entry.name).toLowerCase()
      if (!TEXT_EXT.has(ext) && !['.gitignore', '.gitattributes', '.editorconfig'].includes(entry.name)) continue
      scannedText += 1
      const result = scanText(content, { file: rel })
      allowed += result.allowed
      for (const item of result.findings) findings.push(item)
    }
  }

  walk(root, '')
  return { findings, allowed, scannedText, totalFiles }
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : ''
const selfPath = fileURLToPath(import.meta.url)
const invokedDirectly = invokedPath !== '' && (process.platform === 'win32' ? invokedPath.toLowerCase() === selfPath.toLowerCase() : invokedPath === selfPath)
if (invokedDirectly) {
  const result = scanRepository(ROOT)
  if (result.findings.length > 0) {
    console.error('scan-sensitive 失败：发现 ' + result.findings.length + ' 个阻断项（已扫描 ' + result.scannedText + ' 个文本文件）')
    for (const f of result.findings.slice(0, 80)) console.error(' - [' + f.rule + '] ' + f.file + ':' + f.line + ' ' + f.detail)
    if (result.findings.length > 80) console.error(' …其余 ' + (result.findings.length - 80) + ' 项省略')
    process.exit(1)
  }
  console.log('scan-sensitive OK：扫描 ' + result.scannedText + ' 个文本文件（共 ' + result.totalFiles + ' 个文件），0 个阻断项；豁免显式测试占位与合成/派生 UUID ' + result.allowed + ' 处。')
}
