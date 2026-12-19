/**
 * 把 guess-idiom-app 的成语题库转换成参考版 Question 结构，
 * 输出为可在 file:// 下用 <script src> 直接加载的 questions.js。
 *
 * 字段映射：
 *   answer        -> answer（标准答案）
 *   aliases       -> aliases（去重、去掉空值）
 *   clues         -> clues（去掉首尾空白的空线索）
 *   hint          -> hint（提示词，如「首字拼音：yī · 共 4 字」）
 *   pinyin        -> pinyin
 *   difficulty    -> difficulty（1/2/3，缺省 2）
 *   source        -> 'preset'
 */
const fs = require('fs')
const path = require('path')

const SRC = path.resolve(
  __dirname,
  '../../guess-idiom-app/src/data/questions.json'
)
const OUT = path.resolve(__dirname, '../questions.js')

const raw = JSON.parse(fs.readFileSync(SRC, 'utf8'))
const list = raw.map((q) => {
  const answer = String(q.answer || '').trim()
  const aliases = Array.from(
    new Set([answer, ...(q.aliases || [])].map((s) => String(s).trim()).filter(Boolean))
  )
  const clues = (q.clues || []).map((s) => String(s).trim()).filter(Boolean)
  let difficulty = Number(q.difficulty)
  if (![1, 2, 3].includes(difficulty)) difficulty = 2
  return {
    id: String(q.id || answer),
    answer,
    aliases,
    clues,
    hint: String(q.hint || '').trim(),
    pinyin: String(q.pinyin || '').trim(),
    difficulty,
    source: 'preset',
  }
}).filter((q) => q.answer && q.clues.length > 0)

const body =
  '/* 由 tools/gen-questions.js 生成，请勿手工编辑。来源：guess-idiom-app/src/data/questions.json */\n' +
  'window.IDIOM_QUESTIONS = ' +
  JSON.stringify(list) +
  ';\n'
fs.writeFileSync(OUT, body, 'utf8')

const byDiff = list.reduce((a, q) => { a[q.difficulty] = (a[q.difficulty] || 0) + 1; return a }, {})
const noHint = list.filter((q) => !q.hint).length
console.log('生成完成：', OUT)
console.log('题目总数：', list.length)
console.log('难度分布：', byDiff)
console.log('无提示词题数：', noHint)
console.log('文件大小：', (fs.statSync(OUT).size / 1024).toFixed(1), 'KB')
