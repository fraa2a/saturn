; What the installer does besides Tauri's own steps: the `saturn` command and Claude's Agent SDK come and go with the
; app. Conversations and sign-ins are in the user's .saturn folder, which nothing here touches.

!macro RunSetup step
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\engine\setup.ps1" ${step}'
  Pop $0
  ; Programs opened from now on see the new PATH.
  SendMessage ${HWND_BROADCAST} ${WM_SETTINGCHANGE} 0 "STR:Environment" /TIMEOUT=5000
!macroend

; The engine's folder also holds files that this installer does not list: the SDK and those of older versions.
!macro RemoveEngine
  ${If} ${FileExists} "$INSTDIR\engine\saturn\node_modules\saturn-agent\package.json"
    !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
    ; The app's engine ends just after it.
    Sleep 1000
    ; Saturn in a terminal keeps this file open.
    !insertmacro CheckIfAppIsRunning "$INSTDIR\engine\node.exe" "${PRODUCTNAME}"
    RMDir /r "$INSTDIR\engine"
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro RemoveEngine
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Ticks the box that deletes the window's settings when Windows starts the uninstaller.
  WriteRegStr SHCTX "${UNINSTKEY}" "UninstallString" "$\"$INSTDIR\uninstall.exe$\" /DELETEAPPDATA"
  DetailPrint "Adding the saturn command and Claude's Agent SDK"
  setup:
  !insertmacro RunSetup add
  ${If} $0 != 0
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Claude's Agent SDK could not be downloaded from npm.$\n$\nWith Cancel, Saturn works but Claude's models do not answer. To fix that later, run this installer again." /SD IDCANCEL IDRETRY setup
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro RunSetup remove
  !insertmacro RemoveEngine
!macroend
