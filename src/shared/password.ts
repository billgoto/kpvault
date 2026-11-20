/**
 * 随机密码生成（纯函数：不 import electron、不调 CLI、不读写文件）。
 *
 * 渲染层（编辑表单里的「生成」按钮）与主进程（浏览器桥的 `generate` RPC）共用这一份，
 * 避免两处各自维护字符集与长度规则、时间一长就悄悄走偏。
 *
 * 三个刻意的取舍：
 * 1. **拒绝采样**而不是 `byte % n`：256 不被字符集长度整除时，取模会让前几个字符的概率偏高；
 * 2. **每类启用的字符至少出现一次**，再整体洗牌：用户看到一串没有数字的密码，会直接认定"生成器坏了"；
 * 3. **默认排除易混淆字符**（`I` `l` `1` `O` `0`）：库里的密码经常要手抄到手机或其他设备上，
 *    少几位熵远比抄错一位强 —— 20 位、四类字符的搜索空间仍有 ~10^30 量级。
 */

/** 各字符集都去掉了易混淆的 I / l / 1 / O / 0 */
const SETS = {
  lower: 'abcdefghijkmnopqrstuvwxyz',
  upper: 'ABCDEFGHJKLMNPQRSTUVWXYZ',
  digits: '23456789',
  symbols: '!@#$%^&*-_=+',
} as const

export const PASSWORD_MIN = 8
export const PASSWORD_MAX = 64
export const PASSWORD_DEFAULT_LENGTH = 20

export interface PasswordOptions {
  /** 长度，默认 20；会被夹到 8..64 */
  length?: number
  /** 是否含符号，默认 true */
  symbols?: boolean
  /** 是否含数字，默认 true */
  digits?: boolean
  /** 是否含大写，默认 true */
  upper?: boolean
  /** 是否含小写，默认 true */
  lower?: boolean
}

/** 均匀抽取 0..max-1：拒绝落在 256 % max 尾部的字节，去掉取模偏置 */
function randInt(max: number): number {
  const limit = 256 - (256 % max)
  const buf = new Uint8Array(1)
  // 命中尾部字节就重抽；max 最大是合并后的字符集长度（69），重抽概率约 19%
  for (;;) {
    crypto.getRandomValues(buf)
    if (buf[0] < limit) return buf[0] % max
  }
}

function pick(set: string): string {
  return set[randInt(set.length)]
}

/** Fisher–Yates，随机源同样走 crypto */
function shuffle(list: string[]): void {
  for (let i = list.length - 1; i > 0; i -= 1) {
    const j = randInt(i + 1)
    const t = list[i]
    list[i] = list[j]
    list[j] = t
  }
}

function clampLength(raw: number | undefined): number {
  const n = Math.floor(Number(raw ?? PASSWORD_DEFAULT_LENGTH))
  if (!Number.isFinite(n)) return PASSWORD_DEFAULT_LENGTH
  return Math.min(PASSWORD_MAX, Math.max(PASSWORD_MIN, n))
}

export function generatePassword(opts: PasswordOptions = {}): string {
  const length = clampLength(opts.length)
  const sets = [
    opts.lower === false ? '' : SETS.lower,
    opts.upper === false ? '' : SETS.upper,
    opts.digits === false ? '' : SETS.digits,
    opts.symbols === false ? '' : SETS.symbols,
  ].filter((s) => s.length > 0)

  // 四类全关是调用方的错，但不能返回空串（那会被当成"用户清空了密码"存进库）
  const active = sets.length > 0 ? sets : [SETS.lower]
  const alphabet = active.join('')

  const chars: string[] = []
  // 先保证每类至少一个；长度比类数还小时（不可能，8 >= 4）也只会少放，不会越界
  for (const set of active) {
    if (chars.length < length) chars.push(pick(set))
  }
  while (chars.length < length) chars.push(pick(alphabet))
  shuffle(chars)
  return chars.join('')
}
