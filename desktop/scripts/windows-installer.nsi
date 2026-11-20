Unicode true
!include "MUI2.nsh"
!include "FileFunc.nsh"
!ifndef APPDIR
!error "APPDIR must point to the prepared Windows runtime"
!endif
!ifndef OUTFILE
!error "OUTFILE must be provided"
!endif
Name "PokeFleet Desktop 0.3.130"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\PokeFleet Desktop"
InstallDirRegKey HKCU "Software\PokeFleet Desktop" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID zlib
VIProductVersion "0.3.130.0"
VIAddVersionKey "ProductName" "PokeFleet Desktop"
VIAddVersionKey "ProductVersion" "0.3.130"
VIAddVersionKey "FileVersion" "0.3.130.0"
VIAddVersionKey "FileDescription" "PokeFleet Desktop Installer"
VIAddVersionKey "LegalCopyright" "Copyright 2026 Richard"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\PokeFleet Desktop.exe"
!define MUI_FINISHPAGE_RUN_NOTCHECKED
!define MUI_WELCOMEPAGE_TEXT "This installs PokeFleet Desktop 0.3.130. Stop all tasks and quit the previous version before continuing. Your account settings and warehouse data are preserved."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"
Section "PokeFleet Desktop" SEC_MAIN
 SetShellVarContext current
 SetOutPath "$INSTDIR"
 SetOverwrite on
 File /r /x ".*" /x "$PLUGINSDIR" /x "Uninstall PokeFleet Desktop.exe" "${APPDIR}\*"
 WriteUninstaller "$INSTDIR\Uninstall PokeFleet Desktop.exe"
 CreateDirectory "$SMPROGRAMS\PokeFleet Desktop"
 CreateShortcut "$SMPROGRAMS\PokeFleet Desktop\PokeFleet Desktop.lnk" "$INSTDIR\PokeFleet Desktop.exe"
 CreateShortcut "$DESKTOP\PokeFleet Desktop.lnk" "$INSTDIR\PokeFleet Desktop.exe"
 WriteRegStr HKCU "Software\PokeFleet Desktop" "InstallDir" "$INSTDIR"
 WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PokeFleet Desktop" "DisplayName" "PokeFleet Desktop"
 WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PokeFleet Desktop" "DisplayVersion" "0.3.130"
 WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PokeFleet Desktop" "Publisher" "Richard"
 WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PokeFleet Desktop" "InstallLocation" "$INSTDIR"
 WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PokeFleet Desktop" "DisplayIcon" "$INSTDIR\PokeFleet Desktop.exe"
 WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PokeFleet Desktop" "UninstallString" '"$INSTDIR\Uninstall PokeFleet Desktop.exe"' 
 WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PokeFleet Desktop" "NoModify" 1
 WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PokeFleet Desktop" "NoRepair" 1
 ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
 WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PokeFleet Desktop" "EstimatedSize" $0
SectionEnd
Section "Uninstall"
 SetShellVarContext current
 Delete "$DESKTOP\PokeFleet Desktop.lnk"
 Delete "$SMPROGRAMS\PokeFleet Desktop\PokeFleet Desktop.lnk"
 RMDir "$SMPROGRAMS\PokeFleet Desktop"
 !include "${DELETE_LIST}"
 Delete "$INSTDIR\Uninstall PokeFleet Desktop.exe"
 RMDir "$INSTDIR"
 DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PokeFleet Desktop"
 DeleteRegKey HKCU "Software\PokeFleet Desktop"
 ; AppData\PokeFleet Desktop is deliberately retained for rollback/reinstallation.
SectionEnd

