/**
 * 浏览器验收：用 playwright-core 启动本机 Edge，加载 file:// 页面，
 * 验证双击即玩、判定闭环、揭晓流转、双视角渲染，并截图。
 */
const path = require('path')
const { chromium } = require('playwright-core')

const HTML = 'file:///' + path.resolve(__dirname, '../index.html').replace(/\\/g, '/')
const SHOT_DIR = path.resolve(__dirname, '../shots')
const fs = require('fs')
if (!fs.existsSync(SHOT_DIR)) fs.mkdirSync(SHOT_DIR, { recursive: true })

let pass = 0, fail = 0
function assert(cond, msg) {
  if (cond) { pass++; console.log('  ✓ ' + msg) }
  else { fail++; console.log('  ✗ ' + msg) }
}

;(async () => {
  const browser = await chromium.launch({
    executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    headless: true,
    args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--allow-file-access-from-files'],
  })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()) })

  await page.goto(HTML, { waitUntil: 'load' })
  await page.waitForTimeout(500)

  console.log('\n[1] 加载与题库')
  const title = await page.title()
  assert(title.includes('猜成语'), '页面标题正确：' + title)
  const qcount = await page.evaluate(() => window.__idiomGame.qStore.list().length)
  assert(qcount === 533, '题库加载到 533 题：' + qcount)
  assert(errors.length === 0, '页面无 JS 错误' + (errors.length ? ' → ' + errors.join(' | ') : ''))
  await page.screenshot({ path: path.join(SHOT_DIR, '01-待机大屏.png') })

  console.log('\n[2] 随机开局')
  await page.click('#btn-random')
  await page.waitForTimeout(400)
  const st1 = await page.evaluate(() => window.__idiomGame.engine.getState())
  assert(st1.phase === 'countdown', '随机开局进入 countdown')
  assert(!!st1.currentQuestion, '已抽到题目：' + (st1.currentQuestion && st1.currentQuestion.answer))
  assert(st1.revealedClueCount >= 1, '大屏显示至少 1 条线索')
  await page.screenshot({ path: path.join(SHOT_DIR, '02-开局大屏.png') })

  console.log('\n[3] 输入错误答案反馈')
  await page.fill('#answer-input', '这个肯定不对')
  await page.press('#answer-input', 'Enter')
  await page.waitForTimeout(200)
  const toastNo = await page.textContent('#toast')
  assert(toastNo.includes('答错'), '错误答案给出「答错」反馈：' + toastNo)

  console.log('\n[4] 输入正确答案 → 计分 + 揭晓')
  const answer = st1.currentQuestion.answer
  await page.fill('#answer-input', answer)
  await page.press('#answer-input', 'Enter')
  await page.waitForTimeout(400)
  const st2 = await page.evaluate(() => window.__idiomGame.engine.getState())
  assert(st2.phase === 'reveal', '首位猜中后进入 reveal 公示')
  assert(st2.leaderboard.length >= 1 && st2.leaderboard[0].score === 10, '答对 +10 分')
  assert(st2.winSeq === 1, 'winSeq 触发音效')
  const toastOk = await page.textContent('#toast')
  assert(toastOk.includes('答对'), '正确答案给出「答对」反馈：' + toastOk)
  await page.screenshot({ path: path.join(SHOT_DIR, '03-揭晓浮层.png') })

  console.log('\n[5] 自动进入下一题')
  await page.evaluate(() => window.__idiomGame.engine.updateConfig({ revealSeconds: 1 }))
  // 当前 reveal 的定时器已按 30s 设定，手动触发下一题
  await page.evaluate(() => window.__idiomGame.engine.pickRandomQuestion())
  await page.waitForTimeout(300)
  const st3 = await page.evaluate(() => window.__idiomGame.engine.getState())
  assert(st3.phase === 'countdown', '进入下一题倒计时')

  console.log('\n[6] 主播控制台视角')
  await page.click('#tab-host')
  await page.waitForTimeout(300)
  const hostVisible = await page.evaluate(() => !document.getElementById('view-host').hidden)
  assert(hostVisible, '控制台视角可见')
  assert((await page.locator('.current-q .q-name').count()) > 0, '控制台显示当前题目')
  await page.screenshot({ path: path.join(SHOT_DIR, '04-主播控制台.png') })

  console.log('\n[7] 题库 tab')
  await page.click('[data-hosttab="bank"]')
  await page.waitForTimeout(300)
  const rows = await page.locator('#bank-body tr').count()
  assert(rows > 0, '题库表渲染 ' + rows + ' 行')
  await page.screenshot({ path: path.join(SHOT_DIR, '05-题库表.png') })

  console.log('\n[8] 切回大屏 + 运行中无错误')
  await page.click('#tab-display')
  await page.waitForTimeout(300)
  const finalErrors = errors.filter((e) => !e.includes('favicon'))
  assert(finalErrors.length === 0, '全流程无 JS 错误' + (finalErrors.length ? ' → ' + finalErrors.join(' | ') : ''))

  console.log('\n========== 结果 ==========')
  console.log('通过 ' + pass + ' / ' + (pass + fail))
  await browser.close()
  process.exit(fail > 0 ? 1 : 0)
})().catch((e) => {
  console.error('验收脚本异常：', e)
  process.exit(2)
})
