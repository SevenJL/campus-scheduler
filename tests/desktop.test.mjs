import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { chromium } from 'playwright-core'

// Render the production bundle, with the Tauri transport replaced by a local
// test executable. All validation, solving and SQLite calls are real.
const root = resolve(import.meta.dirname, '..')
const dist = join(root, 'apps/web/dist')
const exe = process.platform === 'win32' ? 'ipc_test.exe' : 'ipc_test'
const bridge = join(process.env.CARGO_TARGET_DIR || join(root, 'target'), 'release/examples', exe)
const config = JSON.parse(await readFile(join(root, 'apps/desktop/src-tauri/tauri.conf.json'), 'utf8'))
const url = 'http://timetable.localhost/'
const mime = { html: 'text/html', js: 'text/javascript', css: 'text/css' }

async function openDesktop(t, width = 1100, height = 740) {
  const browser = await chromium.launch()
  const folder = await mkdtemp(join(tmpdir(), 'campus-scheduler-test-'))
  const db = join(folder, 'test.sqlite3')
  const errors = []
  t.after(async () => {
    await browser.close()
    await rm(folder, { recursive: true, force: true })
    assert.deepEqual(errors, [])
  })
  const page = await browser.newPage({ viewport: { width, height } })
  page.setDefaultTimeout(12000)
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', async route => {
    const request = route.request().url()
    const path = request.slice(url.length) || 'index.html'
    if (!request.startsWith(url) || !/^(index\.html|assets\/[a-zA-Z0-9_.-]+\.(js|css))$/.test(path)) {
      errors.push('Unexpected resource ' + request)
      return route.abort()
    }
    await route.fulfill({
      path: join(dist, path),
      contentType: mime[path.split('.').at(-1)] + '; charset=utf-8',
      headers: { 'Content-Security-Policy': config.app.security.csp },
    })
  })
  function call(cmd, args = {}) {
    const raw = execFileSync(bridge, [db], { input: JSON.stringify({ cmd, args }),
      windowsHide: true, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
    const result = JSON.parse(raw)
    if (result.error) throw new Error(result.error)
    return result.data
  }
  const calls = []
  await page.exposeFunction('requestIPC', (cmd, args) => {
    calls.push(cmd)
    return call(cmd, args)
  })
  await page.addInitScript(() => { window.__TAURI_INTERNALS__ = { invoke: window.requestIPC } })
  await page.goto(url)
  await page.waitForSelector('#grid .lesson')
  const snapshot = name => process.env.SCHEDULER_SCREENSHOTS
    ? page.screenshot({ path: join(process.env.SCHEDULER_SCREENSHOTS, name + '.png') }) : undefined
  return { page, db, call, calls, snapshot, current: () => call('load_plan', { id: null }) }
}

test('preview, reject an impossible limit, save, restart, restore, undo', async t => {
  const { page, call, calls, current, snapshot } = await openDesktop(t)
  const first = current()
  assert.equal(Object.keys(first.report.assignments).length, 24)
  await snapshot('overview')
  await page.click('#rules')
  await page.selectOption('#ruleLevel', 'hard')
  await page.check('[data-scope=targets] input[data-index="0"]')
  await page.click('#inspectRules')
  await page.locator('#rulesStatus').filter({ hasText: '草稿试算' }).waitFor()
  assert.match(await page.innerText('#ruleImpact strong'), /违反 [1-9]/)
  await snapshot('rules')
  await page.click('#applyRules')
  await page.waitForSelector('#error[open]')
  assert.match(await page.innerText('#reason'), /13.*10/)
  await page.click('#error .close')
  assert.equal(await page.inputValue('#ruleLevel'), 'hard')
  assert.equal(call('list_history').length, 1)
  assert.deepEqual(current().report.assignments, first.report.assignments)
  await page.selectOption('#ruleLimit', '3')
  await page.click('#intensityTab')
  await page.fill('#courseQuery', '高等')
  await page.click('#intensityList [aria-label="5 分"]')
  await page.click('#applyRules')
  await page.waitForSelector('#rulesDialog', { state: 'hidden' })
  const saved = current()
  assert.equal(saved.school.intensity['高等数学'], 5)
  assert.equal(saved.school.rules[0].level, 'hard')
  assert.deepEqual(saved.school.rules[0].targets, ['计科一班'])
  const solves = calls.filter(name => name === 'solve').length
  await page.reload()
  await page.waitForSelector('#grid .lesson')
  assert.equal(calls.filter(name => name === 'solve').length, solves)
  await page.click('#historyBtn')
  await page.waitForSelector('.history-verified')
  await page.click('#historyList [data-id="1"]')
  await page.waitForSelector('#applyHistory:enabled')
  await snapshot('history')
  await page.click('#applyHistory')
  await page.waitForSelector('#historyDialog', { state: 'hidden' })
  assert.deepEqual(current().school, first.school)
  await page.click('#restore')
  await page.waitForSelector('#restore:disabled')
  const restored = current()
  assert.deepEqual(restored.school, saved.school)
  assert.deepEqual(restored.report.assignments, saved.report.assignments)
})

test('switching to login and back does not upload or reschedule the local plan', async t => {
  const { page, current, calls } = await openDesktop(t)
  const first = current()
  await page.click('#connect')
  await page.waitForSelector('#username')
  assert.match(await page.innerText('.server-note'), /127\.0\.0\.1:8790/)
  await page.click('#offline')
  await page.waitForSelector('#grid .lesson')
  assert.equal(calls.filter(name => name === 'solve').length, 1)
  assert.deepEqual(current().report.assignments, first.report.assignments)
  assert.equal(current().version, first.version)
})

test('weekly view, preferences, locking, comparison and weights', async t => {
  const { page, current } = await openDesktop(t, 1400, 900)
  await page.waitForSelector('[data-lesson="A10"]')
  await page.click('#next')
  await page.waitForSelector('[data-lesson="A11"]')
  assert.equal(await page.locator('[data-lesson="A10"]').count(), 0)
  await page.click('#prev')
  await page.click('[data-lesson="M02"]')
  await page.click('#lockLesson')
  await page.waitForSelector('#lessonDialog', { state: 'hidden' })
  assert.deepEqual(current().school.lessons[1].lock, current().report.assignments.M02)
  await page.click('#attention')
  await page.waitForSelector('#comparison')
  await page.keyboard.press('Escape')
  await page.click('#teachers')
  await page.selectOption('#owner', '苏晴')
  await page.click('#preferences')
  assert.equal(await page.inputValue('#person'), '2')
  await page.click('#brush [data-key="avoid"]')
  await page.click('#availability [data-slot="1-2"]')
  await page.click('#applyTeachers')
  await page.waitForSelector('#teacherDialog', { state: 'hidden' })
  assert.ok(current().school.teachers[2].avoid.includes('1-2'))
  await page.locator('#travel').press('End')
  await page.click('#solve')
  await page.waitForSelector('#reset:disabled')
  assert.equal(current().school.weights.travel, 10)
})

test('JSON validation and legacy import, CSV formula protection', async t => {
  const { page, current } = await openDesktop(t)
  await page.click('#data')
  await page.fill('#json', '{')
  await page.click('#applyData')
  await page.waitForSelector('#jsonError')
  const old = JSON.parse(await readFile(join(root, 'examples/school.json'), 'utf8'))
  old.lessons[0].course = '=example'
  const group = old.groups[1]
  const name = '软件  一班'
  for (const lesson of old.lessons) {
    lesson.groups = lesson.groups.map(g => g === group.name ? name : g)
  }
  group.name = name
  delete old.rules
  delete old.intensity
  await page.fill('#json', JSON.stringify(old))
  await page.click('#applyData')
  await page.waitForSelector('#editor', { state: 'hidden' })
  assert.equal(current().school.rules.length, 7)
  await page.selectOption('#owner', { value: name })
  assert.equal(await page.locator('#grid .lesson').count(),
    old.lessons.filter(l => l.groups.includes(name) && l.weeks.includes(1)).length)
  const file = page.waitForEvent('download')
  await page.click('#csv')
  const csv = await readFile(await (await file).path(), 'utf8')
  assert.match(csv, /"'=example"/)
  assert.equal(csv.split('\r\n').length, 25)
})

test('unreadable latest version stays intact and a valid earlier version can be restored', async t => {
  const { page, db, call, current } = await openDesktop(t)
  const first = current()
  const { DatabaseSync } = await import('node:sqlite')
  const fixture = new DatabaseSync(db)
  try {
    fixture.exec(`INSERT INTO snapshots (title, saved_at, lessons, rules, payload)
      VALUES ('损坏的快照', 1000, 1, 0, '{')`)
  } finally {
    fixture.close()
  }
  await page.reload()
  await page.waitForSelector('#error[open]')
  assert.match(await page.innerText('#reason'), /临时载入示例.*[\s\S]*版本 2 无法解析/)
  await page.keyboard.press('Escape')
  await page.waitForSelector('#historyBtn.unsaved')
  assert.deepEqual(call('list_history').map(row => row.id), [2, 1])
  assert.throws(current, /版本 2 无法解析/)
  await page.click('#historyBtn')
  await page.waitForSelector('#historyPreview [role="alert"]')
  assert.equal(await page.isDisabled('#applyHistory'), true)
  await page.click('#historyList [data-id="1"]')
  await page.click('#applyHistory')
  await page.waitForSelector('#historyDialog', { state: 'hidden' })
  assert.deepEqual(current().report.assignments, first.report.assignments)
  assert.deepEqual(call('list_history').map(row => row.id), [3, 2, 1])
})

test('directory stages edits, protects references and applies renames atomically', async t => {
  const { page, call, current } = await openDesktop(t)
  const { school } = current()
  school.rules[0].targets = ['计科一班']
  school.rules[1].courses = ['中国近现代史']
  school.rules[4].targets = ['林清和']
  school.intensity['中国近现代史'] = 5
  const before = call('solve', { school })
  await page.reload()
  await page.click('#directory')
  const tab = key => page.click('#directoryDialog [data-tab=' + key + ']')
  const edit = index => page.click('#directoryList tr[data-index="' + index + '"] [data-edit]')
  const save = async (name, field = 'name') => {
    await page.fill('#directoryEditor [name=' + field + ']', name)
    await page.click('#saveEntry')
  }

  await page.click('#directoryList tr[data-index="0"] [data-delete]')
  assert.match(await page.innerText('#deleteEntry'), /暂时无法删除/)
  await page.keyboard.press('Escape')
  await edit(0)
  await save('软件一班')
  assert.match(await page.innerText('#directoryEditor [role=alert]'), /已存在/)
  await save('计算机一班')
  await tab('teachers')
  await edit(0)
  await save('林老师')
  await page.click('#addEntry')
  await save('临时教师')
  await page.fill('#directoryQuery', '临时教师')
  assert.equal(await page.locator('#directoryList tr').count(), 1)
  await page.click('#directoryList [data-delete]')
  await page.click('#confirmEntryDelete')
  await tab('rooms')
  await edit(0)
  await save('知远102')
  await tab('lessons')
  await edit(2)
  await save('近代史', 'course')
  assert.equal(current().version, before.version)
  await page.click('#applyDirectory')
  await page.waitForSelector('#directoryDialog', { state: 'hidden' })

  const saved = current().school
  assert.equal(saved.teachers.length, school.teachers.length)
  assert.deepEqual(saved.teachers[0].blocked, school.teachers[0].blocked)
  assert.deepEqual(saved.rules[0].targets, ['计算机一班'])
  assert.deepEqual(saved.rules[1].courses, ['近代史'])
  assert.deepEqual(saved.rules[4].targets, ['林老师'])
  assert.equal(saved.intensity['近代史'], 5)
  assert.deepEqual(saved.lessons[0].groups, ['计算机一班', '软件一班'])
  assert.equal(saved.lessons[0].teacher, '林老师')
  assert.equal(saved.lessons[0].lock.room, '知远102')
  assert.equal(await page.inputValue('#owner'), '计算机一班')
})

test('student roster validates CSV, stages edits and follows group and lesson renames', async t => {
  const { page, current, snapshot } = await openDesktop(t, 1280, 840)
  const before = current()
  const tab = key => page.click('#directoryDialog [data-tab=' + key + ']')
  await page.click('#directory')
  await tab('students')
  await page.click('#importStudents')
  const header = '学生编号,所属班级,选课任务编号\r\n'
  for (const [line, issue] of [
    ['0001,,A01\r\n0001,,B01', /第 3 行.*已存在/],
    ['0001,,未登记', /找不到本院教学任务/],
    ['0001,未登记,', /找不到班级/],
    ['0001,,"A01,A01"', /不能重复/],
    ['0001,,"A01,A02', /双引号/],
    ['0001,,', /至少选择/],
  ]) {
    await page.fill('#studentCsv', header + line)
    assert.match(await page.innerText('#studentImport [role=alert]'), issue)
    assert.equal(await page.isDisabled('#stageStudents'), true)
  }
  await page.setInputFiles('#studentFile', {
    name: '选课.csv', mimeType: 'text/csv',
    buffer: Buffer.from('\uFEFF' + header + '0001,,"A01,A02"\r\n0002,计科一班,\r\n'),
  })
  await page.waitForSelector('#stageStudents:enabled')
  assert.match(await page.innerText('#studentImport [role=status]'), /新增 2 位学生/)
  await snapshot('student-import')
  await page.click('#stageStudents')
  assert.equal(await page.locator('#directoryList tr').count(), 2)
  await page.click('#importStudents')
  await page.fill('#studentCsv', header + '0002,,A02')
  assert.match(await page.innerText('#studentImport [role=alert]'), /已存在/)
  await page.keyboard.press('Escape')
  await tab('groups')
  await page.click('#directoryList tr[data-index="0"] [data-delete]')
  assert.match(await page.innerText('#deleteEntry'), /学生选课/)
  await page.keyboard.press('Escape')
  await page.click('#directoryList tr[data-index="0"] [data-edit]')
  await page.fill('#directoryEditor [name=name]', '计算机新班')
  await page.click('#saveEntry')
  await tab('lessons')
  await page.fill('#directoryQuery', 'A01')
  await page.click('#directoryList [data-delete]')
  assert.match(await page.innerText('#deleteEntry'), /学生选课/)
  await page.keyboard.press('Escape')
  await page.click('#directoryList [data-edit]')
  await page.fill('#directoryEditor [name=id]', 'A01X')
  await page.click('#saveEntry')
  await page.click('#addEntry')
  await page.fill('#directoryEditor [name=id]', 'X01')
  await page.fill('#directoryEditor [name=course]', '个人选修课')
  await page.click('#saveEntry')
  await tab('students')
  await page.click('#addEntry')
  await page.fill('#directoryEditor [name=id]', '0003')
  await page.check('#directoryEditor input[type=checkbox][value=X01]')
  await page.fill('#directoryEditor input[type=search]', 'A02')
  await page.check('#directoryEditor input[type=checkbox][value=A02]')
  await page.click('#saveEntry')
  await page.fill('#directoryQuery', '0003')
  await page.click('#directoryList [data-edit]')
  await page.fill('#directoryEditor [name=id]', '0004')
  await page.click('#saveEntry')
  await snapshot('students')
  assert.equal(current().version, before.version)
  await page.click('#applyDirectory')
  await page.waitForSelector('#directoryDialog', { state: 'hidden' })
  const { school, report } = current()
  assert.deepEqual(school.students.map(({ id, group, lessons }) => [id, group ?? null, lessons]), [
    ['0001', null, ['A01X', 'A02']],
    ['0002', '计算机新班', []],
    ['0004', null, ['X01', 'A02']],
  ])
  assert.deepEqual(school.lessons.find(l => l.id === 'X01').groups, [])
  const { X01, A02 } = report.assignments
  assert.notDeepEqual([X01.day, X01.period], [A02.day, A02.period])
})
