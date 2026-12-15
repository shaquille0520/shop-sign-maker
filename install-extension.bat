@echo off
rem Appliance Crush - install the Wix Auto-Fill extension in Chrome
set "EXT=%~dp0wix-extension"
echo %EXT%| clip
echo.
echo   Installing the Wix Auto-Fill extension
echo   ---------------------------------------
echo   The extension folder is:
echo     %EXT%
echo   (already copied - you can paste it with Ctrl+V)
echo.
echo   Chrome is opening its Extensions page. There:
echo     1. Turn on "Developer mode" (top right).
echo     2. Click "Load unpacked".
echo     3. Click the address bar at the top of the folder window, press Ctrl+V, then Enter,
echo        then click "Select Folder".
echo   That is it. Pin it with the jigsaw icon if you like.
echo.
echo   If Chrome did not open the page, type  chrome://extensions  in the address bar.
echo.
start "" chrome "chrome://extensions/"
pause
