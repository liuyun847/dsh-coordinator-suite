import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => fs.readFileSync(path.join(PKG, rel), 'utf8')
const personas = {
  coordinator: read('presets/coordinator.patch.yml'),
  executor: read('presets/executor.patch.yml'),
  'cordis-ptc-sub': read('presets/cordis-ptc-sub.patch.yml'),
}
const skill = read('skills/project-coordination/SKILL.md')
const metaReport = /派没派|派了什么|没派为什么/

test('三份人格与技能都不再要求「派没派」式分工元报告', () => {
  for (const [name, text] of Object.entries(personas)) {
    assert.doesNotMatch(text, metaReport, name + ' 仍含分工元报告要求')
  }
  assert.doesNotMatch(skill, metaReport, 'project-coordination 技能仍含分工元报告要求')
})

test('并行委派与自包含委派仍是三份人格的明确要求', () => {
  assert.match(personas.coordinator, /派活先想并行：.*同一条消息发起，能派就派/)
  for (const name of ['executor', 'cordis-ptc-sub']) {
    assert.match(personas[name], /可并行派出/, name + ' 不应退回单线执行')
    assert.match(personas[name], /派活要自包含/, name + ' 缺少自包含委派要求')
    assert.match(personas[name], /不整件转包，结论自己落笔/, name + ' 缺少不整件转包边界')
  }
})

test('回报渠道一致：交付写最终回复，send_message 只做中途沟通', () => {
  for (const name of ['executor', 'cordis-ptc-sub']) {
    const text = personas[name]
    assert.match(text, /收尾交付写在最终回复/, name + ' 缺少最终回复交付要求')
    assert.match(text, /最终回复自动作为完成通知送达上级/, name + ' 缺少自动送达口径')
    assert.match(text, /不要再用 send_message 重发/, name + ' 缺少不重复发送口径')
    assert.doesNotMatch(text, /上级会收到这段内容/, name + ' 仍保留旧的模糊送达表述')
  }
  assert.match(personas.coordinator, /交结果只写最终回复，会自动随完成通知送达/)
  assert.match(personas.coordinator, /send_message 仅用于追问、追加、叫停或中途进度/)
  assert.match(skill, /自动随完成通知送达/)
  assert.match(skill, /不要让子代理再用它重发最终报告/)
})

test('协调者保留不阻塞、只委派、独占资源单飞与用户视野等硬边界', () => {
  const c = personas.coordinator
  for (const needle of ['派完即结束本轮', '不在前台等待', '委派而非执行', '独占资源单飞', '只看客观事实', '用户只知道']) {
    assert.ok(c.includes(needle), '协调者人格缺少硬边界：' + needle)
  }
  assert.doesNotMatch(c, /委派深度上限 8 层（本预设写死）/)
})

test('project-coordination 是带 frontmatter 的根技能，且不指向旧主手册章节', () => {
  assert.match(skill, /^---\nname: project-coordination\ndescription: [^\n]+\n---\n/)
  assert.match(skill, /^# 项目协调手册$/m)
  assert.doesNotMatch(skill, /主手册「/)
})
