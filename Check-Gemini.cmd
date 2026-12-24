@echo off
setlocal
pushd "%~dp0" || exit /b 1
set "GEMINI_API_KEY="
set "GEMINI_MODEL=gemini-3.1-flash-lite"
set "TWIGGY_DATA_DIR=data/twiggy_genie_v1"
call npm.cmd run build
if errorlevel 1 goto failed
set "TWIGGY_RESUME="
if /i "%~1"=="resume" set "TWIGGY_RESUME=1"
if defined TWIGGY_RESUME (echo Resume mode. No requests until you approve a batch.) else (echo Twiggy will send one simulated cart question to Google Gemini.)
echo This may use quota or incur charges. Press Ctrl+C to cancel.
powershell.exe -NoProfile -Command "$ErrorActionPreference='Stop'; $key=Read-Host 'Gemini API key (hidden)' -AsSecureString; try { if (!$key.Length) { Write-Host 'No key entered. Nothing sent.'; exit 1 }; $env:GEMINI_API_KEY=[System.Net.NetworkCredential]::new('', $key).Password; node .\scripts\check-gemini.mjs; exit $LASTEXITCODE } finally { $env:GEMINI_API_KEY=$null; $key.Dispose() }"
if errorlevel 1 goto failed
popd
pause
exit /b 0
:failed
echo Twiggy stopped. See the message above.
popd
pause
exit /b 1
