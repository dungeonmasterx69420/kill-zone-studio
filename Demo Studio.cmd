@echo off
rem Kill-Zone Demo Studio: starts the local server and opens the app window.
rem It quits by itself a few seconds after the app window is closed.
cd /d "%~dp0"
title Kill-Zone Demo Studio
where node >nul 2>nul || (echo Node.js 22.18 or newer is needed: https://nodejs.org/ & pause & exit /b 1)
if not exist node_modules (echo Installing packages... & call npm install || (pause & exit /b 1))
node server/main.ts %*
if errorlevel 1 pause
