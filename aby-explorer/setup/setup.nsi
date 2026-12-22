; AB-Dateibrowser – Setup (NSIS 3, Unicode)
; Entwickler: Andreas Beyer
;
; Bauen: makensis setup.nsi
; Erwartet im übergeordneten Ordner (aby-explorer\):
;   node\node.exe (= node.exe v22 win-x64, unverändert und von der OpenJS Foundation signiert), server.js, zip.js, eigenschaften.js, volltext.js, LIESMICH.txt, programm\, helfer\ab-helfer.exe,
;   fenster\AB-Dateibrowser.exe, fenster\Microsoft.Web.WebView2.Core.dll, fenster\Microsoft.Web.WebView2.WinForms.dll,
;   fenster\WebView2Loader.dll (x64)
Unicode true
ManifestDPIAware true
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "Sections.nsh"
!include "x64.nsh"

!define NAME "AB-Dateibrowser"
!ifndef VERSION
  !define VERSION "0.6"
!endif
!define FIRMA "Andreas Beyer"
!define UNINST "Software\Microsoft\Windows\CurrentVersion\Uninstall\${NAME}"
!define WV2_ID "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

Name "${NAME} ${VERSION}"
OutFile "AB-Dateibrowser-Setup-${VERSION}.exe"
InstallDir "$PROGRAMFILES64\${NAME}"
InstallDirRegKey HKLM "${UNINST}" "InstallLocation"
RequestExecutionLevel admin
SetCompressor /SOLID lzma
BrandingText "${NAME} ${VERSION} · ${FIRMA}"

VIProductVersion "${VERSION}.0.0"
VIAddVersionKey /LANG=1031 "ProductName" "${NAME}"
VIAddVersionKey /LANG=1031 "CompanyName" "${FIRMA}"
VIAddVersionKey /LANG=1031 "LegalCopyright" "© ${FIRMA}"
VIAddVersionKey /LANG=1031 "FileDescription" "${NAME} Setup"
VIAddVersionKey /LANG=1031 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=1031 "ProductVersion" "${VERSION}"

!define MUI_ICON "..\programm\ab-dateibrowser.ico"
!define MUI_UNICON "..\programm\ab-dateibrowser.ico"
!define MUI_ABORTWARNING
!define MUI_COMPONENTSPAGE_NODESC
!define MUI_WELCOMEPAGE_TEXT "Dieses Setup installiert den ${NAME} ${VERSION} auf diesem Rechner.$\r$\n$\r$\nDer ${NAME} läuft danach als eigenes Programm in einem eigenen Fenster, ohne Browser. Er ist nur auf diesem Rechner erreichbar.$\r$\n$\r$\nEine vorhandene Installation wird aktualisiert. Farben, Favoriten, Vorlagen und Papierkorb bleiben erhalten."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TEXT "Der ${NAME} ist installiert.$\r$\n$\r$\nStarten über das Startmenü, die Desktop-Verknüpfung oder per Rechtsklick auf einen Ordner: „Mit AB-Dateibrowser öffnen“ oder „Einfärben …“ (Windows 11: unter „Weitere Optionen anzeigen“)."
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "${NAME} jetzt starten"
!define MUI_FINISHPAGE_RUN_FUNCTION Starten
!define MUI_FINISHPAGE_SHOWREADME "$INSTDIR\LIESMICH.txt"
!define MUI_FINISHPAGE_SHOWREADME_TEXT "Kurzanleitung anzeigen"
!define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "German"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_OK|MB_ICONSTOP "Der ${NAME} braucht ein 64-Bit-Windows (Windows 10 oder 11)."
    Abort
  ${EndIf}
  SetRegView 64
FunctionEnd

; Programm als normaler Benutzer starten (nicht mit den Administratorrechten des Setups)
Function Starten
  Exec '"$WINDIR\explorer.exe" "$INSTDIR\AB-Dateibrowser.exe"'
FunctionEnd

!macro Beenden
  DetailPrint "Laufenden ${NAME} beenden …"
  ; ab 0.6: das Programm beendet nur seine eigenen Prozesse aus diesem Ordner (andere node.exe bleiben unberührt)
  ${If} ${FileExists} "$INSTDIR\node\node.exe"
  ${AndIf} ${FileExists} "$INSTDIR\AB-Dateibrowser.exe"
    nsExec::ExecToLog '"$INSTDIR\AB-Dateibrowser.exe" --beenden'
    Pop $0
  ${EndIf}
  ; ältere Versionen (bis 0.5) mit eindeutigen Prozessnamen
  nsExec::ExecToLog 'taskkill /F /IM AB-Dateibrowser.exe'
  Pop $0
  nsExec::ExecToLog 'taskkill /F /IM ab-node.exe'
  Pop $0
  Sleep 800
!macroend

Section "Programm (erforderlich)" SecProgramm
  SectionIn RO
  SetShellVarContext all
  !insertmacro Beenden

  SetOutPath "$INSTDIR"
  File "..\fenster\AB-Dateibrowser.exe"
  File "..\fenster\Microsoft.Web.WebView2.Core.dll"
  File "..\fenster\Microsoft.Web.WebView2.WinForms.dll"
  File "..\fenster\WebView2Loader.dll"
  Delete "$INSTDIR\ab-node.exe"
  SetOutPath "$INSTDIR\node"
  File "..\node\node.exe"
  File "..\node\LICENSE"
  SetOutPath "$INSTDIR"
  File "..\server.js"
  File "..\zip.js"
  File "..\eigenschaften.js"
  File "..\volltext.js"
  File "..\LIESMICH.txt"
  SetOutPath "$INSTDIR\programm"
  File /r "..\programm\*.*"
  SetOutPath "$INSTDIR\helfer"
  File "..\helfer\ab-helfer.exe"
  SetOutPath "$INSTDIR"

  ; Startmenü (immer)
  CreateShortcut "$SMPROGRAMS\${NAME}.lnk" "$INSTDIR\AB-Dateibrowser.exe" "" "$INSTDIR\AB-Dateibrowser.exe" 0 SW_SHOWNORMAL "" "Dateien ansehen, umbenennen, einfärben und ordnen"

  ; Eintrag unter „Apps & Features“
  WriteUninstaller "$INSTDIR\Deinstallieren.exe"
  WriteRegStr HKLM "${UNINST}" "DisplayName" "${NAME}"
  WriteRegStr HKLM "${UNINST}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKLM "${UNINST}" "Publisher" "${FIRMA}"
  WriteRegStr HKLM "${UNINST}" "DisplayIcon" "$INSTDIR\AB-Dateibrowser.exe"
  WriteRegStr HKLM "${UNINST}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "${UNINST}" "UninstallString" '"$INSTDIR\Deinstallieren.exe"'
  WriteRegStr HKLM "${UNINST}" "QuietUninstallString" '"$INSTDIR\Deinstallieren.exe" /S'
  WriteRegDWORD HKLM "${UNINST}" "NoModify" 1
  WriteRegDWORD HKLM "${UNINST}" "NoRepair" 1
  WriteRegDWORD HKLM "${UNINST}" "EstimatedSize" 95000

  ; WebView2-Runtime prüfen (bei Windows 10/11 normalerweise vorhanden)
  ReadRegStr $0 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\${WV2_ID}" "pv"
  ${If} $0 == ""
    ReadRegStr $0 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WV2_ID}" "pv"
  ${EndIf}
  ${If} $0 == ""
    ReadRegStr $0 HKCU "Software\Microsoft\EdgeUpdate\Clients\${WV2_ID}" "pv"
  ${EndIf}
  ${If} $0 == ""
  ${OrIf} $0 == "0.0.0.0"
    MessageBox MB_YESNO|MB_ICONEXCLAMATION "Auf diesem Rechner fehlt die „Microsoft Edge WebView2 Runtime“. Sie wird für das Programmfenster gebraucht.$\r$\n$\r$\nJetzt die Download-Seite von Microsoft öffnen?" IDNO +2
      ExecShell "open" "https://developer.microsoft.com/microsoft-edge/webview2/"
  ${Else}
    DetailPrint "WebView2 Runtime gefunden: $0"
  ${EndIf}
  ; Windows soll das neue Programmsymbol sofort anzeigen (Symbol-Cache auffrischen)
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
SectionEnd

Section "Verknüpfung auf dem Desktop" SecDesktop
  SetShellVarContext all
  CreateShortcut "$DESKTOP\${NAME}.lnk" "$INSTDIR\AB-Dateibrowser.exe" "" "$INSTDIR\AB-Dateibrowser.exe" 0
SectionEnd

Section "Rechtsklick „Mit AB-Dateibrowser öffnen“" SecKontext
  ; Ordner
  WriteRegStr HKLM "Software\Classes\Directory\shell\AB-Dateibrowser" "" "Mit AB-Dateibrowser öffnen"
  WriteRegStr HKLM "Software\Classes\Directory\shell\AB-Dateibrowser" "Icon" '"$INSTDIR\AB-Dateibrowser.exe",0'
  WriteRegStr HKLM "Software\Classes\Directory\shell\AB-Dateibrowser\command" "" '"$INSTDIR\AB-Dateibrowser.exe" "%1"'
  ; freie Fläche in einem Ordner
  WriteRegStr HKLM "Software\Classes\Directory\Background\shell\AB-Dateibrowser" "" "Mit AB-Dateibrowser öffnen"
  WriteRegStr HKLM "Software\Classes\Directory\Background\shell\AB-Dateibrowser" "Icon" '"$INSTDIR\AB-Dateibrowser.exe",0'
  WriteRegStr HKLM "Software\Classes\Directory\Background\shell\AB-Dateibrowser\command" "" '"$INSTDIR\AB-Dateibrowser.exe" "%V"'
  ; Laufwerke
  WriteRegStr HKLM "Software\Classes\Drive\shell\AB-Dateibrowser" "" "Mit AB-Dateibrowser öffnen"
  WriteRegStr HKLM "Software\Classes\Drive\shell\AB-Dateibrowser" "Icon" '"$INSTDIR\AB-Dateibrowser.exe",0'
  WriteRegStr HKLM "Software\Classes\Drive\shell\AB-Dateibrowser\command" "" '"$INSTDIR\AB-Dateibrowser.exe" "%1"'
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
SectionEnd

Section "Rechtsklick „Einfärben …“ im Windows-Explorer" SecEinfaerben
  ; Öffnet das Fenster „Ordner einfärben“ mit den markierten Ordnern (mehrere werden gesammelt)
  WriteRegStr HKLM "Software\Classes\Directory\shell\AB-Einfaerben" "" "Einfärben …"
  WriteRegStr HKLM "Software\Classes\Directory\shell\AB-Einfaerben" "Icon" '"$INSTDIR\AB-Dateibrowser.exe",0'
  WriteRegStr HKLM "Software\Classes\Directory\shell\AB-Einfaerben\command" "" '"$INSTDIR\helfer\ab-helfer.exe" einfaerben "%1"'
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
SectionEnd

Section "Uninstall"
  SetShellVarContext all
  SetRegView 64
  !insertmacro Beenden
  Delete "$SMPROGRAMS\${NAME}.lnk"
  Delete "$DESKTOP\${NAME}.lnk"
  DeleteRegKey HKLM "Software\Classes\Directory\shell\AB-Dateibrowser"
  DeleteRegKey HKLM "Software\Classes\Directory\Background\shell\AB-Dateibrowser"
  DeleteRegKey HKLM "Software\Classes\Drive\shell\AB-Dateibrowser"
  DeleteRegKey HKLM "Software\Classes\Directory\shell\AB-Einfaerben"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
  RMDir /r "$INSTDIR\programm"
  RMDir /r "$INSTDIR\helfer"
  RMDir /r "$INSTDIR\node"
  Delete "$INSTDIR\AB-Dateibrowser.exe"
  Delete "$INSTDIR\Microsoft.Web.WebView2.Core.dll"
  Delete "$INSTDIR\Microsoft.Web.WebView2.WinForms.dll"
  Delete "$INSTDIR\WebView2Loader.dll"
  Delete "$INSTDIR\ab-node.exe"
  Delete "$INSTDIR\server.js"
  Delete "$INSTDIR\zip.js"
  Delete "$INSTDIR\eigenschaften.js"
  Delete "$INSTDIR\volltext.js"
  Delete "$INSTDIR\LIESMICH.txt"
  Delete "$INSTDIR\Deinstallieren.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKLM "${UNINST}"
  ; Benutzerdaten (%LOCALAPPDATA%\AB-Dateibrowser: Farben, Favoriten, Papierkorb) bleiben erhalten.
SectionEnd
