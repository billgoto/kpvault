import { createServer, type Server } from 'node:http'
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { URL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RemoteSyncer } from './remote'
import { looksLikeKdbx, WebDavClient } from './webdav'

/**
 * 极简 WebDAV 假服务器：只实现同步用到的 PROPFIND / PUT / MOVE / GET / MKCOL。
 * 用它验证状态机，不打真实网盘 —— 真实服务器留一台手工验一次就够。
 */
class FakeDav {
  files = new Map<string, Buffer>()
  etags = new Map<string, string>()
  dirs = new Set<string>()
  failMove = false
  private seq = 0
  private server: Server | null = null
  url = ''

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname)
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        const body = Buffer.concat(chunks)
        const method = req.method ?? ''

        if (method === 'MKCOL') {
          this.dirs.add(path)
          res.statusCode = 201
          res.end()
          return
        }

        if (method === 'PROPFIND') {
          const f = this.files.get(path)
          if (!f) {
            res.statusCode = 404
            res.end()
            return
          }
          res.statusCode = 207
          res.setHeader('Content-Type', 'application/xml; charset=utf-8')
          res.end(
            '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:propstat><d:prop>' +
              `<d:getetag>"${this.etags.get(path) ?? ''}"</d:getetag>` +
              `<d:getcontentlength>${f.length}</d:getcontentlength>` +
              `<d:getlastmodified>${new Date().toUTCString()}</d:getlastmodified>` +
              '</d:prop></d:propstat></d:response></d:multistatus>',
          )
          return
        }

        if (method === 'PUT') {
          this.files.set(path, body)
          this.etags.set(path, String((this.seq += 1)))
          res.statusCode = 201
          res.end()
          return
        }

        if (method === 'GET') {
          const f = this.files.get(path)
          if (!f) {
            res.statusCode = 404
            res.end()
            return
          }
          res.statusCode = 200
          res.end(f)
          return
        }

        if (method === 'MOVE') {
          if (this.failMove) {
            res.statusCode = 501
            res.end()
            return
          }
          const dest = decodeURIComponent(
            new URL(String(req.headers.destination), 'http://x').pathname,
          )
          const f = this.files.get(path)
          if (!f) {
            res.statusCode = 404
            res.end()
            return
          }
          this.files.set(dest, f)
          this.etags.set(dest, String((this.seq += 1)))
          this.files.delete(path)
          res.statusCode = 201
          res.end()
          return
        }

        res.statusCode = 400
        res.end()
      })
    })
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', () => resolve()))
    const addr = this.server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    this.url = `http://127.0.0.1:${port}/dav`
  }

  stop(): void {
    this.server?.close()
    this.server = null
  }

  /** 模拟"另一台设备改了远端" */
  touch(path: string, data: Buffer): void {
    this.files.set(path, data)
    this.etags.set(path, String((this.seq += 1)))
  }
}

const ABS = '/dav/kpvault/main.kdbx'

describe('KDBX 文件头判断（远端恢复用）', () => {
  it('认得 KDBX3 / KDBX4 的签名', () => {
    const kdbx4 = Buffer.from([0x03, 0xd9, 0xa2, 0x9a, 0x67, 0xfb, 0x4b, 0xb5, 0, 0, 0, 0])
    const kdbx3 = Buffer.from([0x03, 0xd9, 0xa2, 0x9a, 0x66, 0xfb, 0x4b, 0xb5, 0, 0, 0, 0])
    expect(looksLikeKdbx(kdbx4)).toBe(true)
    expect(looksLikeKdbx(kdbx3)).toBe(true)
  })

  it('HTML 错误页 / 空文件 / 截断文件都不认', () => {
    expect(looksLikeKdbx(Buffer.from('<html><body>404</body></html>'))).toBe(false)
    expect(looksLikeKdbx(Buffer.alloc(0))).toBe(false)
    expect(looksLikeKdbx(Buffer.from([0x03, 0xd9]))).toBe(false)
  })
})

describe('WebDAV 双向同步（假服务器）', () => {
  let dav: FakeDav
  let dir: string
  let vaultPath: string
  let verifyOk = true
  let replaced = 0
  let localCount = 1

  const makeSyncer = (): RemoteSyncer =>
    new RemoteSyncer(
      {
        getVaultPath: () => vaultPath,
        getLocalEntryCount: () => localCount,
        verifyVault: async () => verifyOk,
        replaceLocal: async (data: Buffer) => {
          writeFileSync(vaultPath, data)
          replaced += 1
        },
        markSelfWrite: () => undefined,
        stateFile: join(dir, 'webdav-state.json'),
      },
      (opts) => new WebDavClient({ baseUrl: opts.url, username: opts.username, password: opts.password }),
    )

  const opts = (): {
    url: string
    remoteDir: string
    vaultPath: string
    username: string
    password: string
  } => ({ url: dav.url, remoteDir: '/kpvault', vaultPath, username: 'u', password: 'p' })

  beforeEach(async () => {
    dav = new FakeDav()
    await dav.start()
    dir = mkdtempSync(join(tmpdir(), 'kpvault-dav-'))
    vaultPath = join(dir, 'main.kdbx')
    writeFileSync(vaultPath, Buffer.from('LOCAL-V1'))
    verifyOk = true
    replaced = 0
    localCount = 1
  })

  afterEach(() => dav.stop())

  it('远端没有文件 → 上传并记录状态', async () => {
    const r = await makeSyncer().syncOnce('manual', opts())
    expect(r.ok).toBe(true)
    expect(r.action).toBe('created')
    expect(dav.files.get(ABS)?.toString()).toBe('LOCAL-V1')
    // 临时文件不应残留
    expect([...dav.files.keys()].some((k) => k.includes('.uploading-'))).toBe(false)
  })

  it('MOVE 不被支持时退化为直接 PUT 覆盖', async () => {
    dav.failMove = true
    const r = await makeSyncer().syncOnce('manual', opts())
    expect(r.ok).toBe(true)
    expect(dav.files.get(ABS)?.toString()).toBe('LOCAL-V1')
  })

  it('本地改了 → 上传', async () => {
    const syncer = makeSyncer()
    await syncer.syncOnce('manual', opts())

    writeFileSync(vaultPath, Buffer.from('LOCAL-V2'))
    const r = await syncer.syncOnce('auto', opts())
    expect(r.ok).toBe(true)
    expect(r.action).toBe('uploaded')
    expect(dav.files.get(ABS)?.toString()).toBe('LOCAL-V2')
  })

  it('远端改了 → 下载覆盖本地', async () => {
    const syncer = makeSyncer()
    await syncer.syncOnce('manual', opts())

    dav.touch(ABS, Buffer.from('REMOTE-V2'))
    const r = await syncer.syncOnce('auto', opts())
    expect(r.ok).toBe(true)
    expect(r.action).toBe('downloaded')
    expect(readFileSync(vaultPath).toString()).toBe('REMOTE-V2')
    expect(replaced).toBe(1)
  })

  it('远端文件打不开 → 一个字节都不动本地', async () => {
    const syncer = makeSyncer()
    await syncer.syncOnce('manual', opts())

    dav.touch(ABS, Buffer.from('NOT-A-VAULT'))
    verifyOk = false
    const r = await syncer.syncOnce('auto', opts())
    expect(r.ok).toBe(false)
    expect(r.action).toBe('error')
    expect(readFileSync(vaultPath).toString()).toBe('LOCAL-V1')
    expect(replaced).toBe(0)
    // 临时文件清理干净
    expect(readdirSync(dir).filter((f) => f.startsWith('.kpvault-pull-'))).toEqual([])
  })

  it('两端都改 → 生成冲突副本、不动本地、之后阻塞自动同步', async () => {
    const syncer = makeSyncer()
    await syncer.syncOnce('manual', opts())

    writeFileSync(vaultPath, Buffer.from('LOCAL-V2'))
    dav.touch(ABS, Buffer.from('REMOTE-V2'))

    const r = await syncer.syncOnce('auto', opts())
    expect(r.ok).toBe(false)
    expect(r.action).toBe('conflict')

    // 本地保持不动
    expect(readFileSync(vaultPath).toString()).toBe('LOCAL-V2')
    // 远端版本落地为冲突副本，且命名能被现有识别规则认出（含「冲突副本」）
    const copies = readdirSync(dir).filter((f) => f.includes('冲突副本'))
    expect(copies).toHaveLength(1)
    expect(readFileSync(join(dir, copies[0])).toString()).toBe('REMOTE-V2')

    // 再来一轮：阻塞，不再重复生成副本
    const again = await syncer.syncOnce('auto', opts())
    expect(again.action).toBe('blocked')
    expect(readdirSync(dir).filter((f) => f.includes('冲突副本'))).toHaveLength(1)
  })

  it('本地是空库且远端还没有 → 自动同步不上传（避免顶掉其他设备）', async () => {
    localCount = 0
    const r = await makeSyncer().syncOnce('auto', opts())
    expect(r.ok).toBe(false)
    expect(r.action).toBe('skipped')
    expect(dav.files.has(ABS)).toBe(false)

    // 用户手动点「立即同步」才允许推上去
    const manual = await makeSyncer().syncOnce('manual', opts())
    expect(manual.ok).toBe(true)
    expect(dav.files.get(ABS)?.toString()).toBe('LOCAL-V1')
  })

  it('本地与远端首次就一致 → 只记录，不上传不下载', async () => {
    dav.files.set(ABS, Buffer.from('LOCAL-V1'))
    dav.etags.set(ABS, '1')

    const r = await makeSyncer().syncOnce('manual', opts())
    expect(r.ok).toBe(true)
    expect(r.action).toBe('noop')
    expect(replaced).toBe(0)
    expect(existsSync(join(dir, 'webdav-state.json'))).toBe(true)
  })
})
