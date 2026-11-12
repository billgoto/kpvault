import { createServer, type Server } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { checkForUpdate, compareVersions, parseUpdateManifest } from './check'

describe('compareVersions', () => {
  it('按数字段比较', () => {
    expect(compareVersions('0.4.0', '0.4.1')).toBe(-1)
    expect(compareVersions('0.5.0', '0.4.9')).toBe(1)
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0)
    expect(compareVersions('v1.2.3', '1.2.3')).toBe(0)
    // 段数不同按缺省 0 处理
    expect(compareVersions('1.2', '1.2.0')).toBe(0)
    expect(compareVersions('1.2.1', '1.2')).toBe(1)
  })

  it('预发布版本低于同号正式版', () => {
    expect(compareVersions('1.0.0-beta.1', '1.0.0')).toBe(-1)
    expect(compareVersions('1.0.0', '1.0.0-rc1')).toBe(1)
  })

  it('两位数段不会被字典序误判', () => {
    expect(compareVersions('0.10.0', '0.9.0')).toBe(1)
  })
})

describe('parseUpdateManifest', () => {
  it('接受合法清单并归一化 platforms', () => {
    const m = parseUpdateManifest({
      version: '0.4.0',
      notes: 'x',
      platforms: { 'win32-x64': { url: 'https://a/b.exe', size: 10, sha256: 'ff' } },
    })
    expect(m?.version).toBe('0.4.0')
    expect(m?.platforms?.['win32-x64']?.url).toBe('https://a/b.exe')
  })

  it('拒绝 Gitee 的错误体（有 message 没 version）', () => {
    expect(parseUpdateManifest({ message: '空仓库不允许进行的操作', status: 200 })).toBeNull()
    expect(parseUpdateManifest({ status: 404, data: null, message: '404 Not Found' })).toBeNull()
  })

  it('拒绝非对象 / 数组 / 空 version', () => {
    expect(parseUpdateManifest(null)).toBeNull()
    expect(parseUpdateManifest('text')).toBeNull()
    expect(parseUpdateManifest([])).toBeNull()
    expect(parseUpdateManifest({ version: '  ' })).toBeNull()
  })
})

describe('checkForUpdate（本地服务器模拟 Gitee 行为）', () => {
  let server: Server | null = null

  afterEach(async () => {
    if (server) {
      await new Promise<void>((r) => server!.close(() => r()))
      server = null
    }
  })

  async function serve(status: number, body: string): Promise<string> {
    server = createServer((_req, res) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(body)
    })
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()))
    const addr = server!.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    return `http://127.0.0.1:${port}/releases/download/latest`
  }

  const MANIFEST = JSON.stringify({
    version: '0.5.0',
    minSupportedVersion: '0.3.0',
    notes: '修复若干问题',
    releasePage: 'https://gitee.com/goobill/kpvault-releases/releases/tag/latest',
    platforms: {
      'win32-x64': { url: 'https://gitee.com/x/KP-0.5.0-setup.exe', size: 123, sha256: 'ab' },
    },
  })

  it('有新版本 → available，并带上平台下载信息', async () => {
    const base = await serve(200, MANIFEST)
    const r = await checkForUpdate({ baseUrl: base, currentVersion: '0.4.0', platformKey: 'win32-x64' })
    expect(r.status).toBe('available')
    expect(r.latest).toBe('0.5.0')
    expect(r.downloadUrl).toContain('KP-0.5.0-setup.exe')
    expect(r.size).toBe(123)
  })

  it('版本相同 → up-to-date', async () => {
    const base = await serve(200, MANIFEST)
    const r = await checkForUpdate({ baseUrl: base, currentVersion: '0.5.0', platformKey: 'win32-x64' })
    expect(r.status).toBe('up-to-date')
  })

  it('当前版本低于 minSupportedVersion → too-old（不给下载按钮）', async () => {
    const base = await serve(200, MANIFEST)
    const r = await checkForUpdate({ baseUrl: base, currentVersion: '0.2.0', platformKey: 'win32-x64' })
    expect(r.status).toBe('too-old')
    expect(r.message).toContain('0.3.0')
  })

  it('Gitee 空仓库式响应（HTTP 200 + 错误体）→ error，而不是当成清单', async () => {
    const base = await serve(200, JSON.stringify({ message: '空仓库不允许进行的操作', status: 200 }))
    const r = await checkForUpdate({ baseUrl: base, currentVersion: '0.4.0', platformKey: 'win32-x64' })
    expect(r.status).toBe('error')
    expect(r.message).toContain('空仓库')
  })

  it('HTTP 404 + JSON 错误体 → error', async () => {
    const base = await serve(404, JSON.stringify({ status: 404, data: null, message: '404 Not Found' }))
    const r = await checkForUpdate({ baseUrl: base, currentVersion: '0.4.0', platformKey: 'win32-x64' })
    expect(r.status).toBe('error')
  })

  it('返回 HTML（被劫持/错误页）→ error', async () => {
    server = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end('<html>login</html>')
    })
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()))
    const addr = server!.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    const r = await checkForUpdate({
      baseUrl: `http://127.0.0.1:${port}/x`,
      currentVersion: '0.4.0',
      platformKey: 'win32-x64',
    })
    expect(r.status).toBe('error')
    expect(r.message).toContain('不是 JSON')
  })

  it('baseUrl 为空 → disabled（不发起请求）', async () => {
    let called = false
    const r = await checkForUpdate({
      baseUrl: '   ',
      currentVersion: '0.4.0',
      platformKey: 'win32-x64',
      fetchImpl: (() => {
        called = true
        return Promise.reject(new Error('should not be called'))
      }) as unknown as typeof fetch,
    })
    expect(r.status).toBe('disabled')
    expect(called).toBe(false)
  })

  it('baseUrl 末尾多余的斜杠不会拼出双斜杠', async () => {
    const base = await serve(200, MANIFEST)
    const r = await checkForUpdate({
      baseUrl: `${base}///`,
      currentVersion: '0.4.0',
      platformKey: 'win32-x64',
    })
    expect(r.status).toBe('available')
  })
})
