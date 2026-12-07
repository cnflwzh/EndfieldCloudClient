!ifndef BUILD_UNINSTALLER
  !define MUI_PAGE_HEADER_TEXT "免责声明"
  !define MUI_PAGE_HEADER_SUBTEXT "请在安装前阅读第三方桌面客户端说明。"
  !define MUI_LICENSEPAGE_TEXT_TOP "云终末地第三方客户端使用说明"
  !define MUI_LICENSEPAGE_TEXT_BOTTOM "阅读后勾选下方选项可继续安装，也可以取消安装。"
  !define MUI_LICENSEPAGE_CHECKBOX
  !define MUI_LICENSEPAGE_CHECKBOX_TEXT "我已阅读并接受以上说明"
!endif

; Refuse to touch a running target EXE without terminating other copies with the same name.
!macro customCheckAppRunning
  IfFileExists "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0 target_ready
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\${APP_EXECUTABLE_FILENAME}", i 0x40000000, i 7, p 0, i 3, i 0, p 0) p.r0 ?e'
  Pop $1
  ${If} $0 P<> -1
    System::Call 'kernel32::CloseHandle(p r0)'
  ${ElseIf} $1 == 32
  ${OrIf} $1 == 33
    MessageBox MB_ICONEXCLAMATION|MB_OK "请先关闭安装目录中的客户端，再重试。" /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
  target_ready:
!macroend

; Only claim a shortcut we created. Leave a pre-existing namesake alone.
!macro createOwnedShortcut path key
  ${IfNot} ${FileExists} "${path}"
    ClearErrors
    CreateShortCut "${path}" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
    ${IfNot} ${Errors}
      WinShell::SetLnkAUMI "${path}" "${APP_ID}"
      ${StdUtils.HashFile} $0 "SHA2-256" "${path}"
      WriteRegStr SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "${key}" "$0"
    ${EndIf}
  ${EndIf}
!macroend

!macro customInstall
  ${StdUtils.HashFile} $0 "SHA2-256" "$INSTDIR\${UNINSTALL_FILENAME}"
  WriteRegStr SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "UninstallerSHA256" "$0"
  ${IfNot} ${isNoDesktopShortcut}
    !insertmacro createOwnedShortcut "$DESKTOP\${PRODUCT_NAME}.lnk" "DesktopSHA256"
  ${EndIf}
  !insertmacro createOwnedShortcut "$SMPROGRAMS\${PRODUCT_NAME}.lnk" "StartMenuSHA256"
!macroend

!macro customUnInit
  ; Only the registered installation may be removed. Keep Chromium data on disk.
  ReadRegStr $0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "InstallLocation"
  ${GetParameters} $1
  ClearErrors
  ${GetOptions} $1 "--delete-app-data" $2
  ${IfNot} ${Errors}
  ${OrIf} $0 == ""
  ${OrIf} $0 != $INSTDIR
    SetErrorLevel 2
    Quit
  ${EndIf}
!macroend

!macro customHeader
  !ifdef BUILD_UNINSTALLER
    ; In: an absolute file/directory on the stack. Out: 1 iff it and every ancestor
    ; exist and are ordinary paths. Never follow a junction into an unrelated directory.
    Function un.plainPath
      Exch $0
      Push $1
      Push $2
      walk:
        System::Call 'kernel32::GetFileAttributesW(w r0) i.r1'
        IntOp $2 $1 & 0x400
        StrCmp $1 -1 unsafe
        IntCmp $2 0 +1 unsafe unsafe
        ${GetParent} "$0" $1
        StrCmp $1 "" safe
        StrCmp $0 $1 safe
        StrCpy $0 "$1"
        Goto walk
      unsafe:
        StrCpy $0 0
        Goto done
      safe:
        StrCpy $0 1
      done:
        Pop $2
        Pop $1
        Exch $0
    FunctionEnd
  !endif
!macroend

!macro removeOwnedFile path digest
  Push "${path}"
  Call un.plainPath
  Pop $0
  ${If} $0 == 1
    StrLen $0 "${digest}"
    ${If} $0 == 64
      ${StdUtils.HashFile} $0 "SHA2-256" "${path}"
      ${If} $0 == "${digest}"
        Delete "${path}"
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

!macro removeEmptyOwnedDir path
  Push "$INSTDIR\${path}"
  Call un.plainPath
  Pop $0
  ${If} $0 == 1
    RMDir "$INSTDIR\${path}"
  ${EndIf}
!macroend

!macro removeArchiveContents archive
  !tempfile manifest
  !system 'node "${PROJECT_DIR}/scripts/uninstall-manifest.mjs" "${archive}" "${manifest}"' = 0
  !include /CHARSET=UTF8 "${manifest}"
  !delfile "${manifest}"
  !undef manifest
!macroend

!macro customRemoveFiles
  SetOutPath "$TEMP"
  !ifdef APP_64
    !insertmacro removeArchiveContents "${APP_64}"
  !endif
  !ifdef APP_ARM64
    !insertmacro removeArchiveContents "${APP_ARM64}"
  !endif
  !ifdef APP_32
    !insertmacro removeArchiveContents "${APP_32}"
  !endif
  ReadRegStr $3 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "UninstallerSHA256"
  !insertmacro removeOwnedFile "$INSTDIR\${UNINSTALL_FILENAME}" "$3"
  ReadRegStr $3 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "DesktopSHA256"
  !insertmacro removeOwnedFile "$DESKTOP\${PRODUCT_NAME}.lnk" "$3"
  ReadRegStr $3 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "StartMenuSHA256"
  !insertmacro removeOwnedFile "$SMPROGRAMS\${PRODUCT_NAME}.lnk" "$3"
  Push "$INSTDIR"
  Call un.plainPath
  Pop $0
  ${If} $0 == 1
    RMDir "$INSTDIR"
  ${EndIf}
!macroend
