@echo off
rem Starts the Luna panel on Windows: http://localhost:5173
cd /d "%~dp0"
set PYTHONUTF8=1
set LUNA_EMOTION_PYTHON=%~dp0.venv-emotion\Scripts\python.exe
set LUNA_AUDIO_PYTHON=%~dp0..\speech\.venv\Scripts\python.exe
set LUNA_XTTS_MODEL=%~dp0..\speech\.cache\huggingface\hub\models--tts-hub--XTTS-v2\snapshots\345b56f6fbe25cca7103f7f34e471b8fe8e4945f
if not defined LUNA_CODEX_MODEL set LUNA_CODEX_MODEL=gpt-6-luna
npm run dev
