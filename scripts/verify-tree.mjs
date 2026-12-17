#!/usr/bin/env node
/**
 * 仓库结构与语法自检：
 *   - 根文件齐全；packages/ 目录与套件清单一致；
 *   - 每个包的 package.json 字段完整、license 为 MIT、name 与目录名一致；
 *   - files、main、exports、dsh.bundle.patch 指向的路径全部存在；
 *   - 所有 js/mjs/cjs 通过 node --check；相对静态 import 的目标存在；
 *   - 仓库内没有备份、日志、内部文档、node_modules 或嵌套 git 目录。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { PACKAGES, PROFILE_BUNDLES, DEPENDENCY_ONLY } from './suite-manifest.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const errors = []
const warnings = []
const addError = (msg) => errors.push(msg)

const INTERNAL_DOC_NAMES = [['ANTI-', 'BLOAT'].join('') + '.md', ['DECISIONS', '.md'].join(''), ['BASELINE', '.md'].join('')]
const REQUIRED_ROOT = ['README.md', 'LICENSE', 'THIRD-PARTY-NOTICES.md', 'package.json', 'pnpm-workspace.yaml', '.gitignore', '.gitattributes', 'scripts/install.mjs', 'scripts/scan-sensitive.mjs', 'scripts/run-tests.mjs', 'scripts/verify-tree.mjs', 'scripts/suite-manifest.mjs', 'examples/providers.optional.yml', 'extras/README.md', 'docs/TESTING.md', 'docs/screenshots/README.md', '.github/workflows/check.yml']
for (const rel of REQUIRED_ROOT) if (!fs.existsSync(path.join(ROOT, rel))) addError('缺少根文件：' + rel)

function walk(dir, base = dir) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    const rel = path.relative(base, full).replaceAll('\\', '/')
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') { addError('发现 node_modules（不应提交）：' + rel); continue }
      if (entry.name === '.git' && dir === ROOT) continue
      if (entry.name === '.git') { addError('发现嵌套 .git 目录：' + rel); continue }
      if (/^\.?(?:backup|bak)/i.test(entry.name) || entry.name === 'archive' || entry.name === 'logs') { addError('发现备份/日志/归档目录：' + rel); continue }
      out.push(...walk(full, base))
    } else {
      if (/\.(?:bak|backup|log)(?:[-.]|$)/i.test(entry.name) || /\.bak-/i.test(entry.name)) addError('发现备份或日志文件：' + rel)
      if (INTERNAL_DOC_NAMES.includes(entry.name)) addError('发现内部文档：' + rel)
      if (entry.name === '.DS_Store' || entry.name === 'Thumbs.db') addError('发现操作系统垃圾文件：' + rel)
      out.push(full)
    }
  }
  return out
}

const packagesDir = path.join(ROOT, 'packages')
const expectedNames = PACKAGES.map((item) => item.name).sort()
if (!fs.existsSync(packagesDir)) addError('缺少 packages/ 目录')
const actualNames = fs.existsSync(packagesDir) ? fs.readdirSync(packagesDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() : []
if (JSON.stringify(actualNames) !== JSON.stringify(expectedNames)) addError('packages/ 目录与 suite-manifest 不一致：实际 ' + actualNames.join(', ') + '；期望 ' + expectedNames.join(', '))
if (PROFILE_BUNDLES.length !== 6) addError('PROFILE_BUNDLES 应为 6 个，实际 ' + PROFILE_BUNDLES.length)
if (DEPENDENCY_ONLY.length !== 2) addError('DEPENDENCY_ONLY 应为 2 个，实际 ' + DEPENDENCY_ONLY.length)

let fileCount = 0
let checkedSyntax = 0
let checkedImports = 0
const allFiles = walk(ROOT)
for (const file of allFiles) { fileCount += 1 }

function inside(root, target) {
  const rel = path.relative(root, target)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

for (const item of PACKAGES) {
  const pkgDir = path.join(ROOT, 'packages', item.name)
  const pkgPath = path.join(pkgDir, 'package.json')
  if (!fs.existsSync(pkgPath)) { addError(item.name + '：缺少 package.json'); continue }
  let pkg
  try { pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) } catch (error) { addError(item.name + '：package.json 不是合法 JSON：' + error.message); continue }
  if (pkg.name !== item.name) addError(item.name + '：package.json name 与目录名不一致：' + pkg.name)
  if (typeof pkg.version !== 'string' || !/^\d+\.\d+\.\d+(?:[-+].+)?$/.test(pkg.version)) addError(item.name + '：version 不合法：' + String(pkg.version))
  if (typeof pkg.description !== 'string' || pkg.description.trim() === '') addError(item.name + '：缺少 description')
  if (pkg.license !== 'MIT') addError(item.name + '：license 应为 MIT，实际 ' + String(pkg.license))
  if (!Array.isArray(pkg.files) || pkg.files.length === 0) addError(item.name + '：files 不能为空')
  else for (const rel of pkg.files) {
    const target = path.resolve(pkgDir, rel)
    if (!inside(pkgDir, target)) addError(item.name + '：files 条目越出包目录：' + rel)
    else if (!fs.existsSync(target)) addError(item.name + '：files 列出的路径不存在：' + rel)
  }
  if (pkg.icon !== undefined) {
    const target = path.resolve(pkgDir, pkg.icon)
    if (!inside(pkgDir, target) || !fs.existsSync(target)) addError(item.name + '：icon 指向的文件不存在：' + pkg.icon)
  }
  if (pkg.main !== undefined) {
    const target = path.resolve(pkgDir, pkg.main)
    if (!inside(pkgDir, target) || !fs.existsSync(target)) addError(item.name + '：main 指向的文件不存在：' + pkg.main)
  }
  if (pkg.exports !== undefined) {
    const visit = (value, keyPath) => {
      if (typeof value === 'string') {
        if (!value.startsWith('./')) { addError(item.name + '：exports 目标应以 ./ 开头：' + value); return }
        const target = path.resolve(pkgDir, value)
        if (!inside(pkgDir, target) || !fs.existsSync(target)) addError(item.name + '：exports ' + keyPath + ' 指向的文件不存在：' + value)
      } else if (value && typeof value === 'object') {
        for (const [k, v] of Object.entries(value)) visit(v, keyPath + '.' + k)
      }
    }
    for (const [k, v] of Object.entries(pkg.exports)) visit(v, k)
  } else addError(item.name + '：缺少 exports')
  const patch = pkg.dsh?.bundle?.patch
  if (patch !== undefined) {
    const patches = Array.isArray(patch) ? patch : [patch]
    for (const rel of patches) {
      const target = path.resolve(pkgDir, rel)
      if (!inside(pkgDir, target) || !fs.existsSync(target)) addError(item.name + '：dsh.bundle.patch 指向的文件不存在：' + rel)
    }
  }
  if (item.bundle && pkg.private !== true) warnings.push(item.name + '：组合包建议保留 private: true 避免误发布 npm')
}

// 专项契约：协调者包装配三份预设、导出子代理工具；taskboard / ptc-lazy 不应被声明为全局 bundle 依赖
{
  const coord = JSON.parse(fs.readFileSync(path.join(ROOT, 'packages', 'dsh-agent-preset-coordinator', 'package.json'), 'utf8'))
  const patches = coord.dsh?.bundle?.patch ?? []
  for (const rel of ['./presets/executor.patch.yml', './presets/cordis-ptc-sub.patch.yml', './presets/coordinator.patch.yml']) if (!patches.includes(rel)) addError('dsh-agent-preset-coordinator：dsh.bundle.patch 缺少 ' + rel)
  if (!coord.exports?.['./coordinator-subagent-tool']) addError('dsh-agent-preset-coordinator：exports 缺少 ./coordinator-subagent-tool')
  if (!(coord.files ?? []).includes('lib')) addError('dsh-agent-preset-coordinator：files 缺少 lib')
  if (!fs.existsSync(path.join(ROOT, 'packages', 'dsh-agent-preset-coordinator', 'skills', 'project-coordination', 'SKILL.md'))) addError('缺少随包技能 skills/project-coordination/SKILL.md')
  const presetFiles = ['coordinator.patch.yml', 'executor.patch.yml', 'cordis-ptc-sub.patch.yml']
  for (const rel of presetFiles) {
    const txt = fs.readFileSync(path.join(ROOT, 'packages', 'dsh-agent-preset-coordinator', 'presets', rel), 'utf8')
    if (txt.includes('file:') && /file:\/\//.test(txt)) addError('预设仍含绝对 file URL：' + rel)
    if (/^\s+- id: preset/m.test(txt) !== true) addError('预设缺少 insert 行：' + rel)
    if (!/id:\s*(coordinator|executor|cordis-ptc-sub)/.test(txt)) addError('预设缺少 id：' + rel)
  }
  if (JSON.stringify(coord.exports).includes('coordinator-subagent-tool.mjs') === false) addError('协调者导出目标异常')
}

// 语法与相对 import 检查
const IMPORT_RE = /(?:\bfrom\s+|\bimport\s*\(\s*|^\s*import\s+)['"](\.\.?\/[^'"]+)['"]/gm
for (const file of allFiles) {
  if (!/\.(?:js|mjs|cjs)$/.test(file)) continue
  const rel = path.relative(ROOT, file).replaceAll('\\', '/')
  if (rel === 'scripts/verify-tree.mjs') {
    // 扫描器自身也在语法检查范围内，无需特殊处理
  }
  const syntax = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
  if (syntax.status !== 0) addError(rel + '：node --check 失败\n' + String(syntax.stderr ?? syntax.stdout).split(/\r?\n/).slice(0, 6).join('\n'))
  else checkedSyntax += 1
  const text = fs.readFileSync(file, 'utf8')
  for (const match of text.matchAll(IMPORT_RE)) {
    const spec = match[1]
    if (spec.includes('?') || spec.includes('#')) continue
    const target = path.resolve(path.dirname(file), spec)
    checkedImports += 1
    if (!fs.existsSync(target)) {
      // 允许导入带查询串的路径或包自身生成的辅助文件；不存在即报错
      addError(rel + '：相对 import 目标不存在：' + spec)
    }
  }
}

for (const warning of warnings) console.warn('WARN ' + warning)
if (errors.length > 0) {
  console.error('verify-tree 失败，共 ' + errors.length + ' 项：')
  for (const error of errors.slice(0, 80)) console.error(' - ' + error)
  process.exit(1)
}
console.log('verify-tree OK：' + PACKAGES.length + ' 个包，' + fileCount + ' 个文件，' + checkedSyntax + ' 个 JS 模块通过语法检查，' + checkedImports + ' 条相对 import 目标存在。')
