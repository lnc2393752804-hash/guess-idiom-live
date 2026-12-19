/**
 * 引擎规则单测（纯 Node，用 vm 加载 engine.js，模拟 window）
 * 验证与参考示例 guess-player-app 一致的核心判定规则。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const enginePath = path.resolve(__dirname, '../engine.js')
const win = { AudioContext: undefined, webkitAudioContext: undefined }
// 使用真实定时器，让 tick / reveal 逻辑能够运行
const sandbox = { window: win, setInterval, clearInterval, setTimeout, clearTimeout, Date, Math, JSON, console }
vm.createContext(sandbox)
vm.runInContext(fs.readFileSync(enginePath, 'utf8'), sandbox)
const E = win.IdiomEngine

let pass = 0, fail = 0
function assert(cond, msg) {
  if (cond) { pass++; console.log('  ✓ ' + msg) }
  else { fail++; console.log('  ✗ ' + msg) }
}
function msg(content, userId, nickname) {
  return { id: 'm' + Math.random(), user: { userId: userId || 'u1', nickname: nickname || '观众' }, content, timestamp: Date.now(), source: 'mock' }
}
function makeEngine(seed) {
  const qs = new E.MemoryQuestionStore(seed)
  const cs = new E.MemoryConfigStore({ countdownSeconds: 60, clueIntervalSeconds: 15, revealSeconds: 30 })
  return new E.GameEngine(qs, cs)
}

const Q = [
  { id: 'q1', answer: '一心一意', aliases: ['一心一意', 'yxyy', 'yixinyiyi'], clues: ['线索A1', '线索A2', '线索A3', '线索A4'], hint: '首字拼音：yī · 共 4 字', pinyin: 'yī xīn yī yì', difficulty: 1, source: 'preset' },
  { id: 'q2', answer: '画蛇添足', aliases: ['画蛇添足', 'hszt'], clues: ['线索B1', '线索B2'], hint: '首字拼音：huà', difficulty: 2, source: 'preset' },
]

console.log('\n[1] 归一化与别名匹配')
assert(E.normalizeKey('ＣＲ７') === 'cr7', 'NFKC 全角转半角')
assert(E.normalizeKey('一心一意！') === E.normalizeKey('一心一意'), '去标点')
assert(E.normalizeKey(' 一心 一意 ') === '一心一意', '去空白')
assert(E.matchAnswer('一心一意', Q[0].aliases), '标准答案命中')
assert(E.matchAnswer('yxyy', Q[0].aliases), '拼音首字母命中')
assert(E.matchAnswer('yixinyiyi', Q[0].aliases), '全拼命中')
assert(!E.matchAnswer('三心二意', Q[0].aliases), '错误答案不命中')
assert(!E.matchAnswer('yīxīnyīyì', Q[0].aliases), '带声调拼音不在别名中，不命中（符合预期）')

console.log('\n[2] 开局与线索自动揭晓')
let e = makeEngine(Q)
e.setCurrentQuestion('q1')
let s = e.getState()
assert(s.phase === 'countdown', '开局进入 countdown')
assert(s.revealedClueCount === 1, '开局即显示第 1 条线索')
assert(s.remainingSeconds === 60, '倒计时 60 秒')
assert(s.hintVisible === false, '提示词初始未显示')

console.log('\n[3] 首位猜中 +10 与公示')
let rec = e.handleDanmaku(msg('一心一意', 'u1', '甲'))
s = e.getState()
assert(rec && rec.correct && rec.counted, '首位命中判定为 counted')
assert(s.leaderboard.length === 1 && s.leaderboard[0].score === 10, '首位 +10 分')
assert(s.phase === 'reveal', '首位猜中立即进入 reveal')
assert(s.winSeq === 1, 'winSeq 递增（触发音效）')
assert(s.winNotices[0].isFirst === true, '首位标记 isFirst')

console.log('\n[4] 每题每人首猜 + 公示期规则（与参考版一致）')
// 公示期内的弹幕（phase=reveal）被记为 not-in-countdown，不计分——参考版固有行为
let late = e.handleDanmaku(msg('yixinyiyi', 'u3', '丙'))
assert(late && late.reason === 'not-in-countdown' && !late.counted, '公示期内弹幕记为 not-in-countdown 不计分')
// duplicate-user 分支：countdown 阶段、该用户已猜过
let e2 = makeEngine(Q)
e2.setCurrentQuestion('q1')
e2.correctUserIds['u1'] = true
let dupUser = e2.handleDanmaku(msg('一心一意', 'u1', '甲'))
assert(dupUser && dupUser.correct && !dupUser.counted && dupUser.reason === 'duplicate-user', '同用户二次猜中不重复计分')

console.log('\n[5] 3 秒去重')
let e3 = makeEngine(Q)
e3.setCurrentQuestion('q1')
e3.handleDanmaku(msg('随便猜', 'u9', '丙'))
e3.handleDanmaku(msg('随便猜', 'u9', '丙'))
assert(e3.getState().recentGuesses[0].reason === 'duplicate-danmaku', '同用户同内容 3 秒内去重')

console.log('\n[6] 洗牌袋不重复 + 换轮')
let e4 = makeEngine(Q)
e4.setCurrentQuestion('q1')
const seen = []
for (let i = 0; i < Q.length; i++) seen.push(e4.pickRandomQuestion().id)
assert(new Set(seen).size === seen.length, '一轮内题目不重复')
e4.pickRandomQuestion()
assert(e4.getState().roundIndex === 2, '抽完一轮后进入第 2 轮')

console.log('\n[7] 重开本题回滚')
let e5 = makeEngine(Q)
e5.setCurrentQuestion('q1')
e5.handleDanmaku(msg('一心一意', 'u1', '甲'))
assert(e5.getState().leaderboard[0].score === 10, '猜中后 +10')
e5.startCountdown()
assert(e5.getState().leaderboard.length === 0, '重开本题回滚已加分')

console.log('\n[8] 提示词自动显示（倒计时后段）')
let e6 = makeEngine(Q)
e6.setCurrentQuestion('q1')
e6.endsAt = Date.now() + 15 * 1000 // elapsed ≈ 45s ≥ 60*0.7
setTimeout(() => {
  assert(e6.getState().hintVisible === true, '倒计时过 70% 后提示词自动显示')

  console.log('\n[9] 重置本场')
  e6.handleDanmaku(msg('一心一意', 'u1', '甲'))
  e6.resetSession()
  assert(e6.getState().leaderboard.length === 0, '重置清空榜单')
  assert(e6.getState().phase === 'idle', '重置回到 idle')
  assert(e6.getState().roundIndex === 1, '重置轮次归 1')

  console.log('\n========== 结果 ==========')
  console.log('通过 ' + pass + ' / ' + (pass + fail))
  process.exit(fail > 0 ? 1 : 0)
}, 700)
