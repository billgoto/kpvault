# KPVault — Releases

**KPVault 是 [KeePassXC](https://keepassxc.org/) 的 Windows 桌面界面层**：加解密、读写库、合并库全部交给本机已安装的 `keepassxc-cli`，应用只负责「平时怎么用它」——搜条目、一键复制、写前自动备份、WebDAV 多机同步、在浏览器登录框里直接填进去。库文件始终是**标准的 `.kdbx`**，随时能用 KeePassXC 官方客户端或其它 KeePass 工具打开。

> 本仓库只存放**发布资产**（安装包 + 更新清单），不含源码。
> 源码在 Gitee：[gitee.com/goobill/kpvault](https://gitee.com/goobill/kpvault) · 使用说明见源码仓库的 README。

---

## 下载

| 文件 | 说明 | 大小 |
| :--- | :--- | ---: |
| [**KPVault-Setup.exe**](https://github.com/billgoto/kpvault-releases/releases/latest/download/KPVault-Setup.exe) | 应用安装包（Windows x64 / NSIS） | 114,894,889 B |
| [**KeePassXC-2.8.0-x64.zip**](https://github.com/billgoto/kpvault-releases/releases/latest/download/KeePassXC-2.8.0-x64.zip) | 运行必需组件（KeePassXC portable，**★ 官方原版**，未做任何修改） | 70,348,471 B |
| [update.json](https://github.com/billgoto/kpvault-releases/releases/latest/download/update.json) | 客户端自动更新用的清单，一般不需要手动下载 | — |

> 链接里的 `latest` 是固定 tag，附件名也固定，所以上面两条**永久有效**，始终指向当前版本。当前版本：**0.4.2**（2026-11-30）。

**两个文件都要。** 应用刻意不打包 KeePassXC，只作为界面调用它。请先把 `KeePassXC-2.8.0-x64.zip` 解压到一个固定目录（例如 `D:\Portable\KeePassXC-2.8.0-x64`），再装应用——首次启动会探测 `keepassxc-cli`，找不到时手动指向那个目录即可。也可以直接从 [KeePassXC 官网](https://keepassxc.org/download/) 安装（**≥ 2.7.0**，推荐 2.8.0）。

## 校验（可选）

下载后可以核对哈希，确认文件在传输中没被篡改：

| 文件 | SHA-256 |
| :--- | :--- |
| `KPVault-Setup.exe`（0.4.2） | `0f4a455457fb0749d33294a4aaf3507f23247e76b8ff82e4580aa6a4baab8819` |
| `KeePassXC-2.8.0-x64.zip` | `48ff4f088e9ce70e241da1270e5081528dba77c38b17dae4aa6690ffc50fc828` |

```powershell
Get-FileHash .\KPVault-Setup.exe -Algorithm SHA256
```

## 这个版本能做什么

| 能力 | 说明 |
| :--- | :--- |
| 条目与分组 | 新建/编辑/移动/删除；分组一层、可收起展开；实时搜索标题·用户名·URL·分组，`Ctrl+C` 直接复制当前条目密码 |
| 随机密码生成 | 默认 20 位、8–64 可调、可关符号、排除 `I l 1 O 0`，四类字符各至少一个 |
| 自动备份 | **每次写入前**自动备份留 20 份，每 7 天随机抽检一份能否解密，坏了在主界面常驻告警；恢复前先试读、并另存当前库 |
| WebDAV 同步 | 坚果云 / pCloud / 群晖·飞牛等 NAS / Nextcloud / 自建。写后自动上传、定时比对远端；两端都改过时存冲突副本，支持条目级合并 |
| 浏览器自动填充 | 自研 MV3 扩展 + 本地桥（`127.0.0.1:47823` + 配对令牌）；弹窗列表、页面浮层、**右键菜单三层账号树**三种入口；登录表单在 iframe 里也支持 |
| 会话保护 | 空闲 1/5/15/30 分钟自动锁（默认 5）、休眠/锁屏/切走/系统时间跳变即锁；主密码只在主进程内存里，锁定即零化 |
| CSV 导入导出 | 中英文表头、列序无关、自动识别分隔符与 GBK/UTF-8；重名不覆盖；分组层级一并还原 |
| 托盘与快捷键 | 关窗最小化到托盘、可选全局呼出快捷键；托盘菜单**不显示任何条目内容** |

完整功能与配置步骤见源码仓库的 README。

## 安装的硬前提

1. **安装包不含 KeePassXC** —— 见上面的「两个文件都要」。
2. **主密码不保存在任何地方，也找不回来** —— 忘记就等于永久失去这个库，备份同样是加密的，一样解不开。
3. **安装包没有代码签名**，Windows SmartScreen 可能提示「未知发布者」。应用**不会自动下载或安装更新**，只在顶栏提示有新版本，由你自己下载覆盖安装。

升级不会丢库：密码库固定在 `%APPDATA%\KPVault\data\main.kdbx`，升级与卸载都不删除它。

## 凭什么信它

**本项目未经过第三方安全审计**，不要求你相信任何一句宣传。以下都能自己验证：

- **拔掉网线**后应用照常可用（搜索、编辑、复制、备份、填充），除 WebDAV 同步与检查更新外无对外请求。
- 用 **KeePassXC 官方客户端**打开同一个 `main.kdbx`，条目应与应用内完全一致——KPVault 不做格式转换。
- 你随时可以不用它：库是标准 KeePass 格式，**卸载不损失任何数据**。

完整的安全模型、已知弱点（含无代码签名、令牌是唯一门槛等）和漏洞报告渠道见源码仓库的
[SECURITY.md](https://gitee.com/goobill/kpvault/blob/master/SECURITY.md)。

## 更新说明

每个版本的面向用户说明在对应 Release 的正文里；仓库里的 [CHANGELOG.md](https://gitee.com/goobill/kpvault/blob/master/CHANGELOG.md) 是完整记录（源码仓库根目录）。

客户端检查更新只认一个地址（写死在代码里、域名白名单固定）：

```
https://github.com/billgoto/kpvault-releases/releases/latest/download/update.json
```

## 许可证

**GNU General Public License v3.0（`GPL-3.0-only`）**，本仓库分发的 `KPVault-Setup.exe` 与其对应源码同为此许可。

Copyright (C) 2026 goo

- 安装包分发受 GPL 约束：对应源码见 [gitee.com/goobill/kpvault](https://gitee.com/goobill/kpvault)，或按 GPL v3 §6 联系作者获取。许可证全文见源码仓库根目录的 `LICENSE`。
- **本仓库不分发 KeePassXC 及其 Qt 依赖**：`KeePassXC-2.8.0-x64.zip` 是 KeePassXC 官方的未修改原件，其名称、图标与代码归 KeePassXC 项目所有，使用与分发遵守其自身许可（GPL-2.0 / GPL-3.0 双许可）。
- 浏览器填充扩展是自研实现，不使用 KeePassXC-Browser 官方扩展或协议。
- 第三方组件：Vue、Pinia（MIT）；Electron、electron-vite、electron-builder、Vite、TypeScript（MIT / BSD 系，与 GPL v3 兼容）。Electron 分发的 Chromium、Node.js 等运行时保留各自原始许可，详见安装目录内的 `LICENSES.chromium.html` 与 `LICENSE.electron.txt`。

> **本项目不提供任何形式的商业支持或企业授权。** 如贵司合规政策不接受 GPL-3.0，请勿使用；若需要非 GPL 授权，请联系作者单独协商（作者保留该权利）。
