#!/usr/bin/env bash
# AI 模型控制台 · Linux / macOS 启动脚本
cd "$(dirname "$0")" || exit 1
echo "============================================================"
echo "  AI 模型控制台 - 正在启动本地服务"
echo "  浏览器打开 http://127.0.0.1:8765"
echo "  按 Ctrl+C 停止服务"
echo "============================================================"
PY=$(command -v python3 || command -v python)
if [ -z "$PY" ]; then echo "[错误] 未检测到 Python 3"; exit 1; fi
$PY -c "import flask, requests" 2>/dev/null || $PY -m pip install flask requests -q
$PY app.py
