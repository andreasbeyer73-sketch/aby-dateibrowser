@echo off
title AB-Dateibrowser
cd /d "%~dp0"
if exist "%~dp0node.exe" (
  "%~dp0node.exe" server.js
) else (
  node server.js
)
if errorlevel 1 pause
