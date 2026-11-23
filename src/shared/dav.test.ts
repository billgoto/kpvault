import { describe, expect, it } from 'vitest'
import { DAV_PROVIDERS, DEFAULT_DAV_URL, providerOf } from './dav'

/**
 * 服务商预设改成了"快捷填入 + 地址为准"（v0.4.1）：
 * `providerOf` 负责把配置里的地址映射回下拉项，映射错了界面会显示成空白，
 * 用户会以为自己没配过。
 */
describe('providerOf', () => {
  it('命中预置（含尾斜杠差异）', () => {
    expect(providerOf(DEFAULT_DAV_URL)?.label).toBe('坚果云')
    expect(providerOf(`${DEFAULT_DAV_URL}/`)?.label).toBe('坚果云')
    expect(providerOf('https://webdav.pcloud.com')?.label).toBe('pCloud')
  })

  it('自建地址（NAS / Nextcloud / OpenList）不算预置', () => {
    expect(providerOf('https://192.168.1.50:5006')).toBeUndefined()
    expect(providerOf('https://cloud.example.com/remote.php/dav/files/me')).toBeUndefined()
    expect(providerOf('http://127.0.0.1:5244/dav')).toBeUndefined()
  })

  it('空地址不算预置（否则下拉会显示成第一个选项，误导用户）', () => {
    expect(providerOf('')).toBeUndefined()
    expect(providerOf('   ')).toBeUndefined()
  })

  it('「自定义」那一项本身不参与匹配（url 为空）', () => {
    const custom = DAV_PROVIDERS.find((p) => p.url === '')
    expect(custom).toBeTruthy()
    expect(custom?.labelEn).toContain('Custom')
  })
})
