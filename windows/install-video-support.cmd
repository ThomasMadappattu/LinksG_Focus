@echo off
title Links Focus - video support
echo This installs three free programs with winget, so Links can search and play YouTube:
echo.
echo   mpv     plays the videos
echo   yt-dlp  finds the video streams
echo   deno    is needed by yt-dlp for YouTube
echo.
choice /m "Continue"
if errorlevel 2 exit /b
winget install -e --id shinchiro.mpv
winget install -e --id yt-dlp.yt-dlp
winget install -e --id DenoLand.Deno
echo.
echo Done. Please restart Links Focus. If videos stop playing later, run:
echo   winget upgrade yt-dlp.yt-dlp
pause
