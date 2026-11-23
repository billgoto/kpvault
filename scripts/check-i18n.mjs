/**
 * 中英双语的「漏翻门禁」。
 *
 * 为什么需要它：文案散在 40+ 个文件里，靠人眼对照两份字典必然漏。类型系统只能保证
 * **字典**两边齐全，抓不到"模板里又冒出一句中文硬编码"。这个脚本扫源码里剩下的中文，
 * 白名单只放**数据/正则**（不是给"懒得翻"开的口子）。
 *
 * 用法：`node scripts/check-i18n.mjs`（失败退出码 1，可挂进 CI）
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

const ROOT = process.cwd()

/** 扫哪些目录 / 哪些后缀 */
const ROOTS = ['src', 'browser-extension']
const EXTS = new Set(['.ts', '.vue', '.js', '.mjs', '.html'])

/** 整份跳过：字典本身就是中文/英文表 */
const SKIP_FILES = new Set([
  'src/shared/i18n/zh/index.ts',
  'src/shared/i18n/en/index.ts',
  'src/shared/i18n/zh/app.ts',
  'src/shared/i18n/zh/main.ts',
  'src/shared/i18n/zh/bridge.ts',
  'src/shared/i18n/en/app.ts',
  'src/shared/i18n/en/main.ts',
  'src/shared/i18n/en/bridge.ts',
  'browser-extension/i18n.js',
  'browser-extension/_locales/en/messages.json',
  'browser-extension/_locales/zh_CN/messages.json',
])

/**
 * 白名单：这些中文是**数据或匹配规则**，跟着界面语言变会出错。
 * 每条都写清理由 —— 新增一条之前先问自己"这是文案还是数据？"
 */
const ALLOW_LINE = [
  // CLI 输出是中文本地化的，判定必须认中文词
  { file: 'src/main/cli/errors.ts', re: /TEXT_PATTERNS|code: '/ },
  { file: 'src/main/vault/ops.ts', re: /GROUP_EXISTS_RE|no results/ },
  // CSV 表头别名（用户文件的列名，不是界面文案）
  { file: 'src/main/vault/import.ts', re: /^(title|username|password|url|group): \[/ },
  // KDF 输出的中文单位（"6200 万次"）
  { file: 'src/main/vault/index.ts', re: /次/ },
  // merge 输出解析：动作词与冲突副本文件名
  { file: 'src/main/sync/engine.ts', re: /冲突副本|action:|已\(添加|m\[1\]/ },
  { file: 'src/main/sync/remote.ts', re: /冲突副本/ },
  // 库里的真实分组名（改了会分裂成两个组）
  { file: 'src/main/ipc/index.ts', re: /BROWSER_GROUP|（根组）/ },
  // 回收站词表：库里既有数据
  { file: 'src/shared/recycle.ts', re: /RECYCLE_RE/ },
  // 品牌名（英文界面用 labelEn）
  { file: 'src/shared/dav.ts', re: /label:/ },
  // merge 动作词 → 本地化标签的映射表
  { file: 'src/renderer/src/components/ConflictPanel.vue', re: /^'[^']+': t\('conflict\.action/ },
  // HTML 里的静态文案：带 data-i18n 的是给 JS 加载前的占位，会被替换掉
  { file: 'browser-extension/popup.html', re: /data-i18n/ },
]

const CJK = /[\u4e00-\u9fa5]/

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git' || name === 'out' || name === 'dist') continue
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) walk(full, out)
    else if (EXTS.has(name.slice(name.lastIndexOf('.')))) out.push(full)
  }
  return out
}

/**
 * 去掉注释（保留字符串里的 `//`，否则 `'https://…'` 会被截断）。
 * 状态机比正则可靠：只需区分 普通 / 行注释 / 块注释 / 单引号 / 双引号 / 模板串。
 */
function stripComments(src) {
  let out = ''
  let i = 0
  const n = src.length
  let state = 'code'
  while (i < n) {
    const c = src[i]
    const next = src[i + 1]
    if (state === 'code') {
      if (c === '/' && next === '/') {
        state = 'line'
        i += 2
        continue
      }
      if (c === '/' && next === '*') {
        state = 'block'
        i += 2
        continue
      }
      if (c === '<' && src.startsWith('<!--', i)) {
        state = 'html'
        i += 4
        continue
      }
      if (c === "'") state = 'single'
      else if (c === '"') state = 'double'
      else if (c === '`') state = 'tpl'
      else if (c === '/' && looksLikeRegex(out)) {
        // 正则字面量：里面可能有引号（如 /"/g），不跳过会把状态机带偏
        out += c
        i += 1
        while (i < n) {
          const rc = src[i]
          if (rc === '\\') {
            out += rc + (src[i + 1] ?? '')
            i += 2
            continue
          }
          out += rc
          i += 1
          if (rc === '/') break
        }
        continue
      }
      out += c
      i += 1
      continue
    }
    if (state === 'line') {
      if (c === '\n') {
        state = 'code'
        out += c
      }
      i += 1
      continue
    }
    if (state === 'block') {
      if (c === '*' && next === '/') {
        state = 'code'
        i += 2
        continue
      }
      if (c === '\n') out += c
      i += 1
      continue
    }
    if (state === 'html') {
      if (src.startsWith('-->', i)) {
        state = 'code'
        i += 3
        continue
      }
      if (c === '\n') out += c
      i += 1
      continue
    }
    // 字符串内：处理转义与收尾
    if (c === '\\') {
      out += c + (next ?? '')
      i += 2
      continue
    }
    if ((state === 'single' && c === "'") || (state === 'double' && c === '"') || (state === 'tpl' && c === '`')) {
      state = 'code'
    }
    out += c
    i += 1
  }
  return out
}

/** `/` 是否像一个正则的起点：看前一个非空白字符 */
function looksLikeRegex(soFar) {
  const trimmed = soFar.replace(/\s+$/, '')
  if (!trimmed) return true
  return /[(,=:[!&|?{};+\-*%<>~^]$/.test(trimmed)
}

function allowed(relPath, line) {
  const t = line.trim()
  // 日志一律保持中文：打包版没有控制台，日志是给开发者/远程排查看的，不跟界面语言走
  if (t.includes('console.')) return true
  // 剥注释后仍会漏下少量残缺注释行（含引号的注释足够刁钻），放过
  if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('<!--')) return true
  // 日志的调用与续行（`log(...)` / `'[import] …'`）：同上，保持中文
  if (/\blog\(/.test(t)) return true
  if (/^'\[/.test(t)) return true
  return ALLOW_LINE.some((rule) => rule.file === relPath && rule.re.test(t))
}

const problems = []
for (const root of ROOTS) {
  for (const full of walk(join(ROOT, root))) {
    const rel = relative(ROOT, full).split(sep).join('/')
    if (rel.includes('.test.')) continue
    if (SKIP_FILES.has(rel)) continue
    const src = stripComments(readFileSync(full, 'utf8'))
    src.split('\n').forEach((line, idx) => {
      if (!CJK.test(line)) return
      if (allowed(rel, line)) return
      problems.push(`${rel}:${idx + 1}  ${line.trim().slice(0, 120)}`)
    })
  }
}

if (problems.length === 0) {
  console.log('[check-i18n] OK：除字典与数据外，没有残留的中文硬编码')
  process.exit(0)
}

console.error(`[check-i18n] 发现 ${problems.length} 处未本地化的中文：`)
for (const p of problems) console.error('  ' + p)
console.error('\n界面文案请改成 t(\'key\')（主进程/渲染层）或 KP_T(\'key\')（扩展）；')
console.error('确实是数据或匹配规则，请加进 scripts/check-i18n.mjs 的 ALLOW_LINE 并写明理由。')
process.exit(1)
