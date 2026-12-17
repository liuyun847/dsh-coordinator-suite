#!/usr/bin/env node
/**
 * 运行各包单元测试。优先直接运行仓库里的测试；需要 DSH 运行时依赖的 dsh-llm-auto
 * 在缺依赖时明确 SKIP（不会假装通过）。测试期间 DSH_HOME 指向一次性临时目录。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { PACKAGES } from './suite-manifest.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-suite-tests-'))
let failed = 0
let run = 0
let scriptRun = 0
const skipped = []

function hasAutoDeps(pkgDir) {
  try {
    const require = createRequire(path.join(pkgDir, 'package.json'))
    for (const name of ['@deepseek-ai/cordis', '@deepseek-ai/dsh-llm', '@deepseek-ai/schemastery', '@deepseek-ai/dsh-storage-domain', 'zod']) {
      require.resolve(name + '/package.json')
    }
    return true
  } catch { return false }
}

function runNodeTest(label, args, cwd) {
  const result = spawnSync(process.execPath, ['--test', ...args], {
    cwd,
    env: { ...process.env, DSH_HOME: tempHome, DSH_NO_UPDATE_CHECK: '1' },
    encoding: 'utf8',
    timeout: 600000,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  })
  const combined = String(result.stdout ?? '') + '\n' + String(result.stderr ?? '')
  const summary = combined.split(/\r?\n/).filter((line) => /^ℹ (?:tests|pass|fail|cancelled|skipped|todo|duration_ms) /.test(line))
  for (const line of summary) console.log('   ' + line)
  if (result.status !== 0) {
    failed += 1
    console.error('✖ ' + label + ' 测试失败（退出码 ' + result.status + '）')
    console.error(combined.trimEnd().split(/\r?\n/).slice(-40).join('\n'))
  }
}

try {
  // 先跑脚本自测：扫描器旧词阻断样例 + 安装器 desktop/无参护栏（均只读或只写系统临时目录）
  const scriptsDir = path.join(ROOT, 'scripts')
  for (const file of fs.readdirSync(scriptsDir).filter((name) => name.endsWith('.test.mjs')).sort()) {
    scriptRun += 1
    console.log('▶ scripts/' + file + '…')
    runNodeTest('scripts/' + file, [file], scriptsDir)
  }
  for (const item of PACKAGES) {
    const pkgDir = path.join(ROOT, 'packages', item.name)
    const testDir = path.join(pkgDir, 'test')
    if (!fs.existsSync(testDir)) { console.log('— ' + item.name + '：没有测试目录，跳过'); continue }
    const files = fs.readdirSync(testDir).filter((name) => name.endsWith('.test.mjs')).sort()
    if (files.length === 0) { console.log('— ' + item.name + '：没有 *.test.mjs，跳过'); continue }
    if (item.name === 'dsh-llm-auto' && !hasAutoDeps(pkgDir)) {
      skipped.push(item.name)
      console.log('SKIP ' + item.name + '：本机解析不到 DSH 运行时依赖（@deepseek-ai/cordis / dsh-llm / schemastery / dsh-storage-domain / zod）。运行方法见 docs/TESTING.md。')
      continue
    }
    run += 1
    console.log('▶ ' + item.name + '：' + files.length + ' 个测试文件…')
    const result = spawnSync(process.execPath, ['--test', 'test/*.test.mjs'], {
      cwd: pkgDir,
      env: { ...process.env, DSH_HOME: tempHome, DSH_PROFILE: 'suite-test', DSH_NO_UPDATE_CHECK: '1' },
      encoding: 'utf8',
      timeout: 600000,
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    })
    const combined = String(result.stdout ?? '') + '\n' + String(result.stderr ?? '')
    const summary = combined.split(/\r?\n/).filter((line) => /^ℹ (?:tests|pass|fail|cancelled|skipped|todo|duration_ms) /.test(line))
    for (const line of summary) console.log('   ' + line)
    if (result.status !== 0) {
      failed += 1
      console.error('✖ ' + item.name + ' 测试失败（退出码 ' + result.status + '）')
      const tail = combined.trimEnd().split(/\r?\n/).slice(-40).join('\n')
      console.error(tail)
    }
  }
} finally {
  fs.rmSync(tempHome, { recursive: true, force: true })
}

if (skipped.length > 0) console.log('跳过：' + skipped.join('、') + '（需 DSH 运行时依赖，见 docs/TESTING.md）')
if (failed > 0) { console.error('测试失败：' + failed + ' 项（脚本自测或包）'); process.exit(1) }
console.log('测试完成：运行 ' + run + ' 个包 + ' + scriptRun + ' 个脚本自测文件，失败 0 个。')
