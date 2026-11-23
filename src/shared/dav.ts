/**
 * WebDAV 服务商预设。
 *
 * 界面上是**下拉框**（只列这些），不再让用户手打地址：
 * 地址里打错一个字符，回来的 401 / 404 / DNS 失败对用户没有任何可操作性，
 * 而自用场景实际只有坚果云一家。
 *
 * 以后要加别家（Nextcloud、群晖…）只往这个数组里加一条即可；
 * 若哪天真需要"任意地址"，再加一个「自定义…」选项，不要退回成纯输入框。
 */
export interface DavProvider {
  /** 下拉框里显示的名字（中文） */
  label: string
  /** 英文界面下的名字；品牌名不强求翻译，但要能读 */
  labelEn: string
  /** 写进配置的地址 */
  url: string
}

export const DEFAULT_DAV_URL = 'https://dav.jianguoyun.com/dav'

export const DAV_PROVIDERS: DavProvider[] = [{ label: '坚果云', labelEn: 'Nutstore', url: DEFAULT_DAV_URL }]
