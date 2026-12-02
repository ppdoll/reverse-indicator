@echo off
rem 작업 스케줄러가 매일 오후 1시에 실행한다(보조). 분석은 Claude 예약 작업이 정오에 크롬 Gemini 앱으로 먼저 하고, 여기선 남은 대기 영상만 자막+Claude 로 분석·채점 후 바뀌었으면 GitHub 로 푸시 → Vercel 자동 배포.
cd /d "%~dp0"
set PYTHONUTF8=1
set PYTHONIOENCODING=utf-8
rem git 푸시 때 계정 선택 창을 띄우지 않는다(저장소에 credential.https://github.com.username=ppdoll 고정)
set GCM_INTERACTIVE=never
set PATH=%USERPROFILE%\.local\bin;%PATH%
if not exist logs mkdir logs
echo ===== %date% %time% ===== >> logs\run.log
".venv\Scripts\python.exe" pipeline\run.py --push >> logs\run.log 2>&1
