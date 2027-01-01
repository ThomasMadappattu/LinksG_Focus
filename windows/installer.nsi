; Installer for Links Focus. Installs for the current user, so no administrator rights are needed.
; Built by windows/build.sh, which passes STAGE and OUT.
Target amd64-unicode
SetCompressor /SOLID lzma
!include "MUI2.nsh"
!include "FileFunc.nsh"

Name "Links Focus"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\Links Focus"
InstallDirRegKey HKCU "Software\Links Focus" ""
RequestExecutionLevel user
!define UNINST "Software\Microsoft\Windows\CurrentVersion\Uninstall\Links Focus"
VIProductVersion "1.0.0.0"
VIAddVersionKey "ProductName" "Links Focus"
VIAddVersionKey "FileDescription" "Links Focus installer"
VIAddVersionKey "FileVersion" "1.0.0.0"
VIAddVersionKey "LegalCopyright" "GPL. Based on Links 2.30 by Mikulas Patocka and others"

!define MUI_ICON "${STAGE}\linkswin.ico"
!define MUI_UNICON "${STAGE}\linkswin.ico"
!define MUI_ABORTWARNING
!insertmacro MUI_PAGE_LICENSE "${STAGE}\COPYING.txt"
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\links-g.exe"
!define MUI_FINISHPAGE_RUN_PARAMETERS "-g"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

; Offer Links Focus in "Open with", without taking over the default program.
!macro OpenWith EXT PROGID NAME
  WriteRegStr HKCU "Software\Classes\${PROGID}" "" "${NAME}"
  WriteRegStr HKCU "Software\Classes\${PROGID}\DefaultIcon" "" "$INSTDIR\links-g.exe,0"
  WriteRegStr HKCU "Software\Classes\${PROGID}\shell\open\command" "" '"$INSTDIR\links-g.exe" -g "%1"'
  WriteRegStr HKCU "Software\Classes\${EXT}\OpenWithProgids" "${PROGID}" ""
!macroend

Section "Links Focus" Main
  SectionIn RO
  SetOutPath "$INSTDIR"
  File /r "${STAGE}\*.*"
  WriteRegStr HKCU "Software\Links Focus" "" "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "${UNINST}" "DisplayName" "Links Focus"
  WriteRegStr HKCU "${UNINST}" "DisplayVersion" "1.0"
  WriteRegStr HKCU "${UNINST}" "DisplayIcon" "$INSTDIR\links-g.exe,0"
  WriteRegStr HKCU "${UNINST}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNINST}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINST}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "${UNINST}" "EstimatedSize" "$0"
  CreateDirectory "$SMPROGRAMS\Links Focus"
  CreateShortCut "$SMPROGRAMS\Links Focus\Links Focus.lnk" "$INSTDIR\links-g.exe" "-g"
  CreateShortCut "$SMPROGRAMS\Links Focus\Links Focus (text mode).lnk" "$INSTDIR\links.exe"
  CreateShortCut "$SMPROGRAMS\Links Focus\Install video support.lnk" "$INSTDIR\install-video-support.cmd"
  CreateShortCut "$SMPROGRAMS\Links Focus\User guide.lnk" "$INSTDIR\links-g.exe" '-g "$INSTDIR\docs\USER-GUIDE.md"'
  CreateShortCut "$SMPROGRAMS\Links Focus\Uninstall.lnk" "$INSTDIR\Uninstall.exe"
SectionEnd

Section "Desktop shortcut" Desktop
  CreateShortCut "$DESKTOP\Links Focus.lnk" "$INSTDIR\links-g.exe" "-g"
SectionEnd

Section "Offer to open .epub and .md files" Files
  !insertmacro OpenWith ".epub" "LinksFocus.epub" "EPUB book"
  !insertmacro OpenWith ".md" "LinksFocus.md" "Markdown note"
SectionEnd

LangString D1 ${LANG_ENGLISH} "The browser, its plugins and the documentation."
LangString D2 ${LANG_ENGLISH} "A shortcut on the desktop."
LangString D3 ${LANG_ENGLISH} "Adds Links Focus to the Open with list. Your default programs don't change."
!insertmacro MUI_FUNCTION_DESCRIPTION_BEGIN
  !insertmacro MUI_DESCRIPTION_TEXT ${Main} $(D1)
  !insertmacro MUI_DESCRIPTION_TEXT ${Desktop} $(D2)
  !insertmacro MUI_DESCRIPTION_TEXT ${Files} $(D3)
!insertmacro MUI_FUNCTION_DESCRIPTION_END

; Only files the installer put there are removed. Settings, notes and books stay.
Section "Uninstall"
  !include "${STAGE}\..\uninstall-files.nsh"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\Links Focus\*.lnk"
  RMDir "$SMPROGRAMS\Links Focus"
  Delete "$DESKTOP\Links Focus.lnk"
  DeleteRegKey HKCU "Software\Links Focus"
  DeleteRegKey HKCU "${UNINST}"
  DeleteRegKey HKCU "Software\Classes\LinksFocus.epub"
  DeleteRegKey HKCU "Software\Classes\LinksFocus.md"
  DeleteRegValue HKCU "Software\Classes\.epub\OpenWithProgids" "LinksFocus.epub"
  DeleteRegValue HKCU "Software\Classes\.md\OpenWithProgids" "LinksFocus.md"
SectionEnd
