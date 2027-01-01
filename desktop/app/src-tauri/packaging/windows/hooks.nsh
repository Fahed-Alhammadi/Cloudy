; Uninstalling Cloudy (not updating it) removes the File Explorer badges (src/badges/windows.rs): the handlers
; registered for this user and the app's copies of the DLL (a copy Explorer still has loaded stays: removing it at the
; next restart needs administrator rights; it is small and unused once Explorer restarts). When the three names are in
; Explorer's list (HKLM: the user allowed it as administrator), Windows asks again to take them out.
; The installer is a 32-bit program:
; SetRegView 64 and reg.exe /reg:64 reach the registry Explorer reads. $UpdateMode is Tauri's (/UPDATE).
; It also removes the installer's own note of its folder and language (MANUPRODUCTKEY, HKCU\Software\<publisher>\Cloudy):
; Tauri leaves it unless "Delete the application data" is ticked. Only those two values, then each key only when it is
; empty: other apps of the same publisher keep theirs below the same key.
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    SetRegView 64
    DeleteRegKey HKCU "Software\Classes\CLSID\{5C2A6D8E-4B1F-4E3A-9C7D-2F8E1A6B3C01}"
    DeleteRegKey HKCU "Software\Classes\CLSID\{5C2A6D8E-4B1F-4E3A-9C7D-2F8E1A6B3C02}"
    DeleteRegKey HKCU "Software\Classes\CLSID\{5C2A6D8E-4B1F-4E3A-9C7D-2F8E1A6B3C03}"
    ReadRegStr $0 HKLM "Software\Microsoft\Windows\CurrentVersion\Explorer\ShellIconOverlayIdentifiers\  CloudySynced" ""
    SetRegView lastused
    ${If} $0 != ""
      ; as in badges/windows.rs: full paths, and /d: nothing of this user's runs with the administrator's rights
      ExecShell "runas" "$SYSDIR\cmd.exe" '/d /s /c ""$SYSDIR\reg.exe" delete "HKLM\Software\Microsoft\Windows\CurrentVersion\Explorer\ShellIconOverlayIdentifiers\  CloudySynced" /f /reg:64 & "$SYSDIR\reg.exe" delete "HKLM\Software\Microsoft\Windows\CurrentVersion\Explorer\ShellIconOverlayIdentifiers\  CloudySyncing" /f /reg:64 & "$SYSDIR\reg.exe" delete "HKLM\Software\Microsoft\Windows\CurrentVersion\Explorer\ShellIconOverlayIdentifiers\  CloudyError" /f /reg:64"' SW_HIDE
    ${EndIf}
    RMDir /r "$LOCALAPPDATA\Cloudy\Explorer"
    DeleteRegValue HKCU "${MANUPRODUCTKEY}" ""
    DeleteRegValue HKCU "${MANUPRODUCTKEY}" "Installer Language"
    DeleteRegKey /ifempty HKCU "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty HKCU "${MANUKEY}"
  ${EndIf}
!macroend
