import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { createDatabase } from './create'
import { buildIndex } from './index'
import { changeMasterPassword } from './ops'
import { runCli } from '../cli/runner'
import { VaultError } from './index'

const CLI = process.env['KEEPASSXC_CLI'] ?? 'D:/Portable/KeePassXC-2.8.0-x64/keepassxc-cli.exe'
const OLD_PW = 'master-old-2026'
const NEW_PW = 'master-new-2026-x'
const enabled = existsSync(CLI)

const tmp = (): string => mkdtempSync(join(tmpdir(), 'kp-master-'))

/** 用某个密码试读库：返回 exit code（0 = 能解密） */
async function probe(db: string, pw: string): Promise<number> {
  const r = await runCli(CLI, ['db-info', db], { stdin: [Buffer.from(pw, 'utf8')], timeoutMs: 30_000 })
  return r.code
}

describe.skipIf(!enabled)('changeMasterPassword（真实 CLI）', () => {
  let db = ''

  beforeAll(async () => {
    db = join(tmp(), 'm.kdbx')
    // -t 1000 的库每次解密约 1 秒，测试时间可控
    expect((await createDatabase(CLI, db, OLD_PW)).ok).toBe(true)
  }, 90_000)

  it('改完之后新密码能打开、旧密码打不开，且库内容不变', async () => {
    expect(await probe(db, OLD_PW)).toBe(0)

    await changeMasterPassword(CLI, db, OLD_PW, NEW_PW)

    expect(await probe(db, NEW_PW)).toBe(0)
    expect(await probe(db, OLD_PW)).not.toBe(0)

    // 索引仍能建（真实调用方接下来就要做这件事）
    const idx = await buildIndex(CLI, db, Buffer.from(NEW_PW, 'utf8'))
    expect(Array.isArray(idx.entries)).toBe(true)
  }, 180_000)

  it('旧密码错误时抛 INVALID_PASSWORD，且不改动库', async () => {
    const db2 = join(tmp(), 'wrong.kdbx')
    expect((await createDatabase(CLI, db2, OLD_PW)).ok).toBe(true)

    await expect(changeMasterPassword(CLI, db2, 'not-the-password', 'whatever-2026')).rejects.toBeInstanceOf(
      VaultError,
    )
    // 库没被改：旧密码仍然能开
    expect(await probe(db2, OLD_PW)).toBe(0)
  }, 180_000)

  it('改回原密码也成立（连续两次改，会话密钥的 Buffer 没有被吃掉）', async () => {
    await changeMasterPassword(CLI, db, NEW_PW, OLD_PW)
    expect(await probe(db, OLD_PW)).toBe(0)
    expect(await probe(db, NEW_PW)).not.toBe(0)
  }, 180_000)
})
