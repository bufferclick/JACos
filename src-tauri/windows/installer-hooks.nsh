!include "nsDialogs.nsh"
!include "LogicLib.nsh"

Var JACosShortcutDialog
Var JACosHookArgs
Var JACosDesktopCheckbox
Var JACosStartMenuCheckbox
Var JACosCreateDesktop
Var JACosCreateStartMenu

; Ask before the welcome/install flow, not after files have already been copied.
; These options are applied by NSIS_HOOK_POSTINSTALL once installation finishes.
Page custom JACosShortcutOptionsPage JACosShortcutOptionsLeave

; Disable Tauri's automatic shortcuts so the choices above are authoritative.
!macro NSIS_HOOK_PREINSTALL
  StrCpy $NoShortcutMode 1
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Keep existing links untouched during updater installs.
  ${If} $UpdateMode != 1
    ; Passive/silent installs do not show the choice page; default to both.
    ${If} $JACosCreateDesktop == ""
      StrCpy $JACosCreateDesktop "1"
    ${EndIf}
    ${If} $JACosCreateStartMenu == ""
      StrCpy $JACosCreateStartMenu "1"
    ${EndIf}

    ${If} $JACosCreateDesktop == "1"
      CreateShortCut "$DESKTOP\JACos.lnk" "$INSTDIR\jacos.exe" "" "$INSTDIR\jacos.exe" 0 SW_SHOWNORMAL "" "$INSTDIR"
    ${Else}
      Delete "$DESKTOP\JACos.lnk"
    ${EndIf}

    ${If} $JACosCreateStartMenu == "1"
      CreateShortCut "$SMPROGRAMS\JACos.lnk" "$INSTDIR\jacos.exe" "" "$INSTDIR\jacos.exe" 0 SW_SHOWNORMAL "" "$INSTDIR"
    ${Else}
      Delete "$SMPROGRAMS\JACos.lnk"
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREFINISHPAGE
  ; Tauri uses the finish-page "show readme" action to create a Desktop link.
  ; Shortcut placement was already chosen before installation, so remove that
  ; extra action. Leave Tauri's Run checkbox/function intact; it uses its
  ; RunAsUser helper to launch the installed executable reliably.
  !undef MUI_FINISHPAGE_SHOWREADME
  !undef MUI_FINISHPAGE_SHOWREADME_TEXT
  !undef MUI_FINISHPAGE_SHOWREADME_FUNCTION
!macroend

Function JACosShortcutOptionsPage
  ; Initialise only once so navigating back preserves the user's choices.
  ${If} $JACosCreateDesktop == ""
    StrCpy $JACosCreateDesktop "1"
  ${EndIf}
  ${If} $JACosCreateStartMenu == ""
    StrCpy $JACosCreateStartMenu "1"
  ${EndIf}

  ${GetParameters} $JACosHookArgs
  ${GetOptions} $JACosHookArgs "/NS" $0
  ${IfNot} ${Errors}
    StrCpy $JACosCreateDesktop "0"
    StrCpy $JACosCreateStartMenu "0"
    Abort
  ${EndIf}
  ${GetOptions} $JACosHookArgs "/P" $0
  ${IfNot} ${Errors}
    Abort
  ${EndIf}
  ${GetOptions} $JACosHookArgs "/UPDATE" $0
  ${IfNot} ${Errors}
    Abort
  ${EndIf}
  ${If} ${Silent}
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
  ${NSD_CreateLabel} 0 31u 100% 28u "You can create a Desktop shortcut, a Start menu shortcut, both, or neither."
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
FunctionEnd
