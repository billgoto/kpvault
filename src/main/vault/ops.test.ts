import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  addEntry, createGroup, editEntry, moveEntry, normalizeGroup, parseShowOutput, readPassword,
  removeEntry, removeGroup, renameGroup, sanitizeTitle, searchEntries, showEntry, uniqueTitle,
} from './ops'
import { createDatabase } from './create'
import { buildIndex } from './index'

const CLI = process.env['KEEPASSXC_CLI'] ?? 'D:/Portable/KeePassXC-2.8.0-x64/keepassxc-cli.exe'
const PW = 'ops-test-master-2026'
const ENTRY_PW = 'entry-secret-1'

const enabled = existsSync(CLI)

describe('parseShowOutput', () => {
  it('解析标准字段', () => {
    const d = parseShowOutput('Title: GitHub\nUserName: me\nPassword: p@ss\nURL: https://x\nNotes: hi')
    expect(d.title).toBe('GitHub')
    expect(d.username).toBe('me')
    expect(d.password).toBe('p@ss')
    expect(d.url).toBe('https://x')
    expect(d.notes).toBe('hi')
  })

  it('多行 notes 合并，不丢行', () => {
    const d = parseShowOutput('Title: A\nUserName: u\nPassword: p\nURL: \nNotes: 第一行\n第二行 含: 冒号')
    expect(d.notes).toContain('第一行')
    expect(d.notes).toContain('第二行 含: 冒号')
  })
})

describe.skipIf(!enabled)('CRUD（真实 CLI）', () => {
  const db = join(mkdtempSync(join(tmpdir(), 'kp-ops-')), 'v.kdbx')
  const secret = (): Buffer => Buffer.from(PW, 'utf8')

  beforeAll(async () => {
    const r = await createDatabase(CLI, db, PW)
    expect(r.ok).toBe(true)
  }, 60_000)

  it('新增：分组不存在时自动创建，索引里能查到', async () => {
    const path = await addEntry(CLI, db, secret(), {
      group: 'work',
      title: 'e1',
      username: 'alice',
      password: ENTRY_PW,
      url: 'https://example.com',
      notes: '备注行1\n备注行2',
    })
    expect(path).toBe('work/e1')

    const idx = await buildIndex(CLI, db, secret())
    const found = idx.entries.find((e) => e.path === 'work/e1')
    expect(found).toBeTruthy()
    expect(found?.username).toBe('alice')
  }, 60_000)

  it('详情：默认不含密码，显式请求才返回', async () => {
    const plain = await showEntry(CLI, db, secret(), 'work/e1')
    expect(plain.title).toBe('e1')
    expect(plain.password).toBeUndefined()

    const withPw = await showEntry(CLI, db, secret(), 'work/e1', { withPassword: true })
    expect(withPw.password).toBe(ENTRY_PW)
  }, 60_000)

  it('readPassword 只返回密码值', async () => {
    expect(await readPassword(CLI, db, secret(), 'work/e1')).toBe(ENTRY_PW)
  }, 60_000)

  it('编辑：改用户名与密码', async () => {
    await editEntry(CLI, db, secret(), 'work/e1', { username: 'bob', password: 'entry-secret-2' })
    const d = await showEntry(CLI, db, secret(), 'work/e1', { withPassword: true })
    expect(d.username).toBe('bob')
    expect(d.password).toBe('entry-secret-2')
  }, 60_000)

  it('删除：索引里不再出现（进回收站）', async () => {
    await removeEntry(CLI, db, secret(), 'work/e1')
    const idx = await buildIndex(CLI, db, secret())
    expect(idx.entries.find((e) => e.path === 'work/e1')).toBeUndefined()
  }, 60_000)
})

describe('normalizeGroup', () => {
  it('去空白、去重复斜杠、去首尾斜杠', () => {
    expect(normalizeGroup(' Work ')).toBe('Work')
    expect(normalizeGroup('//Work//邮箱//')).toBe('Work/邮箱')
    expect(normalizeGroup('')).toBe('')
    expect(normalizeGroup('   ')).toBe('')
  })

  it('拒绝 . 与 ..', () => {
    expect(() => normalizeGroup('Work/../etc')).toThrow()
    expect(() => normalizeGroup('./Work')).toThrow()
  })
})

describe('sanitizeTitle / uniqueTitle', () => {
  it('标题里的 / 与 \\ 换成空格（否则会被当成层级分隔）', () => {
    expect(sanitizeTitle('a/b\\c')).toBe('a b c')
    expect(sanitizeTitle('  多  空格\n换行 ')).toBe('多 空格 换行')
  })

  it('超长标题截断到 TITLE_MAX', () => {
    expect(sanitizeTitle('x'.repeat(200)).length).toBe(60)
  })

  it('没重名时原样返回', () => {
    expect(uniqueTitle(new Set(['浏览器/别的']), '浏览器', 'GitHub')).toBe('GitHub')
  })

  /**
   * 用户报过的 bug：同一个站点存第二个账号，页面标题一样 → `add` 撞路径直接失败，
   * 扩展里只看到「本地处理失败」。重名必须自动加后缀，不能让写入失败。
   */
  it('重名依次加 (2)/(3)，并跳过已被占用的序号', () => {
    const taken = new Set(['浏览器/GitHub', '浏览器/GitHub (2)', '浏览器/GitHub (4)'])
    expect(uniqueTitle(taken, '浏览器', 'GitHub')).toBe('GitHub (3)')
  })

  it('加后缀后仍不超过 TITLE_MAX', () => {
    const base = 'x'.repeat(60)
    const got = uniqueTitle(new Set([`浏览器/${base}`]), '浏览器', base)
    expect(got.endsWith(' (2)')).toBe(true)
    expect(got.length).toBeLessThanOrEqual(60)
  })

  it('根组（group 为空）时按裸标题查重', () => {
    expect(uniqueTitle(new Set(['GitHub']), '', 'GitHub')).toBe('GitHub (2)')
  })
})

describe.skipIf(!enabled)('分组与移动（真实 CLI）', () => {
  const db = join(mkdtempSync(join(tmpdir(), 'kp-grp-')), 'v.kdbx')
  const secret = (): Buffer => Buffer.from(PW, 'utf8')

  beforeAll(async () => {
    const r = await createDatabase(CLI, db, PW)
    expect(r.ok).toBe(true)
    await addEntry(CLI, db, secret(), {
      group: '',
      title: 'root-entry',
      username: 'bob',
      password: 'pw-root-1',
      url: 'https://root.example.com',
      notes: '根组条目的备注 noteline-root',
    })
  }, 90_000)

  it('新建分组：成功，且重复创建幂等', async () => {
    await createGroup(CLI, db, secret(), ' Work ')
    await createGroup(CLI, db, secret(), 'Work') // 第二次不应抛错
    await createGroup(CLI, db, secret(), 'Work/邮箱')

    const idx = await buildIndex(CLI, db, secret())
    expect(idx.entries.some((e) => e.path === 'root-entry')).toBe(true)
  }, 90_000)

  it('移动条目：目标组存在 / 不存在都能落位，路径随之变化', async () => {
    await addEntry(CLI, db, secret(), {
      group: '',
      title: 'movable',
      username: 'u',
      password: 'pw-move-1',
      url: '',
      notes: '',
    })

    const p1 = await moveEntry(CLI, db, secret(), 'movable', 'Work')
    expect(p1).toBe('Work/movable')

    // 目标组不存在 → 先 mkdir
    const p2 = await moveEntry(CLI, db, secret(), 'Work/movable', 'NewGroup/Sub')
    expect(p2).toBe('NewGroup/Sub/movable')

    // 移回根组：第三参数传空串
    const p3 = await moveEntry(CLI, db, secret(), 'NewGroup/Sub/movable', '')
    expect(p3).toBe('movable')

    const idx = await buildIndex(CLI, db, secret())
    expect(idx.entries.find((e) => e.title === 'movable')?.group).toBe('')
  }, 120_000)

  it('删除分组：整组连同条目进回收站（不报错）', async () => {
    await addEntry(CLI, db, secret(), {
      group: 'ToDelete',
      title: 'inside',
      username: '',
      password: 'pw-del-1',
      url: '',
      notes: '',
    })

    await removeGroup(CLI, db, secret(), 'ToDelete')

    const idx = await buildIndex(CLI, db, secret())
    expect(idx.entries.some((e) => e.path === 'ToDelete/inside')).toBe(false)
    // 实测回收站首段是「回收站」（随系统语言），只断言"不再在原位"
  }, 90_000)

  it('搜索：能用备注关键词命中，且结果不含前导斜杠', async () => {
    const hits = await searchEntries(CLI, db, secret(), 'noteline-root')
    expect(hits).toContain('root-entry')
    expect(hits.every((h) => !h.startsWith('/'))).toBe(true)
  }, 90_000)

  it('搜索：无结果时返回空数组（不是抛错）', async () => {
    const hits = await searchEntries(CLI, db, secret(), 'zzz-not-exist-9f3a')
    expect(hits).toEqual([])
  }, 90_000)

  it('搜索：空关键词被拒', async () => {
    await expect(searchEntries(CLI, db, secret(), '   ')).rejects.toThrow()
  })

  it('回收站里再删一次 = 彻底删除（v1.32 起由主进程自动补删）', async () => {
    await addEntry(CLI, db, secret(), {
      group: 'PurgeTest',
      title: 'doomed',
      username: '',
      password: 'pw-doomed',
      url: '',
      notes: '',
    })
    await removeEntry(CLI, db, secret(), 'PurgeTest/doomed')

    // v1.34 起回收站条目不进 entries，只留在 buried 里（供删除动作补删）
    const afterDelete = await buildIndex(CLI, db, secret())
    expect(afterDelete.entries.find((e) => e.title === 'doomed')).toBeFalsy()
    const inBin = afterDelete.buried.find((p) => p.endsWith('/doomed'))
    expect(inBin).toBeTruthy()
    // 回收站组名随系统语言（中文实测「回收站」）
    expect(inBin!).toMatch(/回收站|recycle|trash/i)

    await removeEntry(CLI, db, secret(), inBin!)

    const afterPurge = await buildIndex(CLI, db, secret())
    expect(afterPurge.buried.find((p) => p.endsWith('/doomed'))).toBeFalsy()
    expect(afterPurge.entries.find((e) => e.title === 'doomed')).toBeFalsy()
  }, 120_000)
})

describe.skipIf(!enabled)('重命名分组（真实 CLI）', () => {
  const db = join(mkdtempSync(join(tmpdir(), 'kp-rename-')), 'v.kdbx')
  const secret = (): Buffer => Buffer.from(PW, 'utf8')

  beforeAll(async () => {
    const r = await createDatabase(CLI, db, PW)
    expect(r.ok).toBe(true)
    await addEntry(CLI, db, secret(), { group: 'Old', title: 'e1', username: 'u', password: 'p1', url: '', notes: '' })
    await addEntry(CLI, db, secret(), { group: 'Old/Sub', title: 'e2', username: 'u', password: 'p2', url: '', notes: '' })
    await createGroup(CLI, db, secret(), 'Empty')
    await createGroup(CLI, db, secret(), 'Taken')
  }, 150_000)

  it('含子组的分组：条目与子组整体搬迁，旧组消失', async () => {
    const before = await buildIndex(CLI, db, secret())
    const res = await renameGroup(CLI, db, secret(), 'Old', 'New', before.entries)
    expect(res.moved).toBe(2)

    const after = await buildIndex(CLI, db, secret())
    const paths = after.entries.map((e) => e.path)
    expect(paths).toContain('New/e1')
    expect(paths).toContain('New/Sub/e2')
    expect(paths.some((p) => p.startsWith('Old/'))).toBe(false)
  }, 180_000)

  it('空分组也能改名', async () => {
    const before = await buildIndex(CLI, db, secret())
    const res = await renameGroup(CLI, db, secret(), 'Empty', 'Renamed1', before.entries)
    expect(res.moved).toBe(0)

    const after = await buildIndex(CLI, db, secret())
    expect(after.entries.some((e) => e.group === 'Renamed1')).toBe(false) // 空组不会出现在索引里
  }, 120_000)

  it('目标已存在时拒绝（不做静默合并）', async () => {
    const before = await buildIndex(CLI, db, secret())
    await expect(renameGroup(CLI, db, secret(), 'New', 'Taken', before.entries)).rejects.toThrow(/已存在/)
  }, 60_000)

  it('不能改名成自己的子分组', async () => {
    const before = await buildIndex(CLI, db, secret())
    await expect(renameGroup(CLI, db, secret(), 'New', 'New/Sub2', before.entries)).rejects.toThrow()
  }, 60_000)

  it('进度回调会报告 done/total', async () => {
    const before = await buildIndex(CLI, db, secret())
    const seen: Array<[number, number]> = []
    await renameGroup(CLI, db, secret(), 'New', 'Newer', before.entries, undefined, (done, total) => {
      seen.push([done, total])
    })
    expect(seen.length).toBeGreaterThan(0)
    expect(seen[seen.length - 1]).toEqual([2, 2])
  }, 180_000)
})
