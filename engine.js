/**
 * 猜成语网页小游戏 · 判定引擎
 * ------------------------------------------------------------
 * 逐条移植自 guess-player-app/src/shared/game-engine.ts 与 normalize.ts，
 * 保持与参考示例一致的核心规则：
 *   - NFKC → 繁转简 → 小写 → 去标点/空白 的严格归一化 + 别名精确匹配
 *   - 同用户同归一化内容 3 秒内去重
 *   - 每题每人仅首猜计分（+10）
 *   - 洗牌袋式不重复抽题，抽完一轮自动进入下一轮
 *   - 线索按节奏自动公布（开局第 1 条，之后每 clueIntervalSeconds 秒一条）
 *   - 首位猜中立即公示，revealSeconds 秒后自动进入下一题；超时同样公示
 *   - 榜单按分数降序、猜中次数降序、最近猜中时间升序
 *
 * 成语适配：playerName → answer；新增 hint 提示词，在倒计时后段自动显示。
 * 本文件不依赖任何模块系统，用 <script src> 加载后挂到 window.IdiomEngine。
 */
(function (global) {
  'use strict'

  // ---------------- 归一化 ----------------

  /** 常见繁体 → 简体映射（成语高频字 + 参考版原有字表） */
  var T2S = (function () {
    var pairs = [
      ['羅', '罗'], ['納', '纳'], ['爾', '尔'], ['亞', '亚'], ['當', '当'],
      ['勞', '劳'], ['貝', '贝'], ['漢', '汉'], ['維', '维'], ['馬', '马'],
      ['東', '东'], ['奧', '奥'], ['雲', '云'], ['達', '达'], ['華', '华'],
      ['喬', '乔'], ['國', '国'], ['際', '际'], ['隊', '队'], ['員', '员'],
      ['會', '会'], ['長', '长'], ['蘇', '苏'], ['蘭', '兰'], ['啟', '启'],
      ['錄', '录'], ['熱', '热'], ['聯', '联'], ['賽', '赛'], ['軍', '军'],
      ['獎', '奖'], ['決', '决'], ['齊', '齐'], ['內', '内'], ['凱', '凯'],
      ['孫', '孙'], ['興', '兴'], ['範', '范'], ['戴', '戴'], ['祖', '祖'],
      ['時', '时'], ['廠', '厂'], ['場', '场'], ['開', '开'], ['關', '关'],
      ['閉', '闭'], ['問', '问'], ['題', '题'], ['現', '现'], ['實', '实'],
      ['義', '义'], ['禮', '礼'], ['樂', '乐'], ['聲', '声'], ['無', '无'],
      ['風', '风'], ['飛', '飞'], ['馬', '马'], ['鳥', '鸟'], ['魚', '鱼'],
      ['龍', '龙'], ['龜', '龟'], ['萬', '万'], ['億', '亿'], ['數', '数'],
      ['學', '学'], ['覺', '觉'], ['歡', '欢'], ['嘆', '叹'], ['導', '导'],
      ['歸', '归'], ['還', '还'], ['這', '这'], ['進', '进'], ['過', '过'],
      ['動', '动'], ['靜', '静'], ['變', '变'], ['化', '化'], ['靈', '灵'],
      ['體', '体'], ['歲', '岁'], ['親', '亲'], ['愛', '爱'], ['恨', '恨'],
      ['錯', '错'], ['對', '对'], ['勝', '胜'], ['敗', '败'], ['亞', '亚']
    ]
    var map = {}
    for (var i = 0; i < pairs.length; i++) map[pairs[i][0]] = pairs[i][1]
    return map
  })()

  function toSimplified(input) {
    var out = ''
    for (var i = 0; i < input.length; i++) {
      var ch = input.charAt(i)
      out += T2S[ch] || ch
    }
    return out
  }

  /** 仅保留字母、数字、中日韩表意文字；剔除空格、标点、符号、emoji */
  function stripPunctuation(input) {
    return input.replace(/[^\p{L}\p{N}]/gu, '')
  }

  /** 生成精确匹配键 */
  function normalizeKey(raw) {
    if (!raw) return ''
    var nfkc = String(raw).normalize('NFKC')
    var simplified = toSimplified(nfkc)
    return stripPunctuation(simplified.toLowerCase())
  }

  /** 判断输入是否命中候选答案集合 */
  function matchAnswer(input, candidates) {
    var key = normalizeKey(input)
    if (!key) return false
    for (var i = 0; i < candidates.length; i++) {
      var ck = normalizeKey(candidates[i])
      if (ck.length > 0 && ck === key) return true
    }
    return false
  }

  function uid() {
    try {
      if (global.crypto && global.crypto.randomUUID) return global.crypto.randomUUID()
    } catch (e) { /* 某些 file:// 环境无 crypto.randomUUID */ }
    return Date.now() + '-' + Math.random().toString(36).slice(2)
  }

  // ---------------- 默认配置 ----------------

  var DEFAULT_CONFIG = {
    countdownSeconds: 60,
    clueIntervalSeconds: 15,
    revealSeconds: 3,
    leaderboardSize: 10,
    soundEnabled: true,
    drawDifficulty: 0
  }

  // ---------------- 内存题库 / 配置 ----------------

  function MemoryQuestionStore(seed) {
    this.items = (seed || []).slice()
  }
  MemoryQuestionStore.prototype.list = function () { return this.items.slice() }
  MemoryQuestionStore.prototype.get = function (id) {
    for (var i = 0; i < this.items.length; i++) if (this.items[i].id === id) return this.items[i]
    return undefined
  }

  function MemoryConfigStore(seed) {
    this.config = Object.assign({}, DEFAULT_CONFIG, seed || {})
  }
  MemoryConfigStore.prototype.get = function () { return Object.assign({}, this.config) }
  MemoryConfigStore.prototype.update = function (patch) {
    this.config = Object.assign({}, this.config, patch)
    return this.get()
  }

  // ---------------- 引擎 ----------------

  function GameEngine(questions, configStore) {
    this.questions = questions
    this.configStore = configStore
    this.listeners = []

    this.phase = 'idle'
    this.currentQuestion = null
    this.revealedClueCount = 0
    this.hintVisible = false
    this.remainingSeconds = 0
    this.paused = false
    this.correctUserIds = {}
    this.recentGuesses = []
    this.recentDanmaku = []
    this.onlineUsers = {}
    this.winNotices = []
    this.winSeq = 0
    this.leaderboard = {}
    this.awardSnapshots = {}
    this.connection = {
      mode: 'mock', status: 'connected', roomId: '', sidecarRunning: false,
      message: '网页体验 · 模拟弹幕'
    }

    this.dedup = {}
    this.pickedThisRound = {}
    this.roundIndex = 1
    this.lastPickedId = null
    this.tickTimer = null
    this.revealTimer = null
    this.onlineCleanupTimer = null
    this.endsAt = 0
    this.roundTotalSeconds = 0

    var self = this
    this.onlineCleanupTimer = setInterval(function () { self.pruneOnlineUsers() }, 30000)
  }

  GameEngine.prototype.cfg = function () { return this.configStore.get() }

  GameEngine.prototype.onChange = function (cb) {
    var self = this
    this.listeners.push(cb)
    return function () { self.listeners = self.listeners.filter(function (l) { return l !== cb }) }
  }

  GameEngine.prototype.emitState = function () {
    var s = this.getState()
    for (var i = 0; i < this.listeners.length; i++) this.listeners[i](s)
  }

  GameEngine.prototype.eligiblePool = function () {
    var all = this.questions.list()
    if (all.length === 0) return { list: [], fallback: false }
    var cfg = this.cfg()
    var diff = Number(cfg.drawDifficulty) || 0
    var filtered = all.filter(function (q) {
      return diff === 0 || (q.difficulty || 2) === diff
    })
    if (filtered.length > 0) return { list: filtered, fallback: false }
    return { list: all, fallback: true }
  }

  GameEngine.prototype.getState = function () {
    var cfg = this.cfg()
    var self = this
    var board = Object.keys(this.leaderboard)
      .map(function (k) { return self.leaderboard[k] })
      .sort(compareEntries)
      .slice(0, cfg.leaderboardSize)
    var list = this.questions.list()
    var pool = this.eligiblePool()
    var eligibleIds = {}
    pool.list.forEach(function (q) { eligibleIds[q.id] = true })
    var roundUsed = Object.keys(this.pickedThisRound).filter(function (id) { return eligibleIds[id] }).length
    var correctIds = Object.keys(this.correctUserIds)
    var online = Object.keys(this.onlineUsers)
      .map(function (k) { return self.onlineUsers[k] })
      .sort(function (a, b) { return b.lastActiveAt - a.lastActiveAt })

    return {
      phase: this.phase,
      config: cfg,
      currentQuestion: this.currentQuestion,
      revealedClueCount: this.revealedClueCount,
      hintVisible: this.hintVisible,
      remainingSeconds: this.remainingSeconds,
      paused: this.paused,
      correctUserIds: correctIds,
      recentGuesses: this.recentGuesses.slice(0, 100),
      recentDanmaku: this.recentDanmaku,
      onlineUsers: online,
      winNotices: this.winNotices.slice(),
      winSeq: this.winSeq,
      leaderboard: board,
      questionCount: list.length,
      drawTotal: pool.list.length,
      drawFallback: pool.fallback,
      roundIndex: this.roundIndex,
      roundUsed: roundUsed,
      roundRemaining: Math.max(0, pool.list.length - roundUsed),
      connection: Object.assign({}, this.connection)
    }
  }

  GameEngine.prototype.setConnection = function (patch) {
    this.connection = Object.assign({}, this.connection, patch)
    this.emitState()
  }

  // ---------- 题目控制 ----------

  GameEngine.prototype.setCurrentQuestion = function (id) {
    var q = this.questions.get(id)
    if (!q) return false
    if (this.currentQuestion && this.currentQuestion.id === q.id) this.rollbackQuestionAwards()
    else this.awardSnapshots = {}
    this.stopTimers()
    this.currentQuestion = q
    this.pickedThisRound[q.id] = true
    this.lastPickedId = q.id
    this.revealedClueCount = q.clues.length > 0 ? 1 : 0
    this.hintVisible = false
    this.correctUserIds = {}
    this.recentGuesses = []
    this.recentDanmaku = []
    this.winNotices = []
    var total = this.cfg().countdownSeconds
    this.roundTotalSeconds = total
    this.remainingSeconds = total
    this.phase = 'countdown'
    this.paused = false
    this.endsAt = Date.now() + this.remainingSeconds * 1000
    this.startTick()
    this.emitState()
    return true
  }

  GameEngine.prototype.pickRandomQuestion = function () {
    var all = this.questions.list()
    var eligible = this.eligiblePool().list
    if (eligible.length === 0) return null
    var allIds = {}
    all.forEach(function (q) { allIds[q.id] = true })
    var self = this
    Object.keys(this.pickedThisRound).forEach(function (id) {
      if (!allIds[id]) delete self.pickedThisRound[id]
    })

    var pool = eligible.filter(function (q) { return !self.pickedThisRound[q.id] })
    if (pool.length === 0) {
      this.roundIndex += 1
      this.pickedThisRound = {}
      pool = eligible.slice()
    }
    if (pool.length > 1 && this.lastPickedId) {
      var withoutLast = pool.filter(function (q) { return q.id !== self.lastPickedId })
      if (withoutLast.length > 0) pool = withoutLast
    }

    var q = pool[Math.floor(Math.random() * pool.length)]
    this.setCurrentQuestion(q.id)
    return q
  }

  GameEngine.prototype.startCountdown = function () {
    if (!this.currentQuestion) return
    this.stopTimers()
    if (Object.keys(this.awardSnapshots).length > 0) this.rollbackQuestionAwards()
    if (this.phase === 'reveal' || this.phase === 'ended') {
      this.correctUserIds = {}
      this.winNotices = []
    }
    this.revealedClueCount = this.currentQuestion.clues.length > 0 ? 1 : 0
    this.hintVisible = false
    this.recentGuesses = []
    this.recentDanmaku = []
    var total = this.cfg().countdownSeconds
    this.roundTotalSeconds = total
    this.remainingSeconds = total
    this.endsAt = Date.now() + this.remainingSeconds * 1000
    this.phase = 'countdown'
    this.paused = false
    this.startTick()
    this.emitState()
  }

  GameEngine.prototype.pauseCountdown = function () {
    if (this.phase !== 'countdown') return
    this.paused = !this.paused
    var self = this
    if (this.paused) {
      if (this.tickTimer) clearInterval(this.tickTimer)
      this.tickTimer = null
    } else {
      this.endsAt = Date.now() + this.remainingSeconds * 1000
      this.startTick()
    }
    this.emitState()
  }

  GameEngine.prototype.revealNextClue = function () {
    if (!this.currentQuestion) return
    if (this.revealedClueCount < this.currentQuestion.clues.length) {
      this.revealedClueCount += 1
      this.emitState()
    }
  }

  GameEngine.prototype.revealHint = function () {
    if (!this.currentQuestion) return
    if (!this.hintVisible) { this.hintVisible = true; this.emitState() }
  }

  GameEngine.prototype.resetRound = function () {
    this.stopTimers()
    this.awardSnapshots = {}
    this.phase = 'idle'
    this.currentQuestion = null
    this.revealedClueCount = 0
    this.hintVisible = false
    this.remainingSeconds = 0
    this.paused = false
    this.correctUserIds = {}
    this.recentGuesses = []
    this.recentDanmaku = []
    this.winNotices = []
    this.emitState()
  }

  GameEngine.prototype.resetSession = function () {
    this.resetRound()
    this.leaderboard = {}
    this.dedup = {}
    this.onlineUsers = {}
    this.pickedThisRound = {}
    this.roundIndex = 1
    this.lastPickedId = null
    this.awardSnapshots = {}
    this.emitState()
  }

  GameEngine.prototype.updateConfig = function (patch) {
    this.configStore.update(patch)
    this.emitState()
  }

  // ---------- 弹幕判定 ----------

  GameEngine.prototype.handleDanmaku = function (msg) {
    var content = String(msg.content || '').trim()
    var normalized = normalizeKey(content)
    var userId = msg.user.userId
    var now = msg.timestamp || Date.now()

    this.touchOnlineUser(userId, msg.user.nickname, now)

    var dedupKey = userId + '|' + normalized
    var last = this.dedup[dedupKey]
    if (last && now - last.at < 3000) {
      return this.log(msg, content, normalized, false, false, 'duplicate-danmaku')
    }
    this.dedup[dedupKey] = { at: now }
    if (Object.keys(this.dedup).length > 2000) this.pruneDedup(now)

    if (this.phase !== 'countdown' || !this.currentQuestion) {
      return this.log(msg, content, normalized, false, false, 'not-in-countdown')
    }

    var candidates = [this.currentQuestion.answer].concat(this.currentQuestion.aliases || [])
    var correct = matchAnswer(content, candidates)
    if (!correct) return this.log(msg, content, normalized, false, false, null)

    if (this.correctUserIds[userId]) {
      return this.log(msg, content, normalized, true, false, 'duplicate-user')
    }
    this.correctUserIds[userId] = true
    this.award(userId, msg.user.nickname, now)

    var isFirst = this.winNotices.length === 0
    this.winNotices.push({ userId: userId, nickname: msg.user.nickname, timestamp: now, isFirst: isFirst })
    if (isFirst) this.winSeq += 1
    var rec = this.log(msg, content, normalized, true, true, null)
    if (isFirst) this.enterReveal()
    return rec
  }

  GameEngine.prototype.award = function (userId, nickname, at) {
    var existing = this.leaderboard[userId]
    if (!this.awardSnapshots[userId]) {
      this.awardSnapshots[userId] = existing ? Object.assign({}, existing) : null
    }
    var cur = existing || { userId: userId, nickname: nickname, score: 0, correctCount: 0, lastCorrectAt: at }
    cur.nickname = nickname
    cur.score += 10
    cur.correctCount += 1
    cur.lastCorrectAt = at
    this.leaderboard[userId] = cur
  }

  GameEngine.prototype.rollbackQuestionAwards = function () {
    var self = this
    var keys = Object.keys(this.awardSnapshots)
    if (keys.length === 0) return
    keys.forEach(function (userId) {
      var snap = self.awardSnapshots[userId]
      if (snap) self.leaderboard[userId] = snap
      else delete self.leaderboard[userId]
    })
    this.awardSnapshots = {}
  }

  GameEngine.prototype.log = function (msg, raw, normalized, correct, counted, reason) {
    var rec = {
      id: uid(),
      userId: msg.user.userId,
      nickname: msg.user.nickname,
      questionId: this.currentQuestion ? this.currentQuestion.id : '',
      rawContent: raw,
      normalizedContent: normalized,
      correct: correct,
      counted: counted,
      reason: reason || undefined,
      timestamp: msg.timestamp || Date.now()
    }
    this.recentGuesses.unshift(rec)
    if (this.recentGuesses.length > 100) this.recentGuesses.length = 100

    this.recentDanmaku.push({
      id: rec.id, userId: rec.userId, nickname: rec.nickname,
      content: raw, correct: correct, counted: counted, timestamp: rec.timestamp
    })
    if (this.recentDanmaku.length > 40) this.recentDanmaku.splice(0, this.recentDanmaku.length - 40)

    this.emitState()
    return rec
  }

  GameEngine.prototype.touchOnlineUser = function (userId, nickname, at) {
    var cur = this.onlineUsers[userId]
    if (cur) { cur.nickname = nickname; cur.lastActiveAt = at }
    else this.onlineUsers[userId] = { userId: userId, nickname: nickname, lastActiveAt: at }
  }

  GameEngine.prototype.pruneOnlineUsers = function () {
    var cutoff = Date.now() - 2 * 60 * 1000
    var self = this
    var changed = false
    Object.keys(this.onlineUsers).forEach(function (id) {
      if (self.onlineUsers[id].lastActiveAt < cutoff) { delete self.onlineUsers[id]; changed = true }
    })
    if (changed) this.emitState()
  }

  GameEngine.prototype.enterReveal = function () {
    var self = this
    this.stopTimers()
    this.phase = 'reveal'
    this.revealTimer = setTimeout(function () {
      self.pickRandomQuestion()
    }, Math.max(1, this.cfg().revealSeconds) * 1000)
    this.emitState()
  }

  GameEngine.prototype.startTick = function () {
    var self = this
    var tick = function () {
      if (self.phase !== 'countdown' || self.paused) return
      var left = Math.max(0, Math.ceil((self.endsAt - Date.now()) / 1000))
      if (left !== self.remainingSeconds) {
        self.remainingSeconds = left
        self.emitState()
      }

      var cfg = self.cfg()
      var total = self.roundTotalSeconds || cfg.countdownSeconds
      var elapsed = total - left

      // 线索自动公布：开局第 1 条，之后每 clueIntervalSeconds 秒一条（用开局锁定的 total）
      if (self.currentQuestion) {
        var clueTotal = self.currentQuestion.clues.length
        var expected = Math.min(clueTotal, 1 + Math.floor(elapsed / Math.max(1, cfg.clueIntervalSeconds)))
        if (expected > self.revealedClueCount) {
          self.revealedClueCount = expected
          self.emitState()
        }
        // 提示词自动显示：倒计时走到后 30%（线索大多已公布）时给出 hint
        if (!self.hintVisible && self.currentQuestion.hint && total > 0 && elapsed >= total * 0.7) {
          self.hintVisible = true
          self.emitState()
        }
      }

      if (left <= 0) {
        self.stopTimers()
        self.phase = 'reveal'
        self.revealTimer = setTimeout(function () {
          self.pickRandomQuestion()
        }, Math.max(1, cfg.revealSeconds) * 1000)
        self.emitState()
      }
    }
    this.tickTimer = setInterval(tick, 250)
  }

  GameEngine.prototype.stopTimers = function () {
    if (this.tickTimer) { clearInterval(this.tickTimer); this.tickTimer = null }
    if (this.revealTimer) { clearTimeout(this.revealTimer); this.revealTimer = null }
  }

  GameEngine.prototype.pruneDedup = function (now) {
    var self = this
    Object.keys(this.dedup).forEach(function (k) {
      if (now - self.dedup[k].at > 5000) delete self.dedup[k]
    })
  }

  function compareEntries(a, b) {
    if (b.score !== a.score) return b.score - a.score
    if (b.correctCount !== a.correctCount) return b.correctCount - a.correctCount
    return a.lastCorrectAt - b.lastCorrectAt
  }

  // ---------------- 音效（Web Audio 实时合成，与参考版一致） ----------------

  var audioCtx = null
  function getCtx() {
    if (audioCtx) return audioCtx
    var Ctor = global.AudioContext || global.webkitAudioContext
    if (!Ctor) return null
    try { audioCtx = new Ctor() } catch (e) { return null }
    return audioCtx
  }
  function unlockAudio() {
    var c = getCtx()
    if (c && c.state === 'suspended') c.resume().catch(function () {})
  }
  function bell(c, dest, freq, start, duration, peak) {
    var env = c.createGain()
    env.gain.setValueAtTime(0.0001, start)
    env.gain.exponentialRampToValueAtTime(peak, start + 0.012)
    env.gain.exponentialRampToValueAtTime(0.0001, start + duration)
    env.connect(dest)
    var o1 = c.createOscillator()
    o1.type = 'triangle'; o1.frequency.setValueAtTime(freq, start)
    var g1 = c.createGain(); g1.gain.value = 0.75
    o1.connect(g1); g1.connect(env); o1.start(start); o1.stop(start + duration + 0.05)
    var o2 = c.createOscillator()
    o2.type = 'sine'; o2.frequency.setValueAtTime(freq * 2, start)
    var g2 = c.createGain(); g2.gain.value = 0.32
    g2.gain.exponentialRampToValueAtTime(0.0001, start + duration * 0.6)
    o2.connect(g2); g2.connect(env); o2.start(start); o2.stop(start + duration + 0.05)
  }
  function playWinSound() {
    var c = getCtx()
    if (!c) return
    if (c.state === 'suspended') c.resume().catch(function () {})
    var t0 = c.currentTime + 0.03
    var master = c.createGain(); master.gain.value = 0.9; master.connect(c.destination)
    var notes = [523.25, 659.25, 783.99, 1046.5]
    notes.forEach(function (freq, i) {
      var at = t0 + i * 0.085
      bell(c, master, freq, at, i === notes.length - 1 ? 1.15 : 0.42, 0.2)
    })
    bell(c, master, 1318.51, t0 + 0.255, 0.95, 0.12)
    bell(c, master, 1567.98, t0 + 0.255, 0.85, 0.08)
  }

  // ---------------- 导出 ----------------

  global.IdiomEngine = {
    normalizeKey: normalizeKey,
    matchAnswer: matchAnswer,
    uid: uid,
    DEFAULT_CONFIG: DEFAULT_CONFIG,
    GameEngine: GameEngine,
    MemoryQuestionStore: MemoryQuestionStore,
    MemoryConfigStore: MemoryConfigStore,
    unlockAudio: unlockAudio,
    playWinSound: playWinSound
  }
})(window)
