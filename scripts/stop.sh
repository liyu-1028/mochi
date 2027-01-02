#!/usr/bin/env bash
# Mochi 本地开发一键停止。
#
# 用法：
#   ./scripts/stop.sh        # 停止 Tauri 桌面端 + sidecar + vite（已运行则跳过）
#
# 注意：echo 中变量后紧跟全角字符时必须用 ${VAR} 花括号形式（bash 多字节解析坑）。
set -uo pipefail

SIDECAR_PORT=8199
WEB_PORT=1420

stop_port() { # stop_port <port> <名称>
  local port=$1 name=$2
  local pids
  pids="$(lsof -ti :"${port}" 2>/dev/null || true)"
  if [ -n "$pids" ]; then
    echo "$pids" | xargs kill 2>/dev/null
    sleep 1
    # 仍未退出则强杀
    pids="$(lsof -ti :"${port}" 2>/dev/null || true)"
    [ -n "$pids" ] && echo "$pids" | xargs kill -9 2>/dev/null
    echo "✓ ${name} 已停止（端口 ${port}）"
  else
    echo "· ${name} 未在运行（端口 ${port}）"
  fi
}

# 1. 桌面应用（Tauri 二进制）；关闭 Tauri 会顺带让 vite/sidecar 子进程清理
pkill -f "target/debug/mochi-desktop" 2>/dev/null && echo "✓ Tauri 桌面应用已停止" || echo "· Tauri 桌面应用未在运行"

# 2. 兜底：清理可能残留的进程树（pnpm/uv 包装进程）
pkill -f "uvicorn mochi_server.main:app" 2>/dev/null
pkill -f "mochi/node_modules/.pnpm/.*vite" 2>/dev/null

# 3. 端口兜底（处理通过端口持有但未匹配 pkill 模式的情况）
stop_port "$WEB_PORT" "前端"
stop_port "$SIDECAR_PORT" "sidecar"
