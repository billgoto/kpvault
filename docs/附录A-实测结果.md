# 附录 A 实测结果

- 执行时间：2026-11-12T04:28:28.149Z
- CLI：`D:/Portable/KeePassXC-2.8.0-x64/keepassxc-cli.exe`
- 临时库目录：`C:\Users\GaoBiao\AppData\Local\Temp\kp-probe-RRracH`
- 全部使用测试假密码，报告不含任何真实凭据。

## 结论表

| 编号 | 项目 | 结论 | 证据 |
| :--- | :--- | :--- | :--- |
| A-10 | --version 输出格式 | ✅ | stdout="keepassxc-cli 2.8.0" code=0 enc=utf8/utf8 |
| A-18 | db-create -p 的 stdin 序列 | ✅ | 密码需写 2 次（要二次确认） |
| A-1 | add -p 的 stdin 序列（主密码 + 条目密码） | ✅ | 需写 2 行：主密码 + 条目密码（不重复确认）；mkdir code=0（分组须预先存在） |
| A-4 | export -f csv 的列顺序 | ✅ | 10 列：Group \| Title \| Username \| Password \| URL \| Notes \| TOTP \| Icon \| Last Modified \| Created
（数据 1 行；列数一致=true） |
| A-5 | export 是否输出明文受保护字段 | ✅ | password 列为明文且等于写入值（无需额外开关） |
| A-6 | export 的 group+title 与 show 的 entry 参数是否同构 | ✅ | 根组名="密码"；可用形式 "web/x1"（预期 "web/x1"）；尝试：web/x1 → 0 |
| A-2 | edit -p 的 stdin 序列 | ✅ | 需写 2 行（不重复确认），目标 "web/x1" |
| A-3 | rm 是否需要 y 确认 | ✅ | 不需要确认（只写主密码即成功） |
| A-20a | mv 到已有同名条目的分组 | ✅ | mv 未报错；结果条目=g2:same, g2:same, 回收站/g1:child；出现同名重复 1 条 → 允许同名，不覆盖 |
| A-20b | rmdir 非空分组 | ✅ | 允许删除非空组；剩余条目=g2:same, g2:same, 回收站/g1:child |
| A-21 | 回收站的实际组名（是否本地化） | ✅ | 回收站组名="回收站"（相对根组）；ls 该组 code=0，内容="victim" |
| A-11 | 中文路径 / 条目名 / URL | ✅ | 建库 ok；add code=0；export 中能读回中文条目；编码=utf8/utf8 |
| A-12 | clip 在非交互 shell 可用性 | ✅ | 可用（可考虑替代 Electron 剪贴板） |
| A-19 | db-edit -p 的 stdin 序列 | ✅ | 需写 3 行（新密码要重复确认）；新密码可解锁 |
| A-18b | db-create 带 --set-key-file | ✅ | 密钥文件自动生成；不带 -k → code=1；带 -k → code=0 |
| A-9 | 错误场景的 stderr 原文 | ✅ | 错密码(code 1)"输入密码以解锁 C:\Users\GaoBiao\AppData\Local\Temp\kp-probe-RRracH\b.kdbx： 读取数据库时出错：输入的凭据无效，请重试。 "｜不存在(code 1)"打开数据库文件 C:\Users\GaoBiao\AppData\Local\Temp\kp-probe-RRracH\nope.kdbx 失败：文件未找到"｜损坏(code 1)"输入密码以解锁 C:\Users\GaoBiao\AppData\Local\Temp\kp-probe-RRracH\corrupt.kdbx： 读取数据库时出错：不是一个 Ke"｜错密钥(code 1)"输入密码以解锁 C:\Users\GaoBiao\AppData\Local\Temp\kp-probe-RRracH\b.kdbx： 无法加载密钥文件 C:\Users\GaoB" |
| A-9b | 错误信息是否受 LANG/LC_ALL 影响 | ✅ | 默认输出中文；LANG=en 后仍是中文（不可强制英文） |
| A-8 | merge -d 的输出格式（判定"无变更"） | ✅ | 有差异 code=0："已添加: '/密码/g'/'b1' [{5dc95be7-33fc-47d0-86a3-2820da6d13e8}] 合并操作未修改数据库。"｜自比 code=0："合并操作未修改数据库。" |
| A-38 | `export -f csv` 是否包含回收站条目 | ✅ | **包含**：条目删进回收站后 Group 列变成「密码/回收站」，照常导出（code=0）。所以「回收站条目不显示」必须由 `parseExportCsv` 自己按组名剔除，不能指望 CLI 过滤 |
| A-39 | `rmdir` 非空组（A-20b 补充） | ✅ | 不报错；整组连同条目一起进「回收站/原组路径」，条目内容保留在回收站里（所以只删一次 = 假删除） |
| A-40 | Chrome 外部协议确认框挂在哪 | ✅ | **页面级模态**，挂在发起导航的那个标签页上。`chrome.tabs.create({ active:false })` 时用户完全看不到（只有把标签顶到前台才显示）——扩展拉起应用必须处理这一点 |
| A-41 | Electron 45 `safeStorage` 密文格式（排查用） | ✅ | `tokenEnc` 解码后是 `v10` + AES-256-GCM（nonce 12 + 密文 + tag 16）；AES key 在 `{userData}/Local State` 的 `os_crypt.encrypted_key`（DPAPI 保护）。直接对密文调 `CryptUnprotectData` 报错 13 |
| A-42 | 打包版有没有控制台 | ✅ | 没有。`console.*` 在安装版看不到，诊断信息（如"索引为什么是空的"）必须落盘才有办法远程排查 |

## 原始输出（截断）

### A-10 --version 输出格式

```json
{"code":0,"ms":91,"timedOut":false,"stdout":"keepassxc-cli 2.8.0\r\n","stderr":"","enc":"utf8/utf8"}
```

### A-18 db-create -p 的 stdin 序列

```json
{"seq":2,"stderr":"输入用于加密数据库的密码（可选）：\r\n重复密码：\r\n","stdout":"已成功创建新数据库。\r\n"}
```

### A-1 add -p 的 stdin 序列（主密码 + 条目密码）

```json
{"seq":2,"mkdirCode":0,"stderr":"输入密码以解锁 C:\\Users\\GaoBiao\\AppData\\Local\\Temp\\kp-probe-RRracH\\b.kdbx：\r\n\r\n","stdout":"输入新条目的密码：已成功添加条目 x1。\r\n"}
```

### A-4 export -f csv 的列顺序

```json
{"header":["Group","Title","Username","Password","URL","Notes","TOTP","Icon","Last Modified","Created\r"],"firstRow":["密码/web","x1","u1","Probe-Entry-2026","https://x.example","a,b \"quoted\" 第二行","","0","2026-11-12T04:28:12Z","2026-11-12T04:28:12Z\r"],"dataLen":1}
```

### A-5 export 是否输出明文受保护字段

```json
{"cellLength":16,"matchesWritten":true}
```

### A-6 export 的 group+title 与 show 的 entry 参数是否同构

```json
{"candidates":["web/x1","/web/x1","密码/web/x1","x1"],"tried":["web/x1 → 0"],"rootName":"密码","lsOut":"web/\nweb/x1"}
```

### A-2 edit -p 的 stdin 序列

```json
{"seq":2,"target":"web/x1","stderr":"输入密码以解锁 C:\\Users\\GaoBiao\\AppData\\Local\\Temp\\kp-probe-RRracH\\b.kdbx：\r\n\r\n"}
```

### A-3 rm 是否需要 y 确认

```json
{"stderr":"输入密码以解锁 C:\\Users\\GaoBiao\\AppData\\Local\\Temp\\kp-probe-RRracH\\c.kdbx：\r\n"}
```

### A-20a mv 到已有同名条目的分组

```json
{"code":0,"stderr":"输入密码以解锁 C:\\Users\\GaoBiao\\AppData\\Local\\Temp\\kp-probe-RRracH\\d1.kdbx：\r\n","state":["g2:same","g2:same","回收站/g1:child"],"dup":["g2:same"]}
```

### A-20b rmdir 非空分组

```json
{"code":0,"stderr":"输入密码以解锁 C:\\Users\\GaoBiao\\AppData\\Local\\Temp\\kp-probe-RRracH\\d1.kdbx：\r\n","state":["g2:same","g2:same","回收站/g1:child"]}
```

### A-21 回收站的实际组名（是否本地化）

```json
{"groups":["回收站"],"dataLen":1,"rootName":"密码","lsCode":0}
```

### A-11 中文路径 / 条目名 / URL

```json
{"addCode":0,"addErr":"输入密码以解锁 C:\\Users\\GaoBiao\\AppData\\Local\\Temp\\kp-probe-RRracH\\中文目录\\密码库.kdbx：\r\n\r\n","enc":"utf8/utf8","header":["Group","Title","Username","Password","URL","Notes","TOTP","Icon","Last Modified","Created\r"]}
```

### A-12 clip 在非交互 shell 可用性

```json
{"code":0,"stderr":"输入密码以解锁 C:\\Users\\GaoBiao\\AppData\\Local\\Temp\\kp-probe-RRracH\\b.kdbx：\r\n"}
```

### A-19 db-edit -p 的 stdin 序列

```json
{"seq":3,"verified":true,"stderr":"输入密码以解锁 C:\\Users\\GaoBiao\\AppData\\Local\\Temp\\kp-probe-RRracH\\f1.kdbx：\r\n输入用于加密数据库的密码（可选）：\r\n重复密码：\r\n"}
```

### A-18b db-create 带 --set-key-file

```json
{"keyExists":true,"noKeyCode":1,"withKeyCode":0}
```

### A-9 错误场景的 stderr 原文

```json
{"wrong":{"code":1,"err":"输入密码以解锁 C:\\Users\\GaoBiao\\AppData\\Local\\Temp\\kp-probe-RRracH\\b.kdbx：\r\n读取数据库时出错：输入的凭据无效，请重试。\r\n如果此现象重复发生，可能您的数据库文件已损坏。\r\n"},"missing":{"code":1,"err":"打开数据库文件 C:\\Users\\GaoBiao\\AppData\\Local\\Temp\\kp-probe-RRracH\\nope.kdbx 失败：文件未找到\r\n"},"corrupt":{"code":1,"err":"输入密码以解锁 C:\\Users\\GaoBiao\\AppData\\Local\\Temp\\kp-probe-RRracH\\corrupt.kdbx：\r\n读取数据库时出错：不是一个 KeePass 数据库。\r\n"},"badKey":{"code":1,"err":"输入密码以解锁 C:\\Users\\GaoBiao\\AppData\\Local\\Temp\\kp-probe-RRracH\\b.kdbx：\r\n无法加载密钥文件 C:\\Users\\GaoBiao\\AppData\\Local\\Temp\\kp-probe-RRracH\\no-such.keyx：系统找不到指定的文件。\r\n"}}
```

### A-9b 错误信息是否受 LANG/LC_ALL 影响

```json
{"zh":"输入密码以解锁 C:\\Users\\GaoBiao\\AppData\\Local\\Temp\\kp-probe-RRracH\\b.kdbx：\n读取数据库时出错：输入的凭据无效，请重试。\n如果此现象重复发生，可能您的数据库文件已损坏。","en":"输入密码以解锁 C:\\Users\\GaoBiao\\AppData\\Local\\Temp\\kp-probe-RRracH\\b.kdbx：\n读取数据库时出错：输入的凭据无效，请重试。\n如果此现象重复发生，可能您的数据库文件已损坏。"}
```

### A-8 merge -d 的输出格式（判定"无变更"）

```json
{"diff":{"code":0,"out":"\t已添加: '/密码/g'/'b1' [{5dc95be7-33fc-47d0-86a3-2820da6d13e8}]\r\n合并操作未修改数据库。\r\n","err":"输入密码以解锁 C:\\Users\\GaoBiao\\AppData\\Local\\Temp\\kp-probe-RRracH\\m1.kdbx：\r\n"},"same":{"code":0,"out":"合并操作未修改数据库。\r\n","err":"输入密码以解锁 C:\\Users\\GaoBiao\\AppData\\Local\\Temp\\kp-probe-RRracH\\m1.kdbx：\r\n"}}
```
