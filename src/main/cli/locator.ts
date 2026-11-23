import { existsSync, readdirSync, statSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { runCli } from './runner'
import type { CliStatus } from '../../shared/types'
import { t } from '../i18n'

const EXE = process.platform === 'win32' ? 'keepassxc-cli.exe' : 'keepassxc-cli'

/** 常见安装位置（注册表因权限/策略不可用，这里覆盖安装版与便携版最可能的落点） */
function commonCandidates(): string[] {
  const list: string[] = []
  if (process.platform === 'win32') {
    const pf = process.env['ProgramFiles']
    const pf86 = process.env['ProgramFiles(x86)']
    const local = process.env['LOCALAPPDATA']
    const user = process.env['USERPROFILE']
    const progData = process.env['ProgramData']
    if (pf) list.push(join(pf, 'KeePassXC', EXE))
    if (pf86) list.push(join(pf86, 'KeePassXC', EXE))
    if (local) list.push(join(local, 'Programs', 'KeePassXC', EXE))
    if (progData) list.push(join(progData, 'chocolatey', 'bin', EXE))
    if (user) list.push(join(user, 'scoop', 'shims', EXE))
  } else {
    list.push('/usr/bin/' + EXE, '/usr/local/bin/' + EXE, '/opt/keepassxc/' + EXE)
  }
  return list
}

/** 逐段扫 PATH；不做全盘搜索（会卡几秒到几十秒，且常命中旧备份目录） */
function pathCandidates(): string[] {
  const raw = process.env['PATH'] ?? ''
  return raw
    .split(delimiter)
    .filter(Boolean)
    .map((dir) => join(dir, EXE))
}

/**
 * 校验一个候选：能跑、输出形如 `keepassxc-cli x.y.z`。
 * 缺 DLL 时进程会以 0xC0000135 立即返回（实测 71ms、不弹窗），所以可以安全地逐个试。
 */
export async function probeCli(candidate: string): Promise<{ ok: true; version: string } | { ok: false; reason: string }> {
  if (!existsSync(candidate)) return { ok: false, reason: 'not-found' }
  try {
    if (!statSync(candidate).isFile()) return { ok: false, reason: 'not-found' }
  } catch {
    return { ok: false, reason: 'not-found' }
  }

  const r = await runCli(candidate, ['--version'], { timeoutMs: 5000 })
  if (r.code === 3221225781) return { ok: false, reason: 'missing-dll' }
  if (r.code !== 0) return { ok: false, reason: `exit-${r.code}` }

  const m = /keepassxc-cli\s+(\d+\.\d+\.\d+)/i.exec(r.stdout)
  if (!m) return { ok: false, reason: 'not-keepassxc-cli' }
  return { ok: true, version: m[1] }
}

/**
 * 在目录里找 keepassxc-cli：先看根目录，再看下一层子目录。
 * Portable 版常见形态是 `KeePassXC-2.8.0-x64/keepassxc-cli.exe`，
 * 用户很可能只选到上层目录，所以允许下探一层。
 */
export function findCliInDir(dir: string, depth = 2): string | null {
  const direct = join(dir, EXE)
  if (existsSync(direct)) return direct
  if (depth <= 1) return null

  let entries: string[] = []
  try {
    entries = readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
      .map((d) => join(dir, d.name))
  } catch {
    return null
  }
  for (const sub of entries) {
    const found = findCliInDir(sub, depth - 1)
    if (found) return found
  }
  return null
}

export interface DetectOptions {
  /** config.cli.path，最高优先级 */
  configuredPath?: string
  /** 允许使用的最老版本 */
  minVersion?: string
}

function versionAtLeast(a: string, b: string): boolean {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i += 1) {
    const x = pa[i] ?? 0
    const y = pb[i] ?? 0
    if (x > y) return true
    if (x < y) return false
  }
  return true
}

/**
 * 三级探测：配置 → 常见目录 → PATH。
 * 配置项失效时不直接报错，继续往下找（用户升级/移动目录后不该卡死）。
 */
export async function detectCli(opts: DetectOptions = {}): Promise<CliStatus> {
  const minVersion = opts.minVersion ?? '2.7.0'
  const tried: string[] = []

  const stages: Array<{ source: CliStatus['source']; list: string[] }> = [
    { source: 'config', list: opts.configuredPath ? [opts.configuredPath] : [] },
    { source: 'common', list: commonCandidates() },
    { source: 'path', list: pathCandidates() },
  ]

  for (const stage of stages) {
    for (const candidate of stage.list) {
      if (tried.includes(candidate)) continue
      tried.push(candidate)
      const r = await probeCli(candidate)
      if (!r.ok) continue
      if (!versionAtLeast(r.version, minVersion)) {
        return {
          ok: false,
          path: candidate,
          version: r.version,
          source: stage.source,
          reason: t('cliMsg.versionTooLow', { version: r.version, min: minVersion }),
        }
      }
      return { ok: true, path: candidate, version: r.version, source: stage.source }
    }
  }

  return { ok: false, reason: t('cliMsg.notFound') }
}
