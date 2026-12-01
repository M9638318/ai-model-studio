@echo off
chcp 65001 >nul
title AI 模型控制台
cd /d "%~dp0"
echo ============================================================
echo   AI 模型控制台 - 正在启动本地服务
echo   浏览器将打开 http://127.0.0.1:8765
echo   关闭本窗口即可停止服务
echo ============================================================
python --version >nul 2>&1
if errorlevel 1 (
    echo [错误] 未检测到 Python，请先安装 Python 3.9+ 并勾选 Add to PATH
    pause
    exit /b
)
python -c "import flask, requests" >nul 2>&1
if errorlevel 1 (
    echo 首次运行，正在安装依赖 flask / requests ...
    python -m pip install flask requests -q
)
start "" http://127.0.0.1:8765
python app.py
pause
