/**
 * 主进程侧文案（托盘、原生对话框、IPC 返回值、CLI 领域错误）。
 * 渲染层也有同名概念，但键**不复用**：两边由不同的代码求值，混用迟早会张冠李戴。
 */
export const main = {
  // ---- 通用 / 写闸门 ----
  'common.locked': '请先解锁',
  'common.unknownError': '未知错误',
  'common.operationFailed': '操作失败',
  'ipc.internalError': '内部错误',
  'ipc.staleBeforeWrite': '数据库已在其他设备更新，请先重新载入后再修改',
  'ipc.backupFailedAbort': '备份失败，操作已中止（不会在没有备份的情况下改库）',
  'ipc.writeVerifyFailed': '写入后校验失败，请从备份恢复',
  'ipc.renameProgress': '正在重命名分组（逐条移动）',

  // ---- 托盘 / 应用菜单 ----
  'tray.show': '显示主窗口',
  'tray.showLocked': '显示主窗口（未解锁）',
  'tray.lock': '锁定',
  'tray.openVaultFolder': '打开库所在目录',
  'tray.shortcut': '全局快捷键（{accelerator}）',
  'tray.quit': '退出',
  'tray.tooltipUnlocked': 'KPVault — 已解锁',
  'tray.tooltipLocked': 'KPVault — 已锁定',
  'menu.file': '文件',
  'menu.quit': '退出',

  // ---- CLI 定位 / 探测 ----
  'cliMsg.chooseDirTitle': '选择 KeePassXC 目录（解压后的文件夹）',
  'cliMsg.chooseExeTitle': '选择 keepassxc-cli.exe',
  'cliMsg.dirMissingCli': '该目录（及其下一层）里没有 keepassxc-cli.exe，请改用「选择文件」直接指定它',
  'cliMsg.missingDll': '该目录缺少运行库，请重新解压完整的 KeePassXC（不要只复制 exe）',
  'cliMsg.notCli': '这不是 keepassxc-cli',
  'cliMsg.pathMissing': '该路径不存在',
  'cliMsg.cannotRun': '无法执行（{reason}）',
  'cliMsg.versionTooLow': '版本过低（{version}，需 ≥ {min}）',
  'cliMsg.notFound': '未找到 KeePassXC（已尝试配置、常见目录与 PATH）',
  'cliMsg.downloadPageTitle': '打开 KeePassXC 下载页',
  'cliMsg.notProbed': '尚未探测',

  // ---- CLI 领域错误（错误码 → 文案；判定逻辑在 cli/errors.ts，不要动） ----
  'cliError.CLI_NOT_FOUND': '未检测到 KeePassXC，请先安装或手动指定位置',
  'cliError.CLI_PATH_INVALID': '该目录缺少运行库，请选择完整的 KeePassXC 安装目录',
  'cliError.CLI_TIMEOUT': '操作超时，请重试',
  'cliError.CLI_OUTPUT_OVERFLOW': '输出异常过大，操作已中止',
  'cliError.VAULT_NOT_FOUND': '找不到数据库文件，请重新选择',
  'cliError.DB_CORRUPT': '数据库文件已损坏，请从备份恢复',
  'cliError.KEY_FILE_ERROR': '密钥文件无效或缺失',
  'cliError.INVALID_PASSWORD': '主密码错误',
  'cliError.DB_LOCKED': '数据库正被其他程序使用',
  'cliError.INVALID_ARGUMENT': '参数不合法',
  'cliError.UNKNOWN_CLI_ERROR': '操作失败，请查看日志',

  // ---- 建库 / 解锁 ----
  'vaultMsg.createDirFailed': '无法创建数据目录：{dir}。请确认当前 Windows 账户对 %APPDATA% 有写权限',
  'vaultMsg.exists': '数据库已存在：{path}。直接用它解锁即可（无需新建）',
  'vaultMsg.pathFixed': '库位置已固定为 {path}，不支持打开其他位置的库',
  'vaultMsg.createFailed': '建库失败：{error}',
  'vaultMsg.createdButLocked': '数据库已创建，但自动打开失败，请手动解锁',
  'vaultMsg.throttled': '尝试过于频繁，请 {seconds} 秒后再试',

  // ---- 改主密码 ----
  'pwd.needOld': '请填写当前主密码',
  'pwd.tooShort': '新主密码至少 8 位',
  'pwd.same': '新主密码与当前主密码相同',

  // ---- CSV 导入 ----
  'importMsg.pickTitle': '选择要导入的 CSV 文件',
  'importMsg.filterCsv': 'CSV / 文本',
  'importMsg.filterAll': '全部文件',
  'importMsg.tooLarge': '文件过大（{mb} MB），上限 20 MB，请拆分后再导入',
  'importMsg.noneWithReason': '没有可导入的记录（第 {line} 行：{reason}）',
  'importMsg.none': '没有可导入的记录。确认第一行是字段名（需要 name/标题 列），后面每行一条账号',
  'importMsg.readFailed': '读取 CSV 失败',
  'importMsg.noFilePicked': '还没有选中文件，请先选择 CSV 文件',
  'importMsg.badGroup': '目标分组不合法',
  'importMsg.progress': '正在导入（逐条写入，每条约 1 秒）',
  'importMsg.emptyFile': '文件是空的',
  'importMsg.noTitleColumn': '没有找到标题列。第一行必须是字段名，且至少包含 name（标题）列；当前第一行是：{header}',
  'importMsg.emptyHeader': '（空）',
  'importMsg.noTitleNoUrl': '标题为空，且没有 URL 可以兜底',
  'importMsg.tooManyRows': '一次最多导入 {max} 条，请拆分文件后再试',
  'importMsg.writeFailed': '写入失败',

  // ---- CSV 导出 ----
  'exportMsg.dialogTitle': '导出 CSV（明文）',
  'exportMsg.filterCsv': 'CSV 文件',
  'exportMsg.empty': '库里没有可导出的条目（回收站里的不算）',
  'exportMsg.failed': '导出失败',

  // ---- 通用剪贴板 ----
  'ipc.copyEmpty': '文本为空或过长',

  // ---- WebDAV ----
  'davMsg.notUnlocked': '需要先解锁才能拉取远端更新',
  'davMsg.disabled': '未启用 WebDAV 同步',
  'davMsg.incomplete': 'WebDAV 配置不完整',
  'davMsg.noVault': '还没有选择库',
  'davMsg.noPassword': '没有保存 WebDAV 密码',
  'davMsg.needUrlUser': '先填服务器地址和用户名',
  'davMsg.needPassword': '先填 WebDAV 密码（应用密码，不是登录密码）',
  'davMsg.localExists': '本地已有数据库（{path}），不会覆盖',
  'davMsg.remoteMissing': '远端没有找到 {path}，先确认地址和目录',
  'davMsg.remoteTooLarge': '远端文件异常大（{mb} MB），已放弃下载',
  'davMsg.remoteNotDb': '远端那个文件不是 KeePass 数据库（文件头不对）',
  'davMsg.downloadFailed': '下载失败',
  'davMsg.testOk': '连接成功',

  // ---- 浏览器填充桥 ----
  'bridgeMsg.cliUnavailable': 'CLI 或会话不可用',
  'bridgeMsg.emptyToken': '配对令牌为空',
  'bridgeMsg.startFailed': '启动本地桥失败',
  'bridgeMsg.tokenRegenerated': '令牌已更换，需要到扩展里重新配对',
  'bridgeMsg.tokenUndecryptable': '已保存的令牌无法解密，请点「更换」重新生成',
  'bridgeMsg.tokenSystemLocked': '当前系统无法解密令牌，请点「更换」重新生成',
  'bridgeMsg.noTokenToStart': '配对令牌为空，无法启动本地桥（请在设置页点「更换」生成）',
  'bridgeMsg.portInUse': '端口 {port} 已被占用：通常是还有另一个 KPVault 进程在跑（托盘里退出即可）；也可能是别的程序占了端口，请在应用设置里确认端口并与扩展保持一致',
  'bridgeMsg.bindFailed': '无法监听端口 {port}（{code}）：{message}',

  // ---- 原生确认框（浏览器填充） ----
  'dialog.allow': '允许',
  'dialog.deny': '拒绝',
  'dialog.copyTitle': '复制密码请求',
  'dialog.fillTitle': '浏览器填充请求',
  'dialog.allowReveal': '允许把密码发送到浏览器？',
  'dialog.allowCopy': '允许把密码复制到剪贴板？',
  'dialog.allowSave': '允许保存这个登录信息？',
  'dialog.saveAsNew': '将保存为新条目。',
  'dialog.site': '站点：',
  'dialog.username': '用户名：',
  'dialog.entry': '条目：',
  'dialog.copyTtl': '复制后 {seconds} 秒自动从剪贴板清除。',

  // ---- 更新 ----
  'updateMsg.disabled': '未配置更新源',
  'updateMsg.urlNotAllowed': '只允许打开更新源中的 https 链接',

  // ---- 同步 / 合并 / 备份 ----
  'syncMsg.mergeOnlySameDir': '只能合并库同目录下的 .kdbx 副本',
  'syncMsg.copyMissing': '该副本文件已不存在',
  'backupMsg.listFailed': '读取备份目录失败',
  'backupMsg.failed': '备份失败',
  'backupMsg.badId': '备份标识不合法',
  'backupMsg.fileMissing': '该备份文件已不存在',
  'backupMsg.unreadable': '该备份无法解密（可能已损坏，或当时用的是别的主密码），已取消恢复',
  'backupMsg.reasonAuto': '写前自动备份',
  'backupMsg.reasonManual': '手动备份',
  'backupMsg.reasonBeforeMerge': '合并前备份',
  'backupMsg.reasonPreRestore': '恢复前另存',
  'backupMsg.checkUnreadable': '该备份无法解密（可能已损坏，或当时用的是别的主密码）',
  'backupMsg.checkFailed': '校验失败',
  'backupMsg.noVault': '数据库文件不存在，无法备份',
  'backupMsg.fileMissingSrc': '备份文件不存在',
  'backupMsg.currentMissing': '当前数据库文件不存在',

  // ---- 条目 / 分组操作的入参校验（vault/ops.ts） ----
  'opsMsg.changePasswordFailed': '改主密码失败：该版本的 keepassxc-cli 可能不支持 db-edit',
  'opsMsg.titleEmpty': '标题不能为空',
  'opsMsg.titleSlash': '标题不能包含 "/"',
  'opsMsg.groupDot': '分组名不能包含 . 或 ..',
  'opsMsg.groupEmpty': '分组名不能为空',
  'opsMsg.noRootDelete': '不能删除根组',
  'opsMsg.entryPathEmpty': '条目路径为空',
  'opsMsg.searchEmpty': '搜索关键词不能为空',
  'opsMsg.searchTooLong': '搜索关键词过长',
  'opsMsg.noRootRename': '不能重命名根组',
  'opsMsg.newGroupEmpty': '新分组名不能为空',
  'opsMsg.intoOwnChild': '不能把分组改名成它自己的子分组',
  'opsMsg.groupExists': '目标分组「{group}」已存在，请换一个名字',

  // ---- 建库（vault/create.ts） ----
  'createMsg.pathEmpty': '路径为空',
  'createMsg.exists': '该文件已存在，本应用不会覆盖已有数据库',
  'createMsg.exitCode': '退出码 {code}',

  // ---- 导出（vault/export.ts） ----
  'exportMsg.emptyTable': '库里没有条目，导出结果为空',
  'exportMsg.noTitleColumn': '无法识别导出结果的标题列，请检查 keepassxc-cli 版本',

  // ---- WebDAV 同步结果（sync/remote.ts） ----
  'syncMsg.running': '同步进行中',
  'syncMsg.noVault': '还没有可同步的库',
  'syncMsg.pendingConflict': '有待处理的冲突副本：{file}（合并后再同步）',
  'syncMsg.emptyLocalSkipped': '本地库还是空的，已跳过自动上传（避免顶掉其他设备的库）；确需上传请点「立即同步」',
  'syncMsg.created': '远端还没有这个库，已上传',
  'syncMsg.sameBoth': '本地与远端一致',
  'syncMsg.noChanges': '两端都没有变化',
  'syncMsg.uploaded': '已上传本地改动',
  'syncMsg.remoteSame': '远端内容与本地相同',
  'syncMsg.remoteUnreadable': '远端文件无法用当前主密码打开，已放弃覆盖本地',
  'syncMsg.downloaded': '远端有更新，已覆盖本地（旧库已备份）',
  'syncMsg.conflictSaved': '远端已有一个内容不同的库（可能来自其他电脑），已存为「{file}」；本地库未改动',

  // ---- WebDAV 客户端（sync/webdav.ts） ----
  'davMsg.timeout': 'WebDAV 请求超时',
  'davMsg.dirHint': '（远端目录可能建不出来：NAS 的根是「共享文件夹列表」，请把远端目录填到已共享的文件夹内，如 /个人文件/kpvault）',
  'davMsg.certUntrusted': '服务器的 HTTPS 证书不受信任（自签证书很常见）。确认是你自己的服务器后，打开「允许自签证书」再试',
  'davMsg.propfindFailed': 'PROPFIND 失败：HTTP {status}',
  'davMsg.mkcolFailed': 'MKCOL 失败：HTTP {status}',
  'davMsg.downloadHttp': '下载失败：HTTP {status}',
  'davMsg.uploadHttp': '上传失败：HTTP {status}',
  'davMsg.moveFailed': '替换远端文件失败：MOVE {move} / PUT {overwrite}',

  // ---- 更新检查（updater/check.ts） ----
  'updateMsg.notJson': '返回的不是 JSON（HTTP {status}）：{text}',
  'updateMsg.sourceError': '更新源返回错误：{message}',
  'updateMsg.badManifest': '更新清单格式不正确（缺少 version）',
  'updateMsg.tooOld': '当前版本过旧，请先安装 v{version} 或更高版本',
  'updateMsg.timeout': '请求超时（8 秒）',
  'updateMsg.networkFailed': '网络请求失败',
} as const
