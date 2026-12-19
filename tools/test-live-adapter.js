/**
 * 直播适配器解析单测：在 Node 中加载 live-adapter.js，
 * 用侧车 v2 协议帧验证弹幕提取与消息过滤。
 */
'use strict'
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const root = path.join(__dirname, '..')
const sandbox = {
  window: {},
  console,
  setInterval, clearInterval, setTimeout, clearTimeout,
  TextEncoder, btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
  Date, Math, JSON, Number, String, Array, Object, isFinite, encodeURIComponent,
  WebSocket: function () {}
}
sandbox.window = sandbox
vm.createContext(sandbox)
vm.runInContext(fs.readFileSync(path.join(root, 'live-adapter.js'), 'utf8'), sandbox)

const parseChat = sandbox.LiveDanmakuParseChat
const base64url = sandbox.LiveDanmakuBase64Url

let pass = 0
let fail = 0
function ok(cond, name) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name) }
}

console.log('=== 直播适配器解析单测 ===')

// 1. 标准 chat 帧
{
  const r = parseChat({
    type: 'chat',
    content: '一心一意',
    user: { id: 'u1', nickname: '看直播的小李', followInfo: { followStatus: '1' } },
    timestamp: 1700000000000
  })
  ok(r && r.content === '一心一意' && r.user.userId === 'u1', '标准 chat 帧提取正文与用户')
  ok(r && r.user.followStatus === 1, 'followStatus 转数字')
  ok(r && r.source === 'live', 'source 标记为 live')
}

// 2. 侧车实际 data 嵌套格式
{
  const r = parseChat({
    data: {
      msg_type: 1,
      content: '画蛇添足',
      user_info: { user_id: 'DY_998', nickName: '墨客' },
      create_time: 1700000000
    }
  })
  ok(r && r.content === '画蛇添足' && r.user.userId === 'DY_998', 'data 嵌套帧 + snake_case 字段')
  ok(r && r.timestamp === 1700000000000, '秒级时间戳转毫秒')
}

// 3. content 为 JSON 字符串
{
  const r = parseChat({ type: 'chat', content: '{"text":"守株待兔"}', user: { nickname: 'A' } })
  ok(r && r.content === '守株待兔', 'content 内嵌 JSON 字符串解析')
}

// 4. 礼物消息必须过滤
{
  const r = parseChat({ type: 'gift', content: '小心心', user: { nickname: 'A' }, gift: { name: '小心心' } })
  ok(r === null, '礼物消息被过滤')
  ok(parseChat({ type: 'like', content: '点赞', user: { nickname: 'A' } }) === null, '点赞消息被过滤')
  ok(parseChat({ type: 'fansclub', content: '加入粉丝团', user: { nickname: 'A' } }) === null, '粉丝团消息被过滤')
}

// 5. 系统消息必须过滤
{
  ok(parseChat({ type: 'system', code: 'ROOM_ONLINE', message: '进入直播间' }) === null, '系统消息被过滤')
  ok(parseChat({ type: 'chat', content: '房间消息', user: { nickname: 'A' }, event: 'room_enter' }) === null, '含 room 的 typeText 被过滤')
}

// 6. 纯表情弹幕过滤
{
  ok(parseChat({ type: 'chat', content: '[捂脸][捂脸]', user: { nickname: 'A' } }) === null, '纯文字表情被过滤')
  ok(parseChat({ type: 'chat', content: '🐶', user: { nickname: 'A' } }) === null, '纯 emoji 被过滤')
  ok(parseChat({ type: 'chat', content: '🐶一心一意', user: { nickname: 'A' } }) !== null, 'emoji 混合文字保留')
}

// 7. 空白昵称回退
{
  const r = parseChat({ type: 'chat', content: '胸有成竹', user: { nickname: '\u200b\u200b', id: 'u7' } })
  ok(r && r.user.nickname === '观众', '零宽字符昵称回退为「观众」')
  ok(r && r.user.userId === 'u7', '空白昵称仍用真实 userId')
}

// 8. 超长正文过滤
{
  ok(parseChat({ type: 'chat', content: '一'.repeat(61), user: { nickname: 'A' } }) === null, '超 60 字正文被过滤')
}

// 9. 无类型字段兜底
{
  const r = parseChat({ content: '水到渠成', user: { nickname: '路人', id: 'u9' } })
  ok(r && r.content === '水到渠成', '无 type 字段但含 content+user 时兜底识别')
  ok(parseChat({ content: '水到渠成', gift: {}, user: { nickname: '路人' } }) === null, '无 type 但有 gift 字段不兜底')
}

// 10. 关注状态缺失记为 null
{
  const r = parseChat({ type: 'chat', content: 'A', user: { nickname: 'B' } })
  ok(r && r.user.followStatus === null, 'followInfo 缺失记为 null')
}

// 11. base64url 编码
{
  const enc = base64url('hello世界')
  ok(!/[+/=]/.test(enc), 'cookie 编码为 base64url（无 +/ =）')
  ok(Buffer.from(enc.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8') === 'hello世界', 'base64url 可还原中文')
}

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败')
process.exit(fail === 0 ? 0 : 1)
