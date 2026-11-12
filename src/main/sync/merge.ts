import { runCli } from '../cli/runner'
import { ERROR_MESSAGE, mapCliError, type CliErrorCode } from '../cli/errors'
import { VaultError } from '../vault'
import { archiveConflictCopy, parseMergeOutput, type MergeAction } from './engine'

export interface MergeOutcome {
  /** false = 预检发现没有实际变更，副本已直接归档 */
  merged: boolean
  actions: MergeAction[]
  archivedAs?: string
}

/**
 * 把冲突副本合并进主库（§4.3.4）。
 *
 * 顺序：先 `-d` 预检 → 无变更就直接归档副本 → 有变更才真合并 → 归档。
 * `-s/--same-credentials` 表示两库同凭据，stdin 只有 1 行主密码（实测 2.8.0）。
 *
 * **调用方必须在此之前备份主库**（`before-merge`），因为 merge 是条目级
 * last-write-wins，被覆盖的一侧会静默丢失。
 */
export async function mergeConflictCopy(
  cliPath: string,
  dbPath: string,
  secret: Buffer,
  copyPath: string,
  opts: { rootName?: string } = {},
): Promise<MergeOutcome> {
  const fail = (r: { code: number; stderr: string; timedOut: boolean }): never => {
    throw new VaultError(mapCliError({ code: r.code, stderr: r.stderr, timedOut: r.timedOut }) as CliErrorCode)
  }

  // 1) 预检
  const dry = await runCli(cliPath, ['merge', '-d', '-s', dbPath, copyPath], { stdin: [secret], timeoutMs: 60_000 })
  if (dry.code !== 0) fail(dry)
  const dryActions = parseMergeOutput(dry.stdout, opts.rootName)

  if (dryActions.length === 0) {
    // 没有任何动作 → 合并没有意义，只把副本归档（绝不删除）
    const archivedAs = archiveConflictCopy(copyPath)
    return { merged: false, actions: [], archivedAs }
  }

  // 2) 真合并（方向：把 copyPath 合并进 dbPath）
  const real = await runCli(cliPath, ['merge', '-s', dbPath, copyPath], { stdin: [secret], timeoutMs: 120_000 })
  if (real.code !== 0) fail(real)

  const actions = parseMergeOutput(real.stdout, opts.rootName)
  const archivedAs = archiveConflictCopy(copyPath)
  return { merged: true, actions: actions.length > 0 ? actions : dryActions, archivedAs }
}

export { ERROR_MESSAGE }
