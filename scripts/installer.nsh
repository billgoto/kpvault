; KPVault 安装器自定义逻辑
;
; v1.43：注册 kpvault:// 协议（供浏览器扩展的「启动 KPVault」按钮使用）。
;   为什么不用 package.json 的 build.protocols：electron-builder 只在 macOS(Info.plist)、
;   AppX、Linux(.desktop) 里读取它，NSIS 完全不处理（scheme.json 的 Protocol 描述也标着
;   "macOS only"）。Windows 安装包必须在这里自己写注册表。
;   写 HKCU 而不是 HKCR/HKLM：当前 nsis.perMachine=false（用户级安装），作用域一致。
;   命令里只有 "%1"：任何网页都能触发这个 scheme，应用侧**不解析** URL 内容，只把它当
;   启动信号；绝不在 URL 里带参数，也不据此解锁、取密码或执行命令。
;
; v1.44：密码库搬出安装目录（修复升级重装丢数据）。
;   NSIS 升级先跑旧版卸载器，卸载器 `RMDir /r $INSTDIR`（uninstaller.nsh:187）会把整个
;   安装目录连 data/main.kdbx 一起删掉。下面两个宏分别负责「卸载前抢救」与「卸载时保护」。
;
; ${APP_FILENAME} 由 electron-builder 通过 makensis -D 传入（安装器与卸载器编译都有），
; $appExe 由 installSection.nsh 在调用 customInstall 之前赋值。
; 本文件刻意只用原生 NSIS 指令，不依赖 LogicLib/FileFunc 的 include 顺序。

; ---------------------------------------------------------------------------
; customInit：在 .onInit 里执行（installer.nsi:79-80），**早于**
; installSection.nsh:52 的 uninstallOldVersion —— 此时旧安装目录还没被删。
;
; initMultiUser 已把 $INSTDIR 设为注册表里的旧 InstallLocation（multiUser.nsh:26），
; 目录选择页还没出现，所以这里拿到的正是旧版安装目录。
; 目标直接放应用最终会读的 {userData}/data/main.kdbx；应用启动 ensureVaultPath()
; 看到目标已存在就不会再复制，只把 config.json 钉过来。
; 目标已有库时**整个跳过**，绝不覆盖用户数据。
; ---------------------------------------------------------------------------
!macro customInit
  Push $R0
  Push $R1
  Push $R2

  StrCpy $R1 "$INSTDIR\data"
  StrCpy $R2 "$APPDATA\${APP_FILENAME}\data"

  IfFileExists "$R1\main.kdbx" 0 kp_migrate_done
  IfFileExists "$R2\main.kdbx" kp_migrate_done 0
  CreateDirectory "$R2"
  ; 一并带走同目录的冲突副本（sync/engine.ts 按库目录扫描）与密钥文件，不删除源
  CopyFiles /SILENT "$R1\*.kdbx" "$R2"
  CopyFiles /SILENT "$R1\*.keyx" "$R2"
  DetailPrint "KPVault: 已把旧密码库迁移到 $R2（升级不会删除用户数据）"
  kp_migrate_done:

  Pop $R2
  Pop $R1
  Pop $R0
!macroend

!macro customInstall
  WriteRegStr HKCU "Software\Classes\kpvault" "" "URL:KPVault Protocol"
  WriteRegStr HKCU "Software\Classes\kpvault" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\kpvault\DefaultIcon" "" '"$appExe",0'
  WriteRegStr HKCU "Software\Classes\kpvault\shell\open\command" "" '"$appExe" "%1"'
!macroend

; ---------------------------------------------------------------------------
; customUnInstall：卸载器 section 开头执行（uninstaller.nsh:156），**早于**
; uninstaller.nsh:237 的 `RMDir /r "$APPDATA\${APP_FILENAME}"`。
;
; 用户显式带 --delete-app-data 卸载时，那句 RMDir 会把密码库一起删掉。先把当前库
; 同步一份到与 userData **同级**的 KPVault-vault-keep（卸载器删不到），下次启动由
; ensureVaultPath() -> resolveVaultSource() 回捞。
; 每次卸载都覆盖更新，保证暂存里的永远是最新库，不会回捞出旧数据。
; 正常卸载/升级（不带该参数）不会删 userData，这份副本只是额外的安全网。
; ---------------------------------------------------------------------------
!macro customUnInstall
  DeleteRegKey HKCU "Software\Classes\kpvault"

  Push $R0
  Push $R1
  StrCpy $R0 "$APPDATA\${APP_FILENAME}\data\main.kdbx"
  StrCpy $R1 "$APPDATA\${APP_FILENAME}-vault-keep"
  IfFileExists "$R0" 0 kp_keep_done
  CreateDirectory "$R1"
  CopyFiles /SILENT "$R0" "$R1\main.kdbx"
  kp_keep_done:
  Pop $R1
  Pop $R0
!macroend
