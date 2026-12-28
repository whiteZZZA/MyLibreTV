Unicode True
!include "MUI2.nsh"
!include "x64.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!define WV "SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
!define APPKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\LibreTVNative"
Name "LibreTV"
OutFile "dist\LibreTV-Setup-0.3.8-x64-${EDITION}.exe"
InstallDir "$LOCALAPPDATA\Programs\LibreTV Native"
RequestExecutionLevel user
SetCompressor /FINAL lzma
SetCompressorDictSize 64
Icon "src-tauri\icons\icon.ico"
UninstallIcon "src-tauri\icons\icon.ico"
VIProductVersion "0.3.8.0"
VIAddVersionKey "ProductName" "LibreTV"
VIAddVersionKey "FileDescription" "LibreTV Windows x64 Setup"
VIAddVersionKey "FileVersion" "0.3.8"
VIAddVersionKey "LegalCopyright" "LibreTV contributors"
!define MUI_DIRECTORYPAGE_TEXT_TOP "选择 LibreTV 的安装位置。默认安装到当前用户目录，无需管理员权限；也可点“Browse/浏览”自定义目录。"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\LibreTV.exe"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "LibreTV 需要 64 位 Windows。"
    Abort
  ${EndIf}
FunctionEnd

Section "LibreTV"
  SetShellVarContext current
  SetRegView 32
  ReadRegStr $0 HKLM "${WV}" "pv"
  ${If} $0 == ""
  ${OrIf} $0 == "0.0.0.0"
    ReadRegStr $0 HKCU "${WV}" "pv"
  ${EndIf}
  ${If} $0 == ""
  ${OrIf} $0 == "0.0.0.0"
    InitPluginsDir
    SetOutPath "$PLUGINSDIR"
    !if "${EDITION}" == "Lite"
      File /oname=webview.exe "tools\webview-bootstrap.exe"
    !else
      SetCompress off
      File /oname=webview.exe "tools\webview.exe"
      SetCompress auto
    !endif
    ExecWait '"$PLUGINSDIR\webview.exe" /silent /install' $1
    ${If} $1 != 0
      MessageBox MB_ICONSTOP "WebView2 安装失败 ($1)。请检查网络或使用 Offline 离线安装包。" /SD IDOK
      Abort
    ${EndIf}
  ${EndIf}
  SetOutPath "$INSTDIR"
  File /r "build\payload\*.*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/PORTABLE" $R1
  IfErrors testcopy
  FileOpen $2 "$INSTDIR\portable.flag" w
  FileClose $2
  CreateShortcut "$INSTDIR\LibreTV Compact.lnk" "$INSTDIR\LibreTV.exe" "--compact" "$INSTDIR\LibreTV.Window.exe"
  Goto done
  testcopy:
  ClearErrors
  ${GetOptions} $R0 "/TESTCOPY" $R1
  IfErrors register
  Goto done
  register:
  CreateShortcut "$SMPROGRAMS\LibreTV Compact.lnk" "$INSTDIR\LibreTV.exe" "--compact" "$INSTDIR\LibreTV.Window.exe"
  CreateShortcut "$DESKTOP\LibreTV Native.lnk" "$INSTDIR\LibreTV.exe" "" "$INSTDIR\LibreTV.Window.exe"
  CreateShortcut "$SMPROGRAMS\LibreTV Native.lnk" "$INSTDIR\LibreTV.exe" "" "$INSTDIR\LibreTV.Window.exe"
  WriteRegStr HKCU "${APPKEY}" "DisplayName" "LibreTV"
  WriteRegStr HKCU "${APPKEY}" "DisplayVersion" "0.3.8"
  WriteRegStr HKCU "${APPKEY}" "DisplayIcon" "$INSTDIR\LibreTV.Window.exe"
  WriteRegStr HKCU "${APPKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${APPKEY}" "InstallLocation" "$INSTDIR"
  done:
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  ReadRegStr $0 HKCU "${APPKEY}" "InstallLocation"
  ${If} $0 == "$INSTDIR"
    Delete "$SMPROGRAMS\LibreTV Compact.lnk"
    Delete "$DESKTOP\LibreTV Native.lnk"
    Delete "$SMPROGRAMS\LibreTV Native.lnk"
    DeleteRegKey HKCU "${APPKEY}"
  ${EndIf}
  !include "build\uninstall-files.nsh"
  Delete "$INSTDIR\LibreTV Compact.lnk"
  Delete "$INSTDIR\portable.flag"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
