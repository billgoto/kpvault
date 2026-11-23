/**
 * WebDAV 服务商预设。
 *
 * 下拉框里的三项是**快捷填入**，不是白名单：真正的地址永远由下面那个输入框决定。
 * 为什么改成这样（v0.4.1）：
 *  - 自建/家用的地址是 `https://192.168.x.x:5006`、`https://域名/remote.php/dav/files/<用户名>`
 *    这类**没法预置**的值，只留固定下拉等于把 NAS 用户挡在门外；
 *  - 但地址全手打又容易错（少个 `/dav`、端口写错），所以保留坚果云/pCloud 两条预置做示范。
 */
export interface DavProvider {
  /** 下拉框里显示的名字（中文） */
  label: string
  /** 英文界面下的名字；品牌名不强求翻译，但要能读 */
  labelEn: string
  /** 快捷填入的地址；空串表示这一项只是"自定义"入口，不填任何东西 */
  url: string
}

export const DEFAULT_DAV_URL = 'https://dav.jianguoyun.com/dav'

export const DAV_PROVIDERS: DavProvider[] = [
  { label: '坚果云', labelEn: 'Nutstore', url: DEFAULT_DAV_URL },
  { label: 'pCloud', labelEn: 'pCloud', url: 'https://webdav.pcloud.com' },
  {
    label: '自定义地址（NAS / Nextcloud / 自建）',
    labelEn: 'Custom address (NAS / Nextcloud / self-hosted)',
    url: '',
  },
]

/** 下拉框用：地址命中预置就返回该项，否则算"自定义" */
export function providerOf(url: string): DavProvider | undefined {
  const u = (url ?? '').trim().replace(/\/+$/, '')
  if (!u) return undefined
  return DAV_PROVIDERS.find((p) => p.url && p.url.replace(/\/+$/, '') === u)
}
