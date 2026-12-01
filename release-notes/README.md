# 发布仓库（GitHub `kpvault-releases`）的 README 与 About

GitHub 上的发布仓库 `billgoto/kpvault-releases` 只存发布资产（安装包、KeePassXC portable、`update.json`），本目录保存要贴到那边的文件。

## 文件

| 文件 | 用途 |
| :--- | :--- |
| `releases-repo-README.md` | 发布仓库根目录 `README.md` 的内容，整份复制过去即可 |

## 怎么贴

1. 打开 <https://github.com/billgoto/kpvault-releases>（网络不通时先解决代理；本机 `git` 访问 GitHub 会报 `CONNECT tunnel failed, response 502`）。
2. 点 `README.md` → 铅笔图标 → 全选删掉旧内容 → 粘贴 `releases-repo-README.md` 全文 → Commit。
   若仓库里还没有 README，点 `Add file → Create new file`，文件名 `README.md`。
3. 点仓库页右上角 **⚙ About**：
   - **Description**：`KPVault — KeePassXC 的 Windows 桌面界面层（发布资产：安装包 / KeePassXC 组件 / update.json）。源码在 Gitee。`
   - **Website**：`https://gitee.com/goobill/kpvault`
   - **Topics**：`keepass` `keepassxc` `password-manager` `electron` `windows` `webdav` `browser-extension`
   - 不需要选 License（本仓库是资产分发页，协议在源码仓库声明；README 里已写明 GPL-3.0-only）。

## 需要随版本更新的内容

README 里这几处是**写死的当前值**，发新版时要一起改：

| 位置 | 内容 |
| :--- | :--- |
| 下载表上方 | `当前版本：**0.4.2**（2026-11-30）` ← 注意：这是**已发布**版本，不是 `package.json` 里的版本。0.4.3 尚未打包发版，所以仍写 0.4.2 |
| 下载表「大小」列 | `KPVault-Setup.exe` 的字节数 |
| 校验表 | `KPVault-Setup.exe` 的 SHA-256 |

取值命令（发版后跑一次）：

```bash
ls -l dist/KPVault-<ver>-setup.exe
sha256sum dist/KPVault-<ver>-setup.exe
# update.json 里的 platforms.win32-x64.{size,sha256} 与上面两项一致
```

`KeePassXC-2.8.0-x64.zip` 的大小与哈希是固定的（官方未修改原件），不随版本变。
