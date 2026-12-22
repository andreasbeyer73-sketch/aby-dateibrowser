@echo off
rem Baut ab-helfer.exe neu mit dem C#-Compiler aus Windows (.NET Framework 4.x)
cd /d "%~dp0"
set CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe
if not exist "%CSC%" set CSC=%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe
"%CSC%" /nologo /target:winexe /main:OrdnerFarbe.AbHelfer /win32icon:..\programm\ab-dateibrowser.ico /win32manifest:ab-helfer.manifest /r:System.Drawing.dll /r:System.Windows.Forms.dll /out:ab-helfer.exe OrdnerFarbe.cs AbHelfer.cs
pause
