import { existsSync, unlinkSync } from 'node:fs'
import { runCli } from '../cli/runner'
import { t } from '../i18n'

export interface CreateResult {
  ok: boolean
  /** 失败原因（已截断，可直接展示） */
  error?: string
}

/**
 * 新建数据库。
 *
 * 实测依据：
 *  - `db-create -p` 要输两次密码（A-18）；
 *  - `-t <ms>` 只调 AES-KDF 轮数，切不到 Argon2（A-30），所以这里固定 1000ms
 *    把轮数从默认 100 万拉到约 6200 万；
 *  - 每次尝试必须是**独立的 Buffer 副本**——runner 写完会零化传入的 Buffer。
 */
export async function createDatabase(cliPath: string, dbPath: string, password: string): Promise<CreateResult> {
  if (!dbPath) return { ok: false, error: t('createMsg.pathEmpty') }
  if (existsSync(dbPath)) return { ok: false, error: t('createMsg.exists') }

  const attempts: string[][] = [
    ['db-create', '-p', '-t', '1000', dbPath],
    ['db-create', '-p', dbPath], // 兼容不认识 -t 的版本
  ]

  let lastError = ''
  for (const args of attempts) {
    const r = await runCli(cliPath, args, {
      stdin: [Buffer.from(password, 'utf8'), Buffer.from(password, 'utf8')],
      timeoutMs: 60_000,
    })
    if (r.code === 0 && existsSync(dbPath)) {
      return { ok: true }
    }
    lastError = (r.stderr || t('createMsg.exitCode', { code: r.code ?? '?' })).trim()
    // 清掉半成品，避免留下一个打不开的文件
    try {
      if (existsSync(dbPath)) unlinkSync(dbPath)
    } catch {
      /* 删不掉就留着，下次会因"已存在"被拦住 */
    }
  }

  return { ok: false, error: lastError.slice(0, 200) || t('common.unknownError') }
}
