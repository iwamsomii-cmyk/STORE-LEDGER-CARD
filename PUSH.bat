@echo off
setlocal
cd /d "%~dp0"
where git >nul 2>nul || (echo Git is not installed. Install it from https://git-scm.com then run this file again. & goto end)
if exist ".git" goto commit

echo This folder is not linked to GitHub yet.
set "REPO="
set /p REPO=Paste your repository address, for example https://github.com/yourname/store-ledger-app.git : 
if "%REPO%"=="" goto end
git init -q || goto failed
git remote add origin "%REPO%" || goto unlink
git fetch -q origin main || goto unlink
git reset -q origin/main || goto unlink
git branch -M main || goto unlink

:commit
git add -A || goto failed
echo.
echo Files that will be sent to GitHub:
git status --short
echo.
choice /m "Send these changes now"
if errorlevel 2 goto end
git diff --cached --quiet || git commit -q -m "Complete data fetch, whole-year reports, English messages" || goto failed
git push -u origin HEAD:main || goto failed
echo.
echo DONE. Open the Actions tab on GitHub and wait for every job to turn green.
goto end

:unlink
rmdir /s /q ".git"
:failed
echo.
echo FAILED. Take a screenshot of this window and send it for help.
:end
echo.
pause
