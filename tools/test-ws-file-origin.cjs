/**
 * 验证：浏览器从 file:// 页面能否连接本地 127.0.0.1 的 WebSocket。
 * 起一个本地 WS 服务（用 guess-idiom-app 的 ws 依赖），
 * 用 Playwright 加载 file:// 页面并尝试连接，确认 onopen 可达。
 */
'use strict'
const path = require('path')
const WebSocket = require('ws')
const { chromium } = require('playwright-core')

const PORT = 18991
const wss = new WebSocket.Server({ port: PORT, host: '127.0.0.1' })
wss.on('connection', (ws) => {
  ws.send(JSON.stringify({ type: 'chat', content: '一心一意', user: { id: 'probe', nickname: '探测' } }))
})

async function main() {
  const browser = await chromium.launch({
    headless: true,
    executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    args: ['--no-sandbox', '--allow-file-access-from-files']
  })
  const page = await browser.newPage()
  const target = 'file:///' + path.join(__dirname, '..', 'index.html').replace(/\\/g, '/')
  await page.goto(target)

  const result = await page.evaluate((port) => new Promise((resolve) => {
    let settled = false
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws/test')
    const timer = setTimeout(() => {
      if (!settled) { settled = true; resolve({ ok: false, reason: 'timeout' }) }
    }, 5000)
    ws.onopen = () => {}
    ws.onmessage = (ev) => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        let parsed = null
        try { parsed = JSON.parse(ev.data) } catch (e) { /* noop */ }
        resolve({ ok: true, origin: location.origin, message: parsed })
      }
    }
    ws.onerror = (e) => {
      if (!settled) { settled = true; clearTimeout(timer); resolve({ ok: false, reason: 'error', origin: location.origin }) }
    }
  }), PORT)

  await browser.close()
  wss.close()
  console.log(JSON.stringify(result, null, 2))
  if (result.ok) console.log('结论：file:// 页面可直连本地侧车 WebSocket，方案可行。')
  else console.log('结论：file:// 页面无法直连，需要替代方案。')
  process.exit(result.ok ? 0 : 1)
}
main().catch((e) => { console.error(e); wss.close(); process.exit(1) })
