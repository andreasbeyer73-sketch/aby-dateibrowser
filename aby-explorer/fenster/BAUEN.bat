@echo off
rem Baut AB-Dateibrowser.exe (Programmfenster) mit dem C#-Compiler aus Windows (.NET Framework 4.x).
rem Vorher aus dem NuGet-Paket Microsoft.Web.WebView2 in diesen Ordner kopieren:
rem   lib\net462\Microsoft.Web.WebView2.Core.dll, lib\net462\Microsoft.Web.WebView2.WinForms.dll,
rem   runtimes\win-x64\native\WebView2Loader.dll
cd /d "%~dp0"
set CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe
if not exist "%CSC%" set CSC=%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe
"%CSC%" /nologo /target:winexe /platform:x64 /win32icon:..\programm\ab-dateibrowser.ico /win32manifest:AB-Dateibrowser.manifest /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:Microsoft.Web.WebView2.Core.dll /r:Microsoft.Web.WebView2.WinForms.dll /out:AB-Dateibrowser.exe AbFenster.cs
pause
