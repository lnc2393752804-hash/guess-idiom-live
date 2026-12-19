/**
 * 猜成语网页小游戏 · 抖音直播弹幕适配器
 * ------------------------------------------------------------
 * 浏览器原生 WebSocket 连接 douyinLive 侧车暴露的本地服务：
 *   ws://127.0.0.1:<port>/ws/<web_rid>?cookie_b64=<BASE64URL>
 *
 * 侧车来自 github.com/jwwsjlm/douyinLive，需用户自行启动（默认端口 1088）。
 * 本文件移植了 guess-idiom-app/src/main/adapters/douyin-adapter.ts 的
 * parseChat 规则，确保礼物/点赞/系统消息/纯表情不会被误判为答案。
 *
 * WebSocket 不受浏览器 CORS 限制，因此 file:// 页面可直连本地回环地址。
 */
(function (global) {
  'use strict'

  var DEFAULT_PORT = 1088

  // ---------- 工具 ----------
  function uid() {
    if (global.crypto && typeof global.crypto.randomUUID === 'function') {
      return global.crypto.randomUUID()
    }
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
  }

  /** UTF-8 字符串 → base64url（侧车 cookie_b64 参数要求） */
  function base64url(str) {
    var bytes = new TextEncoder().encode(str)
    var bin = ''
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  }

  /** 清洗展示用昵称：去零宽字符/方向控制符，空则回退「观众」 */
  function cleanDisplayName(raw) {
    var cleaned = String(raw == null ? '' : raw)
      .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    return cleaned || '观众'
  }

  /**
   * 解析侧车帧为弹幕消息；非弹幕返回 null。
   * 与 Electron 版 parseChat 逐条对齐。
   */
  function parseChat(input) {
    var obj = input
    if (obj.data && typeof obj.data === 'object') {
      var nested = obj.data
      if (nested.content || nested.text || nested.user || nested.user_info) obj = nested
    }

    var typeText = [obj.type, obj.method, obj.msg_type, obj.msgType, obj.event]
      .filter(Boolean)
      .map(String)
      .join(' ')

    // 明确排除非弹幕消息，避免礼物名/点赞数被当成答案
    if (/gift|like|member|social|room|control|system|fansclub|rank/i.test(typeText)) return null

    var isChat =
      /chat|danmaku|comment|弹幕/i.test(typeText) || obj.type === 'chat' || obj.msg_type === 1

    var content = obj.content != null ? obj.content
      : obj.text != null ? obj.text
      : obj.message != null ? obj.message
      : obj.msg != null ? obj.msg
      : obj.comment != null ? obj.comment
      : obj.danmaku

    if (content && typeof content === 'object') {
      content = content.text != null ? content.text : (content.content != null ? content.content : '')
    }
    if (typeof content === 'string' && content.trim().charAt(0) === '{') {
      try {
        var parsed = JSON.parse(content)
        content = parsed.text != null ? parsed.text : (parsed.content != null ? parsed.content : content)
      } catch (e) { /* keep original */ }
    }
    var text = typeof content === 'string' ? content.trim() : ''
    if (!text || text.length > 60) return null
    // 纯表情弹幕（如「[捂脸][捂脸]」「🐶」）不构成猜测
    if (!text.replace(/\[[^\]]{1,12}\]/gu, '').replace(/[\p{Extended_Pictographic}\s]/gu, '')) return null

    var userObj = obj.user || obj.user_info || obj.from_user || obj.author ||
      (obj.data && typeof obj.data === 'object' ? obj.data.user : undefined)

    var rawNickname = String(
      (userObj && (userObj.nickname || userObj.nickName || userObj.name ||
        userObj.display_name || userObj.user_name)) ||
      obj.nickname || obj.user_name || ''
    )
    var nickname = cleanDisplayName(rawNickname)
    var userId = String(
      (userObj && (userObj.id || userObj.userId || userObj.user_id ||
        userObj.unique_id || userObj.sec_uid)) ||
      obj.user_id || obj.userId || nickname
    )

    if (!isChat) {
      var hasGiftField = obj.gift !== undefined || obj.gift_id !== undefined || obj.giftId !== undefined
      var typeTextEmpty = !obj.type && !obj.method && !obj.msg_type && !obj.msgType && !obj.event
      if (!(typeTextEmpty && text && userObj && !hasGiftField)) return null
    }

    var timestamp = Number(obj.timestamp != null ? obj.timestamp
      : obj.create_time != null ? obj.create_time
      : obj.createTime != null ? obj.createTime : Date.now())
    if (!isFinite(timestamp)) timestamp = Date.now()
    if (timestamp > 0 && timestamp < 1000000000000) timestamp *= 1000

    var common = obj.common && typeof obj.common === 'object' ? obj.common : undefined
    var rawId = obj.id || obj.msg_id || obj.msgId ||
      (common && (common.msgId || common.msg_id)) || uid()

    var followInfo = userObj && (userObj.followInfo || userObj.follow_info)
    var rawFollow = followInfo && (followInfo.followStatus != null
      ? followInfo.followStatus : followInfo.follow_status)
    var followStatus = null
    if (rawFollow !== undefined && rawFollow !== null && rawFollow !== '') {
      var n = Number(rawFollow)
      if (isFinite(n)) followStatus = n
    }

    return {
      id: String(rawId),
      user: { userId: userId, nickname: nickname, followStatus: followStatus },
      content: text,
      timestamp: timestamp,
      source: 'live'
    }
  }

  // ---------- 适配器 ----------
  /**
   * @param {object} opts
   *   onStatus: (status) => void   // {status, message, error?}
   *   onDanmaku: (msg) => void     // 解析后的弹幕
   */
  function LiveDanmakuAdapter(opts) {
    this.opts = opts || {}
    this.ws = null
    this.stopped = false
    this.fatalReason = null
    this.reconnectAttempt = 0
    this.reconnectTimer = null
    this.cfg = null
    this.lastMessageAt = 0
    this.watchTimer = null
  }

  LiveDanmakuAdapter.prototype._status = function (patch) {
    if (typeof this.opts.onStatus === 'function') this.opts.onStatus(patch || {})
  }

  LiveDanmakuAdapter.prototype.connect = function (cfg) {
    var self = this
    this.stopped = false
    this.fatalReason = null
    this.cfg = {
      port: Number(cfg.port) || DEFAULT_PORT,
      roomId: String(cfg.roomId || '').trim(),
      cookie: String(cfg.cookie || '').trim()
    }
    if (!this.cfg.roomId) {
      this._status({ status: 'error', message: '请先填写直播间号（web_rid）', error: '房间号为空' })
      return
    }
    this._openSocket()
  }

  LiveDanmakuAdapter.prototype._openSocket = function () {
    var self = this
    var cfg = this.cfg
    if (this.ws) {
      try { this.ws.close() } catch (e) { /* ignore */ }
      this.ws = null
    }

    var url = 'ws://127.0.0.1:' + cfg.port + '/ws/' + encodeURIComponent(cfg.roomId)
    if (cfg.cookie) url += '?cookie_b64=' + base64url(cfg.cookie)

    this._status({ status: 'connecting', message: '正在连接本地采集服务…' })

    var ws
    try {
      ws = new WebSocket(url)
    } catch (e) {
      this._status({ status: 'error', message: '连接地址无效', error: String(e && e.message || e) })
      this._scheduleReconnect()
      return
    }
    this.ws = ws

    ws.onopen = function () {
      self.reconnectAttempt = 0
      self.lastMessageAt = Date.now()
      self._status({ status: 'connected', message: '已连接直播间，等待弹幕', error: undefined })
      self._startWatch()
    }

    ws.onmessage = function (ev) {
      self.lastMessageAt = Date.now()
      self._handleRaw(String(ev.data || ''))
    }

    ws.onerror = function () {
      self._status({ status: 'error', message: '弹幕连接错误，请检查侧车是否运行', error: 'WebSocket error' })
    }

    ws.onclose = function () {
      self._stopWatch()
      if (self.stopped) return
      if (self.fatalReason) {
        self._status({ status: 'error', message: '直播间不可用，已停止重连', error: self.fatalReason })
        return
      }
      self._scheduleReconnect()
    }
  }

  LiveDanmakuAdapter.prototype._handleRaw = function (raw) {
    var data
    try { data = JSON.parse(raw) } catch (e) { return }
    if (Array.isArray(data)) {
      for (var i = 0; i < data.length; i++) this._handleObject(data[i])
      return
    }
    this._handleObject(data)
  }

  LiveDanmakuAdapter.prototype._handleObject = function (data) {
    if (!data || typeof data !== 'object') return
    var obj = data

    if (obj.type === 'system') {
      var code = String(obj.code || '')
      var event = String(obj.event || '')
      var message = String(obj.message || obj.status_text || '')
      var name = String(obj.live_name || '')

      // valid === false 是侧车对「该房间不可用」的权威判定
      if (obj.valid === false) {
        var reason = code === 'ROOM_NOT_FOUND'
          ? '直播间不存在或房间号无效，请检查直播间号'
          : '房间号无效或该直播间无法访问，请核对后重新连接'
        this.fatalReason = reason
        this._status({ status: 'error', message: reason, error: message ? reason + '（采集服务：' + message + '）' : reason })
        return
      }

      switch (code) {
        case 'ROOM_ONLINE':
          this._status({ status: 'connected', message: name ? '已进入直播间「' + name + '」，等待弹幕' : '已进入直播间，等待弹幕', error: undefined })
          return
        case 'ROOM_NOT_FOUND':
          this.fatalReason = message || '直播间不存在或房间号无效'
          this._status({ status: 'error', message: '直播间号无效，请检查后重新连接', error: this.fatalReason })
          return
        case 'ROOM_CHECK_FAILED':
          this._status({ status: 'waiting-live', message: message || '直播状态查询失败，稍后自动重试…' })
          return
        case 'ROOM_ENDED':
        case 'ROOM_OFFLINE':
        case 'ACCOUNT_OFFLINE_NO_ROOM':
          this._status({ status: 'waiting-live', message: message || '直播间未开播，等待开播…' })
          return
        case 'ROOM_STATUS_UNKNOWN':
          this._status({ status: 'waiting-live', message: message || '直播状态暂时无法确认，采集服务会继续重试' })
          return
        default:
          break
      }

      if (event === 'live_status' && obj.live === false) {
        this._status({ status: 'waiting-live', message: message || '直播间未开播，等待开播…' })
      } else {
        this._status({ message: message || '采集服务通知' })
      }
      return
    }

    var msg = parseChat(obj)
    if (msg) {
      if (typeof this.opts.onDanmaku === 'function') this.opts.onDanmaku(msg)
      return
    }
  }

  LiveDanmakuAdapter.prototype._startWatch = function () {
    var self = this
    this._stopWatch()
    // 浏览器 WebSocket 无法手动 ping，用「长时间无消息」判断是否假死
    this.watchTimer = setInterval(function () {
      if (self.stopped || !self.ws || self.ws.readyState !== 1) return
      if (Date.now() - self.lastMessageAt > 90000) {
        self._status({ status: 'reconnecting', message: '长时间无数据，正在重连…' })
        try { self.ws.close() } catch (e) { /* ignore */ }
      }
    }, 15000)
  }

  LiveDanmakuAdapter.prototype._stopWatch = function () {
    if (this.watchTimer) { clearInterval(this.watchTimer); this.watchTimer = null }
  }

  LiveDanmakuAdapter.prototype._scheduleReconnect = function () {
    var self = this
    if (this.stopped || this.reconnectTimer) return
    this.reconnectAttempt += 1
    var delay = Math.min(30000, 1000 * Math.pow(2, Math.min(5, this.reconnectAttempt)))
    this._status({ status: 'reconnecting', message: '连接断开，' + Math.round(delay / 1000) + ' 秒后重试（第 ' + this.reconnectAttempt + ' 次）' })
    this.reconnectTimer = setTimeout(function () {
      self.reconnectTimer = null
      if (self.stopped || self.fatalReason) return
      self._openSocket()
    }, delay)
  }

  LiveDanmakuAdapter.prototype.disconnect = function () {
    this.stopped = true
    this._stopWatch()
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null }
    var ws = this.ws
    this.ws = null
    if (ws) {
      try { ws.close() } catch (e) { /* ignore */ }
    }
    this._status({ status: 'off', message: '已断开直播弹幕', error: undefined })
  }

  global.LiveDanmakuAdapter = LiveDanmakuAdapter
  global.LiveDanmakuParseChat = parseChat
  global.LiveDanmakuBase64Url = base64url
})(window)
