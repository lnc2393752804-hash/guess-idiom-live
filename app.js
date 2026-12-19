/**
 * 猜成语网页小游戏 · 交互接线
 * ------------------------------------------------------------
 * 连接引擎与两个视角（大屏 / 控制台）的渲染，实现：
 *   - 答案输入框 → 以观众身份注入弹幕 → 判定 → 正误反馈（toast + 大屏高亮 + 音效）
 *   - 参考版工具栏：随机开局、自动弹幕、注入正确答案、注入干扰弹幕
 *   - 大屏三栏、环形倒计时、揭晓浮层、待机页
 *   - 控制台：控场、配置、判定日志、题库表
 * DOM 结构与 class 对齐 guess-player-app 的 display/App.tsx 与 host/App.tsx。
 */
(function () {
  'use strict'

  var E = window.IdiomEngine
  var questions = window.IDIOM_QUESTIONS || []

  var qStore = new E.MemoryQuestionStore(questions)
  var cStore = new E.MemoryConfigStore()
  var engine = new E.GameEngine(qStore, cStore)
  engine.setConnection({ mode: 'mock', status: 'connected', message: '网页体验 · 模拟弹幕' })

  // 直播弹幕适配器（按需连接；未连接时保持模拟模式）
  var liveAdapter = null
  var liveMode = false

  var VIEWERS = ['成语达人', '看直播的小李', '墨客', '夜读者', '诗词爱好者', '一棵树', '路过的猫', '天天向上']
  var NOISE = ['这题简单', '哈哈哈', '不知道', '是画蛇添足吗', '太快了', '给点提示', '我来试试']

  var displayRoot = document.getElementById('display-root')
  var hostRoot = document.getElementById('host-root')
  var toastEl = document.getElementById('toast')
  var answerInput = document.getElementById('answer-input')
  var autofeedEl = document.getElementById('autofeed')

  var currentView = 'display'
  var hostTab = 'play'
  var toastTimer = null
  var lastWinSeq = 0
  var lastQuestionId = null

  // ---------------- 工具 ----------------
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    })
  }
  function pad(n) { return String(n).padStart(2, '0') }
  function formatTimer(s) { s = Math.max(0, s | 0); return pad(Math.floor(s / 60)) + ':' + pad(s % 60) }
  function clock(sec) { return sec >= 60 ? Math.floor(sec / 60) + ' 分 ' + (sec % 60) + ' 秒' : sec + ' 秒' }
  function hueOf(name) {
    var h = 0
    for (var i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360
    return h
  }
  function relativeTime(ts) {
    var d = Math.max(0, Date.now() - ts)
    if (d < 5000) return '刚刚'
    if (d < 60000) return Math.floor(d / 1000) + ' 秒前'
    if (d < 3600000) return Math.floor(d / 60000) + ' 分前'
    return Math.floor(d / 3600000) + ' 小时前'
  }
  function timeStr(ts) {
    var d = new Date(ts)
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds())
  }
  function toast(msg, kind) {
    toastEl.textContent = msg
    toastEl.className = 'toast show' + (kind ? ' ' + kind : '')
    if (toastTimer) clearTimeout(toastTimer)
    toastTimer = setTimeout(function () { toastEl.className = 'toast' }, 2200)
  }
  function rand(arr) { return arr[Math.floor(Math.random() * arr.length)] }

  // ---------------- 连接状态显示 ----------------
  function connPillText(s) {
    var c = s.connection || {}
    if (c.mode === 'live') {
      if (c.status === 'connected') return '直播弹幕 · 已连接'
      if (c.status === 'waiting-live') return '直播弹幕 · 等待开播'
      if (c.status === 'connecting') return '直播弹幕 · 连接中'
      if (c.status === 'reconnecting') return '直播弹幕 · 重连中'
      if (c.status === 'error') return '直播弹幕 · 未连接'
      return '直播弹幕'
    }
    return '模拟弹幕'
  }
  function connPillClass(s) {
    var c = s.connection || {}
    if (c.mode === 'live' && c.status === 'connected') return 'conn-connected'
    if (c.mode === 'live' && (c.status === 'waiting-live' || c.status === 'connecting' || c.status === 'reconnecting')) return 'conn-waiting'
    if (c.mode === 'live' && c.status === 'error') return 'conn-error'
    return 'conn-connected'
  }

  // ---------------- SVG 图标（内联，避免外部依赖） ----------------
  function icon(name, size) {
    var s = size || 18
    var common = 'width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"'
    var paths = {
      list: '<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><circle cx="3.5" cy="6" r="1"/><circle cx="3.5" cy="12" r="1"/><circle cx="3.5" cy="18" r="1"/>',
      chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
      users: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
      user: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
      trophy: '<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/>',
      crown: '<polygon points="2 18 2 6 7 10 12 3 17 10 22 6 22 18 2 18"/>',
      check: '<polyline points="20 6 9 17 4 12"/>',
      lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
      clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
      bolt: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
      radio: '<circle cx="12" cy="12" r="2"/><path d="M16.24 7.76a6 6 0 0 1 0 8.48"/><path d="M7.76 16.24a6 6 0 0 1 0-8.48"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/><path d="M4.93 19.07a10 10 0 0 1 0-14.14"/>',
      shuffle: '<polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/>'
    }
    return '<svg ' + common + '>' + (paths[name] || '') + '</svg>'
  }

  var RING_C = 2 * Math.PI * 86

  // ---------------- 大屏渲染 ----------------
  function renderDisplay(s) {
    var q = s.currentQuestion
    var revealed = q ? q.clues.slice(0, s.revealedClueCount) : []
    var total = q ? q.clues.length : 0
    var drawTotal = s.drawTotal || s.questionCount
    var progressPct = drawTotal > 0 ? Math.min(100, Math.round(s.roundUsed / drawTotal * 100)) : 0
    var clockText = new Date().toLocaleTimeString('zh-CN', { hour12: false })

    var phaseText = s.phase === 'idle' ? '等待开局'
      : s.phase === 'countdown' ? (s.paused ? '已暂停' : '抢答进行中')
      : s.phase === 'reveal' ? '答案揭晓' : '本场结束'

    var html = ''
    html += '<svg class="pitch-art" viewBox="0 0 1920 1080" preserveAspectRatio="xMidYMid slice" aria-hidden="true">'
    html += '<rect x="70" y="60" width="1780" height="960" rx="2"/><line x1="960" y1="60" x2="960" y2="1020"/><circle cx="960" cy="540" r="170"/><circle cx="960" cy="540" r="4" class="fill"/>'
    html += '<rect x="70" y="330" width="230" height="420"/><rect x="70" y="430" width="86" height="220"/><rect x="1620" y="330" width="230" height="420"/><rect x="1764" y="430" width="86" height="220"/></svg>'
    html += '<div class="bg-stripes"></div><div class="bg-vignette"></div>'

    // 顶部信息条
    html += '<header class="topbar">'
    html += '<div class="brand"><div class="brand-mark">成</div><div class="brand-text">'
    html += '<div class="brand-name">猜成语<span>直播互动竞猜</span></div>'
    html += '<div class="brand-en">GUESS THE IDIOM · LIVE QUIZ</div></div></div>'
    html += '<div class="topstats">'
    html += '<div class="stat"><span class="stat-k">ROUND · 轮次</span><span class="stat-v num">第 ' + pad(Math.max(1, s.roundIndex)) + ' 轮</span></div>'
    html += '<div class="stat stat-progress"><span class="stat-k">本轮进度</span><span class="stat-v num">' + s.roundUsed + '<i> / ' + drawTotal + '</i></span><div class="stat-bar"><i style="width:' + progressPct + '%"></i></div></div>'
    html += '<div class="stat"><span class="stat-k">本轮剩余</span><span class="stat-v num">' + s.roundRemaining + '<i> 题不重复</i></span></div>'
    html += '<div class="stat"><span class="stat-k">' + icon('users', 13) + ' 在线观众</span><span class="stat-v num">' + s.onlineUsers.length + '</span></div>'
    html += '</div>'
    html += '<div class="topright">'
    html += '<div class="conn-pill ' + connPillClass(s) + '"><span class="dot"></span>' + connPillText(s) + '</div>'
    html += '<div class="phase-pill phase-' + s.phase + '"><span class="dot"></span>' + phaseText + '</div>'
    html += '<div class="clock num">' + clockText + '</div></div></header>'

    if (!q) {
      // 待机页
      html += '<main class="standby"><div class="standby-art"><div class="brand-mark" style="width:120px;height:120px;border-radius:32px;font-size:60px;margin:auto">成</div></div>'
      html += '<div class="standby-kicker">STANDING BY</div><h1>等待开局</h1>'
      html += '<p>题库共 <b class="num">' + s.questionCount + '</b> 题 · 当前可抽 <b class="num">' + drawTotal + '</b> 题 · 每轮不重复 · 首位猜中 +10 分</p>'
      html += '<div class="standby-pills"><span>' + icon('trophy', 16) + ' 第 ' + Math.max(1, s.roundIndex) + ' 轮</span>'
      html += '<span>' + icon('users', 16) + ' 在线 ' + s.onlineUsers.length + '</span>'
      html += '<span>' + icon('radio', 16) + ' ' + connPillText(s) + '</span></div></main>'
    } else {
      html += '<main class="stage">'
      // 左：线索
      html += '<section class="left"><div class="hero"><div class="hero-kicker"><span class="k-line"></span>ROUND ' + pad(Math.max(1, s.roundIndex)) + ' · 本轮第 ' + Math.max(1, s.roundUsed) + ' 题</div>'
      html += '<h1 class="hero-title">猜猜这个成语<span>？</span></h1><p class="hero-sub">根据线索，在弹幕里打出成语</p></div>'
      html += '<div class="panel clues-panel"><div class="panel-head"><div class="ph-title">' + icon('list', 20) + ' 本局线索 <span class="ph-en">CLUES</span></div>'
      html += '<div class="clue-head-right"><span class="clue-ratio num">' + revealed.length + '<i> / ' + total + '</i></span>'
      var allRevealed = revealed.length >= total
      var clueText = allRevealed ? '已全部公布' : '下一条 ' + clock(Math.max(0, s.config.clueIntervalSeconds)) + ' 后'
      html += '<span class="clue-next' + (allRevealed ? ' done' : '') + '">' + icon('clock', 15) + clueText + '</span></div></div>'
      html += '<div class="clue-segs">'
      for (var ci = 0; ci < total; ci++) html += '<i class="' + (ci < revealed.length ? (ci === revealed.length - 1 ? 'on cur' : 'on') : '') + '"></i>'
      html += '</div><div class="clues">'
      for (var i = 0; i < revealed.length; i++) {
        html += '<div class="clue-card' + (i === revealed.length - 1 ? ' latest' : '') + '"><div class="clue-no num">' + pad(i + 1) + '</div><div class="clue-body">'
        html += '<div class="clue-tag">' + (i === revealed.length - 1 ? '最新线索' : '线索 ' + (i + 1)) + '</div>'
        html += '<div class="clue-text">' + esc(revealed[i]) + '</div></div></div>'
      }
      for (var li = revealed.length; li < total; li++) {
        var isNext = li === revealed.length
        html += '<div class="clue-card locked' + (isNext ? ' next' : '') + '"><div class="clue-no num">' + pad(li + 1) + '</div><div class="clue-body">'
        html += '<div class="clue-locked-line">' + icon('lock', 16) + (isNext ? '即将公布…' : '尚未公布') + '</div></div></div>'
      }
      html += '</div>'
      if (s.hintVisible && q.hint) {
        html += '<div class="hint-card" style="margin:0 20px 14px"><span class="hint-k">提示词</span><span class="hint-v">' + esc(q.hint) + '</span></div>'
      }
      html += '<div class="clue-foot">' + icon('bolt', 15) + ' 直接发送成语即可抢答 · 首位猜中 +10 分 · 同一人每题只计一次</div></div></section>'

      // 中：弹幕流
      html += '<section class="center"><div class="panel chat-panel"><div class="panel-head chat-head"><div class="ph-title">' + icon('chat', 20) + ' 观众弹幕 <span class="ph-en">LIVE CHAT</span></div>'
      html += '<div class="chat-head-right"><span class="live-tag"><i></i> LIVE</span><span class="chat-count num">' + s.recentDanmaku.length + ' 条</span></div></div>'
      html += '<div class="feed" id="feed">'
      if (s.recentDanmaku.length === 0) {
        html += '<div class="feed-empty"><div class="empty-icon">' + icon('chat', 34) + '</div><div class="empty-title">还没有观众发言</div><div class="empty-sub">弹幕出现后会实时滚动显示在这里</div></div>'
      } else {
        for (var di = 0; di < s.recentDanmaku.length; di++) {
          var d = s.recentDanmaku[di]
          var h = hueOf(d.nickname || d.userId)
          var cls = d.correct ? (d.counted ? ' correct' : ' correct-late') : ''
          html += '<div class="feed-item' + cls + '"><span class="f-avatar" style="background:hsl(' + h + ' 40% 26%);color:hsl(' + h + ' 85% 80%)">' + esc((d.nickname || '观').slice(0, 1)) + '</span>'
          html += '<span class="f-nick" style="color:hsl(' + h + ' 60% 78%)">' + esc(d.nickname) + '</span><span class="f-text">' + esc(d.content) + '</span>'
          if (d.correct) html += '<span class="f-badge">' + (d.counted ? icon('check', 14) + ' 猜中 +10' : '已猜对') + '</span>'
          html += '</div>'
        }
      }
      html += '</div><div class="chat-foot"><span class="chat-foot-main">' + icon('bolt', 15) + ' 发送成语即可抢答</span><span class="chat-foot-dim">例：一心一意 / 画蛇添足 / yxyy</span></div></div></section>'

      // 右：倒计时 / 在线 / 榜单
      html += '<aside class="right">'
      var timerCls = s.phase === 'countdown' && s.remainingSeconds <= 10 ? ' urgent' : (s.phase === 'countdown' && s.remainingSeconds <= 20 ? ' warn' : '')
      html += '<div class="panel timer-card' + timerCls + '"><div class="timer-ring"><svg viewBox="0 0 200 200">'
      html += '<circle cx="100" cy="100" r="86" class="ring-bg"/><circle cx="100" cy="100" r="86" class="ring-fg" transform="rotate(-90 100 100)" stroke-dasharray="' + RING_C + '" stroke-dashoffset="' + (RING_C * (1 - Math.min(1, Math.max(0, s.remainingSeconds / Math.max(1, s.config.countdownSeconds))))) + '"/>'
      html += '</svg><div class="timer-center"><div class="timer-num num">' + formatTimer(s.remainingSeconds) + '</div><div class="timer-cap">' + (s.paused ? '已暂停' : (s.phase === 'reveal' ? '答案揭晓' : '剩余时间')) + '</div></div></div>'
      html += '<div class="timer-side"><div class="ts-block"><div class="ts-k">TIME LEFT</div><div class="ts-v">本题总时长 <b class="num">' + clock(s.config.countdownSeconds) + '</b></div></div>'
      html += '<div class="ts-block"><div class="ts-k">CLUES</div><div class="ts-dots">'
      for (var ki = 0; ki < total; ki++) html += '<i class="' + (ki < revealed.length ? 'on' : '') + '"></i>'
      html += '<span class="num">线索 ' + revealed.length + '/' + total + '</span></div></div>'
      html += '<div class="ts-block"><div class="ts-k">CORRECT</div><div class="ts-v">本局已猜中 <b class="num">' + s.correctUserIds.length + '</b> 人</div></div></div></div>'

      html += '<div class="panel online-card"><div class="panel-head"><div class="ph-title">' + icon('users', 20) + ' 在线观众 <span class="ph-en">VIEWERS</span></div><span class="count-badge num">' + s.onlineUsers.length + '</span></div>'
      html += '<div class="online-list">'
      if (s.onlineUsers.length === 0) html += '<div class="mini-empty">' + icon('user', 26) + '<span>暂无观众发言</span></div>'
      for (var oi = 0; oi < s.onlineUsers.length; oi++) {
        var u = s.onlineUsers[oi]
        var uh = hueOf(u.nickname || u.userId)
        var hit = s.correctUserIds.indexOf(u.userId) >= 0
        html += '<div class="online-row' + (hit ? ' hit' : '') + '"><span class="o-avatar" style="background:hsl(' + uh + ' 40% 26%);color:hsl(' + uh + ' 85% 80%)">' + esc((u.nickname || '观').slice(0, 1)) + '</span>'
        html += '<span class="o-name">' + esc(u.nickname) + '</span>'
        if (hit) html += '<span class="o-hit">' + icon('check', 12) + ' 猜中</span>'
        html += '<span class="o-time num">' + relativeTime(u.lastActiveAt) + '</span><span class="o-dot"></span></div>'
      }
      html += '</div></div>'

      html += '<div class="panel board-card"><div class="panel-head"><div class="ph-title amber">' + icon('trophy', 20) + ' 实时排行榜 <span class="ph-en">RANKING</span></div><span class="count-badge amber num">TOP ' + s.config.leaderboardSize + '</span></div>'
      if (s.leaderboard.length === 0) {
        html += '<div class="mini-empty grow">' + icon('trophy', 28) + '<span>还没有人得分</span><em>首位猜中的观众 +10 分</em></div>'
      } else {
        html += '<ol class="board-list">'
        for (var bi = 0; bi < s.leaderboard.length; bi++) {
          var e = s.leaderboard[bi]
          html += '<li class="' + (bi === 0 ? 'top1' : '') + '"><span class="rk rk-' + (bi + 1) + ' num">' + pad(bi + 1) + '</span><span class="b-nick">' + esc(e.nickname) + '</span><span class="b-cnt num">猜中 ' + e.correctCount + '</span><span class="b-score num">' + e.score + '<i>分</i></span></li>'
        }
        html += '</ol>'
      }
      html += '</div></aside></main>'
    }

    // 揭晓浮层
    if (s.phase === 'reveal' && q) {
      html += '<div class="reveal-overlay"><div class="reveal-card">'
      html += '<div class="reveal-kicker"><span class="r-line"></span>答案揭晓<span class="r-en">ANSWER</span><span class="r-line"></span></div>'
      var ansSize = q.answer.length <= 4 ? 112 : (q.answer.length <= 6 ? 96 : 76)
      html += '<div class="reveal-answer" style="font-size:' + ansSize + 'px">' + esc(q.answer) + '</div>'
      if (q.pinyin) html += '<div class="reveal-pinyin">' + esc(q.pinyin) + '</div>'
      var aliasShow = q.aliases.filter(function (a) {
        return a !== q.answer && a.replace(/[^一-龥]/g, '').length > 0 && !/^[a-z]+$/.test(a)
      }).slice(0, 3)
      if (aliasShow.length) html += '<div class="reveal-alias">又称 ' + esc(aliasShow.join(' · ')) + '</div>'
      if (s.winNotices.length > 0) {
        html += '<div class="winners">'
        for (var wi = 0; wi < Math.min(5, s.winNotices.length); wi++) {
          var w = s.winNotices[wi]
          html += '<div class="winner' + (w.isFirst ? ' first' : '') + '">' + (w.isFirst ? icon('crown', 20) : icon('check', 18)) + '<span class="w-nick">' + esc(w.nickname) + '</span><span class="w-tag">' + (w.isFirst ? '首位猜中 +10' : '猜中 +10') + '</span></div>'
        }
        html += '</div>'
      } else {
        html += '<div class="no-winner">本题无人猜中 · 答案已揭晓</div>'
      }
      html += '<div class="reveal-timer"><div class="reveal-bar"><i style="animation-duration:' + Math.max(1, s.config.revealSeconds) + 's"></i></div>'
      html += '<div class="reveal-countdown">即将进入下一题 · 本轮剩余 <b class="num">' + s.roundRemaining + '</b> 题未出</div></div></div></div>'
    }

    displayRoot.innerHTML = html
    displayRoot.className = 'display-app phase-' + s.phase

    // 新弹幕自动滚动到底部
    var feed = document.getElementById('feed')
    if (feed) feed.scrollTop = feed.scrollHeight
  }

  // ---------------- 控制台渲染 ----------------
  function renderHost(s) {
    var q = s.currentQuestion
    var html = ''
    html += '<div class="host-header"><div class="host-brand"><div class="brand-mark">成</div><div><h1>猜成语直播助手</h1><div class="subtitle">主播控制台 · 网页体验版</div></div></div>'
    html += '<div class="header-right"><span class="chip chip-online">' + icon('users', 13) + ' 在线 <b>' + s.onlineUsers.length + '</b></span>'
    html += '<span class="chip chip-round">' + icon('clock', 13) + ' 第 <b>' + Math.max(1, s.roundIndex) + '</b> 轮</span></div></div>'
    html += '<nav class="tabs"><button data-hosttab="play" class="' + (hostTab === 'play' ? 'active' : '') + '">控场</button>'
    html += '<button data-hosttab="bank" class="' + (hostTab === 'bank' ? 'active' : '') + '">题库 <span class="tab-count num">' + s.questionCount + '</span></button></nav>'

    if (hostTab === 'play') {
      html += '<div class="grid-play">'
      // 倒计时面板
      html += '<section class="panel"><div class="panel-head"><div class="ph-title">' + icon('clock', 18) + ' 倒计时</div></div>'
      html += '<div class="timer-row"><div class="timer-big num">' + formatTimer(s.remainingSeconds) + '</div><div class="timer-info">'
      html += '<div><span class="rb-k">PHASE</span> ' + (s.phase === 'idle' ? '待开局' : s.phase === 'countdown' ? (s.paused ? '已暂停' : '抢答中') : '答案揭晓') + '</div>'
      html += '<div><span class="rb-k">TIME</span> 总时长 <b>' + clock(s.config.countdownSeconds) + '</b></div>'
      html += '<div><span class="rb-k">CLUES</span> 已公布 <b>' + s.revealedClueCount + '</b> 条</div></div></div>'
      html += '<div class="ctrl-buttons"><button class="hl" data-act="random">' + icon('shuffle', 14) + ' 随机开局</button>'
      html += '<button data-act="start">开始 / 重开</button><button data-act="pause">' + (s.paused ? '继续' : '暂停') + '</button>'
      html += '<button data-act="clue">揭晓下一条</button><button data-act="hint">显示提示词</button><button data-act="reset">重置本场</button></div>'
      html += '<div class="meta-inline">题库 <b>' + s.questionCount + '</b> 题 · 当前可抽 <b>' + s.drawTotal + '</b> 题 · 本轮已出 <b>' + s.roundUsed + '</b> 题' + (s.drawFallback ? ' · <span style="color:var(--amber)">筛选无匹配，已回退全部</span>' : '') + '</div></section>'

      // 当前题
      html += '<section class="panel"><div class="panel-head"><div class="ph-title">' + icon('list', 18) + ' 当前题目</div></div><div class="current-q">'
      if (q) {
        html += '<div class="q-name">' + esc(q.answer) + '</div><div class="q-aliases">别名：' + esc(q.aliases.slice(0, 6).join(' · ')) + '</div>'
        html += '<div class="q-aliases" style="margin-top:8px">提示词：' + esc(q.hint || '—') + '</div>'
      } else {
        html += '<div class="q-empty">尚未出题，点「随机开局」开始</div>'
      }
      html += '</div></section>'

      // 配置
      html += '<section class="panel"><div class="panel-head"><div class="ph-title">' + icon('bolt', 18) + ' 配置</div></div>'
      html += '<div class="config-row"><label>倒计时（秒）</label><input type="number" min="10" max="300" id="cfg-countdown" value="' + s.config.countdownSeconds + '"/></div>'
      html += '<div class="config-row"><label>线索间隔（秒）</label><input type="number" min="2" max="120" id="cfg-clue" value="' + s.config.clueIntervalSeconds + '"/></div>'
      html += '<div class="config-row"><label>公示时长（秒）</label><input type="number" min="1" max="30" id="cfg-reveal" value="' + s.config.revealSeconds + '"/></div>'
      html += '<div class="config-row"><label>难度筛选</label><select id="cfg-diff"><option value="0"' + (s.config.drawDifficulty === 0 ? ' selected' : '') + '>不限</option><option value="1"' + (s.config.drawDifficulty === 1 ? ' selected' : '') + '>简单</option><option value="2"' + (s.config.drawDifficulty === 2 ? ' selected' : '') + '>中等</option></select></div>'
      html += '<div class="config-row"><label>音效</label><span class="sound-row"><input type="checkbox" id="cfg-sound"' + (s.config.soundEnabled ? ' checked' : '') + '/> 猜中时播放提示音</span></div></section>'

      // 判定日志
      html += '<section class="panel"><div class="panel-head"><div class="ph-title">' + icon('chat', 18) + ' 判定日志</div></div><div class="log-list">'
      if (s.recentGuesses.length === 0) {
        html += '<div class="q-empty" style="padding:16px">暂无判定记录</div>'
      } else {
        for (var gi = 0; gi < Math.min(40, s.recentGuesses.length); gi++) {
          var g = s.recentGuesses[gi]
          var tag = g.counted ? '<span class="log-tag ok">猜中+10</span>' : (g.correct ? '<span class="log-tag warn">已猜对</span>' : '<span class="log-tag no">未命中</span>')
          html += '<div class="log-row"><span class="log-time num">' + timeStr(g.timestamp) + '</span><span class="log-user">' + esc(g.nickname) + '</span><span class="log-content">' + esc(g.rawContent) + '</span>' + tag + '</div>'
        }
      }
      html += '</div></section>'
      html += '</div>'
    } else {
      // 题库表
      html += '<section class="panel"><div class="panel-head"><div class="ph-title">' + icon('list', 18) + ' 题库（' + s.questionCount + ' 题）</div></div>'
      html += '<div class="q-table-wrap"><input class="search-box" id="bank-search" placeholder="搜索成语或别名…"/>'
      html += '<table class="q-table"><thead><tr><th>成语</th><th>别名 / 拼音</th><th>难度</th><th>提示词</th></tr></thead><tbody id="bank-body"></tbody></table></div></section>'
    }

    hostRoot.innerHTML = html
    renderBank(qStore.list())
  }

  function renderBank(list) {
    var body = document.getElementById('bank-body')
    if (!body) return
    var keyword = (document.getElementById('bank-search') && document.getElementById('bank-search').value || '').trim().toLowerCase()
    var filtered = keyword ? list.filter(function (q) {
      return q.answer.toLowerCase().indexOf(keyword) >= 0 || q.aliases.some(function (a) { return a.toLowerCase().indexOf(keyword) >= 0 })
    }) : list
    var show = filtered.slice(0, 200)
    var html = ''
    for (var i = 0; i < show.length; i++) {
      var q = show[i]
      html += '<tr><td class="q-name">' + esc(q.answer) + '</td><td class="q-aliases">' + esc(q.aliases.slice(0, 5).join(' · ')) + '</td>'
      html += '<td><span class="diff-pill diff-' + q.difficulty + '">' + (q.difficulty === 1 ? '简单' : q.difficulty === 2 ? '中等' : '困难') + '</span></td>'
      html += '<td class="q-aliases">' + esc(q.hint || '—') + '</td></tr>'
    }
    if (filtered.length > 200) html += '<tr><td colspan="4" class="dim" style="text-align:center">仅显示前 200 条，共 ' + filtered.length + ' 条匹配</td></tr>'
    body.innerHTML = html
  }

  // ---------------- 统一渲染 ----------------
  function render(s) {
    // 首位猜中音效：winSeq 递增时播放
    if (s.winSeq > lastWinSeq) {
      lastWinSeq = s.winSeq
      if (s.config.soundEnabled) E.playWinSound()
    }
    // 切换题目时重置揭晓条动画引用
    if (s.currentQuestion && s.currentQuestion.id !== lastQuestionId) lastQuestionId = s.currentQuestion.id

    if (currentView === 'display') renderDisplay(s)
    else renderHost(s)
  }

  engine.onChange(render)

  // ---------------- 交互：弹幕注入与判定反馈 ----------------
  function inject(content, userTag, nickname) {
    var uid = (userTag || 'me') + '-' + E.uid().slice(0, 8)
    var msg = { id: E.uid(), user: { userId: uid, nickname: nickname || '我' }, content: content, timestamp: Date.now(), source: 'mock' }
    return engine.handleDanmaku(msg)
  }

  function submitAnswer(content, nickname) {
    var st = engine.getState()
    if (st.phase !== 'countdown') {
      toast('当前不在抢答阶段，请等待题目开始', 'no')
      return
    }
    var rec = inject(content, 'me', nickname || '我')
    if (rec && rec.correct) {
      if (rec.counted) toast('答对了！首位猜中 +10 分 🎉', 'ok')
      else toast('答对了！但这题你已经计过分啦', 'ok')
    } else if (rec && rec.reason === 'duplicate-danmaku') {
      toast('发送太快了，3 秒内不重复计分', 'no')
    } else {
      toast('答错了，再想想～', 'no')
    }
  }

  document.getElementById('answer-form').addEventListener('submit', function (e) {
    e.preventDefault()
    var v = answerInput.value.trim()
    if (!v) return
    submitAnswer(v, '我')
    answerInput.value = ''
    answerInput.focus()
  })

  document.getElementById('btn-correct').addEventListener('click', function () {
    var st = engine.getState()
    var q = st.currentQuestion || qStore.list()[Math.floor(Math.random() * qStore.list().length)]
    if (!q) return
    submitAnswer(q.answer, rand(VIEWERS))
  })

  document.getElementById('btn-noise').addEventListener('click', function () {
    var st = engine.getState()
    if (st.phase !== 'countdown') { toast('当前不在抢答阶段', 'no'); return }
    var text = rand(NOISE)
    inject(text, 'noise', rand(VIEWERS))
    toast('已注入干扰弹幕：' + text)
  })

  document.getElementById('btn-random').addEventListener('click', function () {
    engine.pickRandomQuestion()
    setView('display')
    toast('已随机抽题并开局', 'ok')
  })

  // 自动弹幕
  var autoTimer = null
  autofeedEl.addEventListener('change', function () {
    if (autofeedEl.checked) {
      autoTimer = setInterval(function () {
        var st = engine.getState()
        if (st.phase !== 'countdown' || !st.currentQuestion) return
        var q = st.currentQuestion
        var pool = [q.answer].concat(q.aliases.slice(0, 2), NOISE)
        inject(rand(pool), 'auto-' + rand(VIEWERS), rand(VIEWERS))
      }, 2200)
      toast('自动弹幕已开启', 'ok')
    } else {
      if (autoTimer) clearInterval(autoTimer)
      autoTimer = null
      toast('自动弹幕已关闭')
    }
  })

  // ---------------- 直播弹幕接入 ----------------
  var liveBar = document.getElementById('live-bar')
  var liveStatusEl = document.getElementById('live-status')
  var btnLive = document.getElementById('btn-live')
  var btnConnect = document.getElementById('btn-live-connect')
  var btnDisconnect = document.getElementById('btn-live-disconnect')

  function setLiveStatus(patch) {
    var text = patch.message || ''
    liveStatusEl.textContent = text
    liveStatusEl.className = 'live-status' +
      (patch.status === 'connected' ? ' live-ok' : (patch.status === 'error' ? ' live-err' : ''))
    // 引擎连接态同步（驱动大屏状态胶囊）
    engine.setConnection({
      mode: liveMode ? 'live' : 'mock',
      status: patch.status,
      message: text
    })
  }

  function ensureAdapter() {
    if (liveAdapter) return liveAdapter
    liveAdapter = new window.LiveDanmakuAdapter({
      onStatus: setLiveStatus,
      onDanmaku: function (msg) {
        // 真实弹幕直接喂给引擎；source=live，判定规则与模拟完全一致
        engine.handleDanmaku(msg)
      }
    })
    return liveAdapter
  }

  btnLive.addEventListener('click', function () {
    liveBar.hidden = !liveBar.hidden
    btnLive.classList.toggle('live-on', !liveBar.hidden)
  })

  btnConnect.addEventListener('click', function () {
    var room = document.getElementById('live-room').value.trim()
    var port = Number(document.getElementById('live-port').value) || 1088
    var cookie = document.getElementById('live-cookie').value.trim()
    if (!room) {
      setLiveStatus({ status: 'error', message: '请先填写直播间号（web_rid）' })
      return
    }
    liveMode = true
    // 连接直播时关闭模拟弹幕，避免两种来源混在一起
    if (autofeedEl.checked) {
      autofeedEl.checked = false
      if (autoTimer) clearInterval(autoTimer)
      autoTimer = null
    }
    ensureAdapter().connect({ roomId: room, port: port, cookie: cookie })
    btnConnect.disabled = true
    btnDisconnect.disabled = false
    setView('display')
  })

  btnDisconnect.addEventListener('click', function () {
    if (liveAdapter) liveAdapter.disconnect()
    liveMode = false
    engine.setConnection({ mode: 'mock', status: 'connected', message: '网页体验 · 模拟弹幕' })
    btnConnect.disabled = false
    btnDisconnect.disabled = true
  })

  // ---------------- 视角切换 ----------------
  function setView(view) {
    currentView = view
    var d = document.getElementById('view-display')
    var h = document.getElementById('view-host')
    var td = document.getElementById('tab-display')
    var th = document.getElementById('tab-host')
    if (view === 'display') {
      d.hidden = false; h.hidden = true
      td.classList.add('active'); th.classList.remove('active')
      updateScale()
      render(engine.getState())
    } else {
      d.hidden = true; h.hidden = false
      th.classList.add('active'); td.classList.remove('active')
      render(engine.getState())
    }
  }
  document.getElementById('tab-display').addEventListener('click', function () { setView('display') })
  document.getElementById('tab-host').addEventListener('click', function () { setView('host') })

  // 控制台 tab 切换（事件委托）
  hostRoot.addEventListener('click', function (e) {
    var tabBtn = e.target.closest('[data-hosttab]')
    if (tabBtn) { hostTab = tabBtn.getAttribute('data-hosttab'); render(engine.getState()); return }
    var actBtn = e.target.closest('[data-act]')
    if (actBtn) {
      var act = actBtn.getAttribute('data-act')
      if (act === 'random') { engine.pickRandomQuestion(); toast('已随机抽题', 'ok') }
      else if (act === 'start') engine.startCountdown()
      else if (act === 'pause') engine.pauseCountdown()
      else if (act === 'clue') engine.revealNextClue()
      else if (act === 'hint') engine.revealHint()
      else if (act === 'reset') {
        if (window.confirm('确定重置本场？将清空排行榜与当前题目，不可恢复。')) engine.resetSession()
      }
      return
    }
  })
  // 配置变更（事件委托）
  hostRoot.addEventListener('change', function (e) {
    var t = e.target
    if (t.id === 'cfg-diff') engine.updateConfig({ drawDifficulty: Number(t.value) })
    else if (t.id === 'cfg-sound') engine.updateConfig({ soundEnabled: t.checked })
    else if (t.id === 'cfg-countdown') engine.updateConfig({ countdownSeconds: Math.max(10, Math.min(300, Number(t.value) || 60)) })
    else if (t.id === 'cfg-clue') engine.updateConfig({ clueIntervalSeconds: Math.max(2, Math.min(120, Number(t.value) || 15)) })
    else if (t.id === 'cfg-reveal') engine.updateConfig({ revealSeconds: Math.max(1, Math.min(30, Number(t.value) || 3)) })
  })
  hostRoot.addEventListener('input', function (e) {
    if (e.target.id === 'bank-search') renderBank(qStore.list())
  })

  // ---------------- 大屏缩放 ----------------
  function updateScale() {
    var frame = document.querySelector('.display-frame')
    if (!frame) return
    var scale = Math.min(frame.clientWidth / 1920, frame.clientHeight / 1080)
    document.querySelector('.display-inner').style.setProperty('--display-scale', String(scale))
  }
  window.addEventListener('resize', updateScale)

  // 首次点击/按键解锁音频（浏览器自动播放策略）
  function unlock() { E.unlockAudio() }
  window.addEventListener('pointerdown', unlock)
  window.addEventListener('keydown', unlock)

  // ---------------- 启动 ----------------
  updateScale()
  render(engine.getState())
  // 时钟每秒刷新（仅在大屏视角）
  setInterval(function () {
    if (currentView === 'display' && engine.getState().currentQuestion) renderDisplay(engine.getState())
  }, 1000)

  // 暴露给测试用
  window.__idiomGame = { engine: engine, qStore: qStore, inject: inject, submitAnswer: submitAnswer, setView: setView }
})()
