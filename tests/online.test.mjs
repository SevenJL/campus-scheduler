import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

// The Go test owns an isolated PostgreSQL schema, HTTP listener and Rust worker.
const url = process.env.SCHEDULER_TEST_URL
const password = process.env.SCHEDULER_TEST_PASSWORD

test('school management, workbook preview, scheduling and read-only access',
  { skip: !url || !password, timeout: 90000 }, async t => {
    const browser = await chromium.launch()
    const page = await browser.newPage({ viewport: { width: 1250, height: 940 } })
    const errors = []
    const jobs = []
    page.setDefaultTimeout(10000)
    page.on('pageerror', error => errors.push(error.message))
    page.on('response', response => {
      if (response.url().endsWith('/jobs') && response.status() === 202) jobs.push(response.url())
    })
    t.after(async () => {
      await browser.close()
      assert.deepEqual(errors, [])
    })
    const snapshot = name => process.env.SCHEDULER_SCREENSHOTS
      ? page.screenshot({ path: join(process.env.SCHEDULER_SCREENSHOTS, name + '.png') }) : undefined
    const login = async username => {
      await page.fill('#username', username)
      await page.fill('#password', password)
      await page.click('#login')
      await page.waitForSelector('#schoolSelect')
    }
    await page.goto(url)
    await page.waitForSelector('#login')
    await snapshot('login')
    await login('admin')
    await page.fill('#schoolName', '知序大学')
    await page.click('#createSchool')
    await page.fill('#departmentName', '计算机学院')
    await page.click('#createDepartment')
    await page.waitForSelector('#openDepartment:enabled')
    for (const role of ['editor', 'viewer']) {
      await page.fill('#newUsername', role)
      await page.fill('#newPassword', password)
      await page.selectOption('#newRole', role)
      await page.click('#createUser')
      await page.locator('.members li').filter({ hasText: role }).waitFor()
    }
    await snapshot('workspace')
    const editor = page.locator('.members li').filter({ hasText: 'editor' })
    for (const role of ['只读', '排课员']) {
      await editor.getByText('改为' + role, { exact: true }).click()
      await editor.getByText('确认改为' + role, { exact: true }).click()
      await editor.getByText(role, { exact: true }).waitFor()
    }
    await page.click('#logout')
    await login('editor')
    await page.click('#openDepartment')
    await page.waitForSelector('#sampleNotice')
    await page.click('#data')
    const school = JSON.parse(await page.inputValue('#json'))
    school.title = '计算机学院 · 春季学期'
    await page.fill('#json', JSON.stringify(school))
    const download = page.waitForEvent('download')
    await page.click('#excelExport')
    const workbook = await readFile(await (await download).path())
    assert.equal(workbook.subarray(0, 2).toString(), 'PK')
    if (process.env.SCHEDULER_SCREENSHOTS) {
      await writeFile(join(process.env.SCHEDULER_SCREENSHOTS, '排课数据示例.xlsx'), workbook)
    }
    await page.click('#example')
    await page.setInputFiles('#excelFile', {
      name: '教务.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: workbook,
    })
    await page.locator('#editor [role=status]').filter({ hasText: '尚未保存' }).waitFor()
    assert.deepEqual(JSON.parse(await page.inputValue('#json')), school)
    assert.equal(jobs.length, 0)
    await page.click('#applyData')
    await page.waitForSelector('#editor', { state: 'hidden' })
    await page.waitForSelector('#csv')
    assert.equal(jobs.length, 1)
    assert.equal(await page.innerText('#title'), school.title)
    await page.click('#rules')
    await page.click('#inspectRules')
    await page.locator('#rulesStatus').filter({ hasText: '草稿试算' }).waitFor()
    await page.keyboard.press('Escape')
    await page.locator('#travel').press('End')
    await page.click('#solve')
    await page.waitForSelector('#reset:disabled')
    assert.equal(jobs.length, 2)
    await page.click('#historyBtn')
    await page.waitForSelector('.history-verified')
    assert.equal(await page.locator('#historyList button').count(), 2)
    assert.match(await page.innerText('#historyList'), /提交人 · editor/)
    await page.click('#historyList [data-id="1"]')
    await page.click('#applyHistory')
    await page.waitForSelector('#historyDialog', { state: 'hidden' })
    assert.equal(await page.inputValue('#travel'), String(school.weights.travel))
    await page.click('#logout')
    await login('viewer')
    assert.equal(await page.locator('#createUser').count(), 0)
    await page.click('#openDepartment')
    await page.waitForSelector('#grid .lesson')
    assert.equal(await page.innerText('#title'), school.title)
    assert.equal(await page.locator('#data,#solve,#directory,#preferences,#rules').count(), 0)
    await page.click('#historyBtn')
    await page.waitForSelector('.history-verified')
    assert.equal(await page.locator('#applyHistory').count(), 0)
    assert.equal(await page.locator('#historyList button').count(), 3)
    await page.keyboard.press('Escape')
    await page.click('#logout')
    await page.waitForSelector('#login')
  })

test('joint scheduling fixes shared resources, previews movement and publishes one consistent timetable',
  { skip: !url || !password, timeout: 90000 }, async t => {
    const browser = await chromium.launch()
    const page = await browser.newPage({ viewport: { width: 1320, height: 945 } })
    const errors = []
    page.setDefaultTimeout(14000)
    page.on('pageerror', error => errors.push(error.message))
    t.after(async () => {
      await browser.close()
      assert.deepEqual(errors, [])
    })
    const snapshot = name => process.env.SCHEDULER_SCREENSHOTS
      ? page.screenshot({ path: join(process.env.SCHEDULER_SCREENSHOTS, name + '.png'), fullPage: true }) : undefined
    await page.goto(url)
    await page.fill('#username', 'admin')
    await page.fill('#password', password)
    await page.click('#login')
    await page.fill('#schoolName', '知序联合大学')
    await page.click('#createSchool')
    await page.locator('#schoolSelect option:checked').filter({ hasText: '知序联合大学' }).waitFor({ state: 'attached' })
    const ids = []
    for (const file of ['computing', 'math', 'business']) {
      const json = await readFile(join(import.meta.dirname, '..', 'examples/joint', file + '.json'), 'utf8')
      const name = JSON.parse(json).title.split(' ')[0]
      await page.fill('#departmentName', name)
      await page.click('#createDepartment')
      await page.locator('#departmentSelect option:checked').filter({ hasText: name }).waitFor({ state: 'attached' })
      ids.push(await page.inputValue('#departmentSelect'))
      await page.click('#openDepartment')
      await page.waitForSelector('#sampleNotice')
      await page.click('#data')
      await page.fill('#json', json)
      await page.click('#applyData')
      await page.waitForSelector('#csv')
      await page.click('#workspaceBtn')
      if (ids.length === 1) {
        await page.click('#joint')
        await page.waitForSelector('#jointDepartments')
        assert.ok(await page.isDisabled('#jointPreview'))
        await page.click('#jointBack')
      }
    }
    await page.click('#joint')
    await page.waitForSelector('#jointConflict')
    await page.click('#jointLocate')
    await page.waitForSelector('.joint-overlap')
    await page.click('#jointTeachers')
    await page.selectOption('#jointResource', '林清和')
    assert.equal(await page.locator('#jointTimetable [data-lesson="A01"]').count(), 3)
    await page.click('#jointPreview')
    await page.waitForSelector('#jointChanges')
    const csv = async (preview) => {
      const download = page.waitForEvent('download')
      await page.click('#jointExport')
      const file = await download
      const data = await readFile(await file.path(), 'utf8')
      assert.equal(data.split('\r\n').length, 19)
      for (const name of ['计算机学院', '数学学院', '商学院']) assert.ok(data.includes(name))
      assert.equal(data.includes('试排未保存'), preview)
      if (process.env.SCHEDULER_SCREENSHOTS) {
        await file.saveAs(join(process.env.SCHEDULER_SCREENSHOTS, file.suggestedFilename()))
      }
    }
    await csv(true)
    assert.ok(await page.locator('#jointChanges tbody tr').count() >= 2)
    assert.equal(await page.locator('.joint-overlap').count(), 0)
    assert.equal(await page.locator('#jointTimetable td').first().locator('[data-department="' + ids[0] + '"]').count(), 1)
    await page.click('#jointCurrent')
    await page.waitForSelector('#jointConflict')
    await page.click('#jointProposed')
    await page.click('#jointApply')
    await page.waitForSelector('#jointConfirm')
    await page.keyboard.press('Escape')
    await page.waitForSelector('#jointConfirmDialog', { state: 'hidden' })
    assert.equal(await page.locator('#jointProtected').count(), 0)
    await snapshot('joint-preview')
    await page.click('#jointApply')
    await page.click('#jointConfirm')
    await page.waitForSelector('#jointSaved')
    await page.click('#jointRefresh')
    await page.waitForSelector('#jointProtected')
    await page.waitForSelector('#jointMetrics')
    assert.equal(await page.locator('#jointConflict,#jointLocate').count(), 0)
    await page.click('#jointRooms')
    await page.selectOption('#jointResource', '综合101')
    await snapshot('joint')
    await page.selectOption('#jointWeek', '2')
    await page.selectOption('#jointDepartment', ids[1])
    await csv(false)
    assert.equal(await page.locator('#jointTimetable [data-lesson]').count(), 2)
    await page.selectOption('#jointWeek', '1')
    assert.equal(await page.locator('#jointTimetable [data-lesson]').count(), 1)
    await page.click('#jointBack')
    await page.click('#logout')
    await page.waitForSelector('#login')
  })

test('personal enrollment across departments, exact publish, quality preview and private export',
  { skip: !url || !password, timeout: 90000 }, async t => {
    const browser = await chromium.launch()
    const page = await browser.newPage({ viewport: { width: 1350, height: 980 } })
    const errors = []
    page.setDefaultTimeout(13000)
    page.on('pageerror', error => errors.push(error.message))
    t.after(async () => {
      await browser.close()
      assert.deepEqual(errors, [])
    })
    const directory = process.env.SCHEDULER_SCREENSHOTS
    const snapshot = name => directory
      ? page.screenshot({ path: join(directory, name + '.png'), fullPage: true }) : undefined
    await page.goto(url)
    await page.fill('#username', 'admin')
    await page.fill('#password', password)
    await page.click('#login')
    await page.fill('#schoolName', '文澜大学')
    await page.click('#createSchool')
    await page.locator('#schoolSelect option:checked').filter({ hasText: '文澜大学' }).waitFor({ state: 'attached' })
    for (const file of ['humanities', 'data']) {
      const json = await readFile(join(import.meta.dirname, '..', 'examples/students', file + '.json'), 'utf8')
      const name = JSON.parse(json).title.split(' ')[0]
      await page.fill('#departmentName', name)
      await page.click('#createDepartment')
      await page.locator('#departmentSelect option:checked').filter({ hasText: name }).waitFor({ state: 'attached' })
      await page.click('#openDepartment')
      await page.waitForSelector('#sampleNotice')
      await page.click('#data')
      await page.fill('#json', json)
      await page.click('#applyData')
      await page.waitForSelector('#csv')
      if (file === 'data') {
        await page.waitForSelector('#studentSearch')
        assert.equal(await page.inputValue('#studentSearch'), '000041')
        assert.match(await page.innerText('.calendar'), /数据可视化/)
      }
      await page.click('#workspaceBtn')
    }
    await page.click('#joint')
    await page.waitForSelector('#jointConflict')
    assert.match(await page.innerText('#jointConflict'), /000041/)
    await page.click('#jointLocate')
    assert.equal(await page.inputValue('#jointStudentSearch'), '000041')
    assert.equal(await page.locator('#jointTimetable .joint-overlap').count(), 1)
    await snapshot('student-conflict')
    const metric = () => page.locator('#jointStudentMetrics dd').allTextContents()
    async function publish() {
      await page.click('#jointApply')
      await page.click('#jointConfirm')
      await page.waitForSelector('#jointSaved')
    }
    await page.click('#jointPreview')
    await page.waitForSelector('#jointChanges')
    assert.equal(await page.locator('#jointChanges tbody tr').count(), 1)
    assert.equal((await metric()).at(-1), '16 人节')
    await publish()
    await page.check('#jointOptimize')
    await page.click('#jointPreview')
    await page.waitForSelector('#jointChanges')
    assert.deepEqual((await metric()).slice(0, 2), ['4 人', '2 人'])
    assert.equal((await metric()).at(-1), '0 人节')
    assert.match(await page.innerText('#jointStudentMetrics'), /原 16 人节/)
    assert.equal(await page.locator('#jointChanges tbody tr').count(), 1)
    await page.click('#jointStudents')
    await page.fill('#jointStudentSearch', '000041')
    await page.waitForSelector('#jointStudentExport')
    const week = await page.innerText('#jointStudentWeek')
    for (const detail of ['上课 5 天', '空档 0 大节', '步行 11 分钟']) assert.ok(week.includes(detail), week)
    assert.equal(await page.locator('#jointTimetable .joint-trip').count(), 2)
    await page.click('.teacher-breakdown summary')
    await page.fill('.teacher-tools input', '高岚')
    await page.waitForSelector('.teacher-breakdown tbody tr')
    assert.deepEqual(await page.locator('.teacher-breakdown tbody td').allTextContents(),
      ['24', '24', '0', '100%', '100%'])
    await page.click('.teacher-breakdown summary')
    await snapshot('student-optimized')
    await publish()
    await page.click('#jointRefresh')
    await page.waitForSelector('#jointProtected')
    await page.click('#jointStudents')
    await page.fill('#jointStudentSearch', '000041')
    assert.equal((await metric()).at(-1), '0 人节')
    assert.equal(await page.locator('#jointTimetable .joint-overlap').count(), 0)
    const grid = page.locator('#jointTimetable')
    assert.match(await grid.innerText(), /文学研读/)
    assert.doesNotMatch(await grid.innerText(), /计算思维/)
    await page.selectOption('#jointWeek', '2')
    assert.doesNotMatch(await grid.innerText(), /文学研读/)
    assert.match(await grid.innerText(), /计算思维/)
    await snapshot('student-week')
    await page.fill('#jointStudentSearch', '000052')
    assert.doesNotMatch(await grid.innerText(), /数字人文/)
    await page.fill('#jointStudentSearch', '000041')
    await page.selectOption('#jointDepartment', { label: '文学院' })
    assert.doesNotMatch(await grid.innerText(), /数字人文/)
    async function csv(button) {
      const download = page.waitForEvent('download')
      await page.click(button)
      const file = await download
      if (directory && button === '#jointStudentExport') await file.saveAs(join(directory, file.suggestedFilename()))
      return readFile(await file.path(), 'utf8')
    }
    const personal = await csv('#jointStudentExport')
    assert.equal(personal.split('\r\n').length, 9)
    assert.match(personal, /000041/)
    assert.match(personal, /数字人文/)
    assert.match(personal, /文学研读/)
    assert.doesNotMatch(personal, /000052|000078/)
    assert.doesNotMatch(await csv('#jointExport'), /000041|000052|000067|000078/)
    await page.click('#logout')
    await page.waitForSelector('#login')
  })
