/**
 * 直播模式浏览器验收：起本地 WS 服务模拟 douyinLive 侧车，
 * 用 file:// 页面点击连接，推送真实协议帧，验证：
 *   - 连接状态正确显示（大屏胶囊 + 配置条）
 *   - 真实弹幕进入引擎判定并计分
 *   - 礼物/系统消息不污染判定日志
 *   - 断线状态提示与断开按钮
 */
'use strict'
const path = require('path')
const fs = require('fs')
const WebSocket = require('ws')
const { chromium } = require('playwright-core')

const PORT = 18992
const HTML = 'file:///' + path.resolve(__dirname, '../index.html').replace(/\\/g, '/')
const SHOT_DIR = path.resolve(__dirname, '../shots')
if (!fs.existsSync(SHOT_DIR)) fs.mkdirSync(SHOT_DIR, { recursive: true })

let pass = 0, fail = 0
function assert(cond, msg) {
  if (cond) { pass++; console.log('  ✓ ' + msg) }
  else { fail++; console.log('  ✗ ' + msg) }
}

let currentWs = null
const wss = new WebSocket.Server({ port: PORT, host: '127.0.0.1' })
wss.on('connection', (ws) => {
  currentWs = ws
  // 侧车上线后先发系统消息
  ws.send(JSON.stringify({ type: 'system', code: 'ROOM_ONLINE', message: '已进入直播间', live_name: '测试直播间' }))
})

function send(obj) { if (currentWs) currentWs.send(JSON.stringify(obj)) }

;(async () => {
  const browser = await chromium.launch({
    executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    headless: true,
    args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--allow-file-access-from-files']
  })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()) })

  await page.goto(HTML, { waitUntil: 'load' })
  await page.waitForTimeout(400)

  console.log('\n[1] 展开直播配置条')
  await page.click('#btn-live')
  const barVisible = await page.evaluate(() => !document.getElementById('live-bar').hidden)
  assert(barVisible, '点击「直播弹幕」展开配置条')

  console.log('\n[2] 连接本地侧车')
  await page.fill('#live-room', '123456789012')
  await page.fill('#live-port', String(PORT))
  await page.click('#btn-live-connect')
  await page.waitForTimeout(600)
  const conn = await page.evaluate(() => window.__idiomGame.engine.getState().connection)
  assert(conn.mode === 'live', '引擎切换到 live 模式')
  assert(conn.status === 'connected', '连接状态为 connected：' + conn.status)
  const statusText = await page.textContent('#live-status')
  assert(statusText.includes('已进入直播间'), '配置条显示已进入直播间：' + statusText)
  const pill = await page.textContent('.conn-pill')
  assert(pill.includes('直播弹幕') && pill.includes('已连接'), '大屏胶囊显示直播已连接：' + pill)
  assert(await page.evaluate(() => document.getElementById('btn-live-connect').disabled), '连接后「连接」按钮禁用')
  await page.screenshot({ path: path.join(SHOT_DIR, '05-直播已连接.png') })

  console.log('\n[3] 随机开局，准备接收真实弹幕')
  await page.click('#btn-random')
  await page.waitForTimeout(300)
  const st1 = await page.evaluate(() => window.__idiomGame.engine.getState())
  const answer = st1.currentQuestion.answer
  assert(st1.phase === 'countdown', '开局进入 countdown')

  console.log('\n[4] 推送真实协议帧：系统消息 + 礼物 + 正确答案')
  send({ type: 'system', code: 'ROOM_ONLINE', message: '心跳' })
  send({ type: 'gift', content: '小心心', user: { id: 'gifter', nickname: '送礼的' }, gift: { name: '小心心' } })
  send({ type: 'like', content: '点赞', user: { id: 'liker', nickname: '点赞的' } })
  await page.waitForTimeout(200)
  const logsAfterNoise = await page.evaluate(() => window.__idiomGame.engine.getState().recentGuesses)
  assert(logsAfterNoise.length === 0, '礼物/点赞/系统消息未进入判定日志')

  // 真实弹幕帧：侧车 data 嵌套 + snake_case 字段
  send({
    data: {
      msg_type: 1,
      content: answer,
      user_info: { user_id: 'DY_REAL_001', nickName: '真实观众' },
      create_time: Math.floor(Date.now() / 1000)
    }
  })
  await page.waitForTimeout(500)
  const st2 = await page.evaluate(() => window.__idiomGame.engine.getState())
  assert(st2.phase === 'reveal', '真实弹幕猜中后进入 reveal 公示')
  assert(st2.leaderboard.length >= 1, '真实观众进入排行榜')
  assert(st2.leaderboard.some(e => e.nickname === '真实观众' && e.score === 10), '真实观众 +10 分')
  const feedHasReal = await page.evaluate(() => document.body.innerText.includes('真实观众'))
  assert(feedHasReal, '大屏弹幕流显示真实观众')
  const logHasReal = await page.evaluate(() => window.__idiomGame.engine.getState().recentGuesses.some(g => g.nickname === '真实观众'))
  assert(logHasReal, '判定日志记录真实弹幕')
  await page.screenshot({ path: path.join(SHOT_DIR, '06-直播弹幕猜中.png') })

  console.log('\n[5] 断开连接')
  await page.click('#btn-live-disconnect')
  await page.waitForTimeout(300)
  const conn2 = await page.evaluate(() => window.__idiomGame.engine.getState().connection)
  assert(conn2.mode === 'mock', '断开后回到 mock 模式')
  assert(await page.evaluate(() => !document.getElementById('btn-live-connect').disabled), '断开后「连接」按钮恢复可用')

  console.log('\n[6] 无 JS 错误')
  assert(errors.length === 0, '全程无 JS 错误' + (errors.length ? ' → ' + errors.join(' | ') : ''))

  await browser.close()
  wss.close()
  console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败')
  process.exit(fail === 0 ? 0 : 1)
})().catch((e) => { console.error(e); try { wss.close() } catch (x) {}; process.exit(1) })
