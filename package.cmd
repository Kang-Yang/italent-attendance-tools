@echo off
setlocal

node "%~dp0scripts\package.js" %*
exit /b %ERRORLEVEL%
