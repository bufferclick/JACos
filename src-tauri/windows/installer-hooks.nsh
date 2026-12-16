!include "nsDialogs.nsh"
!include "LogicLib.nsh"

Var JACosShortcutDialog
Var JACosHookArgs
Var JACosDesktopCheckbox
Var JACosStartMenuCheckbox
Var JACosCreateDesktop
Var JACosCreateStartMenu

; Disable Tauri's automatic shortcut creation. Both shortcuts are created as
; the default, then the choice page can keep or remove either one. Silent and
; passive installs retain the default-on shortcuts.
!macro NSIS_HOOK_PREINSTALL
  StrCpy $NoShortcutMode 1
!macroend

!macro NSIS_HOOK_POSTINSTALL
  StrCpy $JACosCreateDesktop "1"
  StrCpy $JACosCreateStartMenu "1"
  CreateShortCut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
  CreateShortCut "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
!macroend

!macro NSIS_HOOK_PREFINISHPAGE
  ; Replace Tauri's desktop-only finish-page checkbox with one page that asks
  ; about both locations.
  !undef MUI_FINISHPAGE_SHOWREADME
  !undef MUI_FINISHPAGE_SHOWREADME_TEXT
  !undef MUI_FINISHPAGE_SHOWREADME_FUNCTION
  ; This app installs per-user and needs no elevation. Use a direct launch from
  ; the install directory instead of the finish-page RunAsUser helper; the
  ; latter is the action that fails on affected Windows installs.
  !undef MUI_FINISHPAGE_RUN_FUNCTION
  !define MUI_FINISHPAGE_RUN_FUNCTION JACosRunAfterInstall
  Page custom JACosShortcutOptionsPage JACosShortcutOptionsLeave
!macroend

Function JACosShortcutOptionsPage
  ; A passive install cannot collect checkbox input, so keep the default-on
  ; shortcuts created by the post-install hook and skip this page.
  ${GetParameters} $JACosHookArgs
  ${GetOptions} $JACosHookArgs "/P" $0
  ${IfNot} ${Errors}
    Abort
  ${EndIf}

  !insertmacro MUI_HEADER_TEXT "Choose JACos shortcuts" "Select where you would like JACos to appear."
  nsDialogs::Create 1018
  Pop $JACosShortcutDialog
  ${If} $JACosShortcutDialog == error
    Abort
  ${EndIf}

  ${NSD_CreateLabel} 0 8u 100% 20u "Choose one or both locations:"
  Pop $0
  ${NSD_CreateLabel} 0 31u 100% 28u "Select where you would like JACos to appear. You can choose either, both, or neither."
  Pop $0

  ${NSD_CreateCheckbox} 0 72u 100% 18u "Create a Desktop shortcut"
  Pop $JACosDesktopCheckbox
  ${If} $JACosCreateDesktop == "1"
    ${NSD_Check} $JACosDesktopCheckbox
  ${EndIf}

  ${NSD_CreateCheckbox} 0 98u 100% 18u "Create a Start menu shortcut"
  Pop $JACosStartMenuCheckbox
  ${If} $JACosCreateStartMenu == "1"
    ${NSD_Check} $JACosStartMenuCheckbox
  ${EndIf}

  nsDialogs::Show
FunctionEnd

Function JACosShortcutOptionsLeave
  ${NSD_GetState} $JACosDesktopCheckbox $JACosCreateDesktop
  ${NSD_GetState} $JACosStartMenuCheckbox $JACosCreateStartMenu

  ${If} $JACosCreateDesktop == "1"
    CreateShortCut "$DESKTOP\JACos.lnk" "$INSTDIR\jacos.exe"
  ${Else}
    Delete "$DESKTOP\JACos.lnk"
  ${EndIf}

  ${If} $JACosCreateStartMenu == "1"
    CreateShortCut "$SMPROGRAMS\JACos.lnk" "$INSTDIR\jacos.exe"
  ${Else}
    Delete "$SMPROGRAMS\JACos.lnk"
  ${EndIf}
FunctionEnd

Function JACosRunAfterInstall
  ; Match the app binary name from tauri.conf.json. SetOutPath sets its CWD,
  ; which also gives the hosted WebView a stable per-install working directory.
  SetOutPath "$INSTDIR"
  Exec '"$INSTDIR\jacos.exe"'
FunctionEnd
