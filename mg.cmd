@echo off
rem mg - one entry, three engines. ASCII-only on purpose: cmd.exe reads this
rem file as ANSI, so Chinese comments would turn into mojibake.
rem 2026-11-30: the shell used to be a bare "node atwo.mjs %*" alias, which made
rem atwo both the engine and the product face. Route the engine-specific verbs
rem here; everything else still goes to atwo untouched.
setlocal
set "HERE=%~dp0"
if /I "%~1"=="status" (
  node "%HERE%tools\mg-status.mjs" %2 %3 %4
  exit /b %ERRORLEVEL%
)
if /I "%~1"=="attack" (
  node "%HERE%rebellion\rebellion.mjs" %2 %3 %4
  exit /b %ERRORLEVEL%
)
if /I "%~1"=="evolve" (
  node "%HERE%owta\evolve.mjs" %2 %3 %4
  exit /b %ERRORLEVEL%
)
node "%HERE%atwo.mjs" %*
