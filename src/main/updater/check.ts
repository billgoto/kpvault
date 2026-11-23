/**
 * 更新检查（L1：只查 + 提示 + 打开下载页，不自动下载安装，§14.2）。
 *
 * 刻意不 import electron：入口注入 baseUrl / 当前版本，便于单测直接跑。
 */
import { t } from '../i18n'

export type UpdateStatus = 'disabled' | 'up-to-date' | 'available' | 'too-old' | 'error'

export interface UpdateManifest {
  version: string
  pubDate?: string
  minSupportedVersion?: string
  notes?: string
  releasePage?: string
  platforms?: Record<string, { url?: string; size?: number; sha256?: string }>
}

export interface UpdateCheckResult {
  ok: boolean
  status: UpdateStatus
  currentVersion: string
  latest?: string
  notes?: string
  releasePage?: string
  downloadUrl?: string
  size?: number
  sha256?: string
  minSupportedVersion?: string
  /** 仅手动检查时展示给用户 */
  message?: string
}

/** 比较语义化版本：返回 -1 / 0 / 1。只比较数字段 + 预发布标记。 */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string): { nums: number[]; pre: boolean } => {
    const clean = v.trim().replace(/^v/i, '')
    const [core, ...rest] = clean.split('-')
    return {
      nums: core.split('.').map((x) => Number.parseInt(x, 10) || 0),
      pre: rest.length > 0,
    }
  }
  const pa = parse(a)
  const pb = parse(b)
  for (let i = 0; i < Math.max(pa.nums.length, pb.nums.length); i += 1) {
    const x = pa.nums[i] ?? 0
    const y = pb.nums[i] ?? 0
    if (x !== y) return x > y ? 1 : -1
  }
  // 1.0.0-beta < 1.0.0
  if (pa.pre !== pb.pre) return pa.pre ? -1 : 1
  return 0
}

/**
 * 校验清单结构。
 *
 * 必要性来自实测：**Gitee 对不存在的附件不给 404 语义**——
 * 空仓库返回 `200 {"message":"空仓库不允许进行的操作"}`，
 * 非空仓库返回 `404 {"status":404,...}`。所以不能只看 HTTP 状态，
 * 必须确认拿到的是"长得像清单的对象"。
 */
export function parseUpdateManifest(raw: unknown): UpdateManifest | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>

  // Gitee 的错误体形态：有 message / status，但没有 version
  if (typeof o['version'] !== 'string' || o['version'].trim() === '') return null

  const platforms: UpdateManifest['platforms'] = {}
  const rawPlatforms = o['platforms']
  if (rawPlatforms && typeof rawPlatforms === 'object' && !Array.isArray(rawPlatforms)) {
    for (const [key, value] of Object.entries(rawPlatforms as Record<string, unknown>)) {
      if (!value || typeof value !== 'object') continue
      const v = value as Record<string, unknown>
      platforms[key] = {
        url: typeof v['url'] === 'string' ? v['url'] : undefined,
        size: typeof v['size'] === 'number' ? v['size'] : undefined,
        sha256: typeof v['sha256'] === 'string' ? v['sha256'] : undefined,
      }
    }
  }

  return {
    version: o['version'].trim(),
    pubDate: typeof o['pubDate'] === 'string' ? o['pubDate'] : undefined,
    minSupportedVersion: typeof o['minSupportedVersion'] === 'string' ? o['minSupportedVersion'] : undefined,
    notes: typeof o['notes'] === 'string' ? o['notes'] : undefined,
    releasePage: typeof o['releasePage'] === 'string' ? o['releasePage'] : undefined,
    platforms,
  }
}

export interface CheckOptions {
  baseUrl: string
  currentVersion: string
  /** 形如 win32-x64；缺失时只报告"有更新"但不给下载链接 */
  platformKey: string
  timeoutMs?: number
  /** 便于测试注入 */
  fetchImpl?: typeof fetch
}

/**
 * 拉 `update.json` 并判断是否需要更新。
 *
 * 失败一律返回 `status: 'error'` 且不抛异常：调用方按"手动才提示、自动静默"处理（§14.4）。
 */
export async function checkForUpdate(opts: CheckOptions): Promise<UpdateCheckResult> {
  const base = opts.baseUrl.trim()
  const current = opts.currentVersion

  if (!base) {
    return { ok: false, status: 'disabled', currentVersion: current, message: t('updateMsg.disabled') }
  }

  const url = `${base.replace(/\/+$/, '')}/update.json`
  const doFetch = opts.fetchImpl ?? fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 8000)

  try {
    const res = await doFetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
      // 明确不带任何标识：更新检查不该暴露用户信息（§14.2）
    })

    const text = await res.text()
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch {
      return {
        ok: false,
        status: 'error',
        currentVersion: current,
        message: t('updateMsg.notJson', { status: res.status, text: text.slice(0, 80) }),
      }
    }

    const manifest = parseUpdateManifest(json)
    if (!manifest) {
      const asObj = json as Record<string, unknown>
      const giteeMsg = typeof asObj?.['message'] === 'string' ? asObj['message'] : ''
      return {
        ok: false,
        status: 'error',
        currentVersion: current,
        message: giteeMsg
          ? t('updateMsg.sourceError', { message: giteeMsg })
          : res.ok
            ? t('updateMsg.badManifest')
            : `HTTP ${res.status}`,
      }
    }

    const platform = manifest.platforms?.[opts.platformKey]
    const common = {
      currentVersion: current,
      latest: manifest.version,
      notes: manifest.notes,
      releasePage: manifest.releasePage,
      minSupportedVersion: manifest.minSupportedVersion,
      downloadUrl: platform?.url,
      size: platform?.size,
      sha256: platform?.sha256,
    }

    // 当前版本低于"最低支持版本" → 不提供下载按钮，只提示先升级到中间版本
    if (manifest.minSupportedVersion && compareVersions(current, manifest.minSupportedVersion) < 0) {
      return {
        ok: true,
        status: 'too-old',
        ...common,
        message: t('updateMsg.tooOld', { version: manifest.minSupportedVersion }),
      }
    }

    if (compareVersions(manifest.version, current) > 0) {
      return { ok: true, status: 'available', ...common }
    }

    return { ok: true, status: 'up-to-date', ...common }
  } catch (err) {
    const aborted = err instanceof Error && err.name === 'AbortError'
    return {
      ok: false,
      status: 'error',
      currentVersion: current,
      message: aborted ? t('updateMsg.timeout') : err instanceof Error ? err.message : t('updateMsg.networkFailed'),
    }
  } finally {
    clearTimeout(timer)
  }
}
