#!/usr/bin/env bash
set -euo pipefail

LABEL="com.passenger.content-workbench"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
PLIST_DIR="$HOME/Library/LaunchAgents"
PLIST_PATH="$PLIST_DIR/$LABEL.plist"
LOG_DIR="$APP_DIR/data/logs"
OUT_LOG="$LOG_DIR/workbench.out.log"
ERR_LOG="$LOG_DIR/workbench.err.log"
PORT="${PORT:-3001}"
UID_NUM="$(id -u)"

NODE_BIN="$(command -v node || true)"
if [[ -z "$NODE_BIN" ]]; then
  for c in /opt/homebrew/bin/node /usr/local/bin/node; do
    if [[ -x "$c" ]]; then NODE_BIN="$c"; break; fi
  done
fi
if [[ -z "$NODE_BIN" ]]; then
  echo "❌ 未找到 node 可执行文件，请先安装 Node.js" >&2
  exit 1
fi
NODE_DIR="$(dirname "$NODE_BIN")"
TSX_CLI="$APP_DIR/node_modules/tsx/dist/cli.mjs"
if [[ ! -f "$TSX_CLI" ]]; then
  echo "❌ 未找到 $TSX_CLI，请先执行 npm install" >&2
  exit 1
fi

FULL_PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$HOME/Documents/Playground/bin:$NODE_DIR:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

write_plist() {
  mkdir -p "$PLIST_DIR" "$LOG_DIR"
  cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LABEL</string>

  <key>ProgramArguments</key>
  <array>
    <string>$NODE_BIN</string>
    <string>$TSX_CLI</string>
    <string>$APP_DIR/server/index.ts</string>
  </array>

  <key>WorkingDirectory</key>
  <string>$APP_DIR</string>

  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>$HOME</string>
    <key>PATH</key>
    <string>$FULL_PATH</string>
    <key>PORT</key>
    <string>$PORT</string>
    <key>NODE_ENV</key>
    <string>production</string>
    <key>WORKBENCH_PRODUCTION</key>
    <string>1</string>
  </dict>

  <key>RunAtLoad</key>
  <true/>

  <key>KeepAlive</key>
  <true/>

  <key>ThrottleInterval</key>
  <integer>5</integer>

  <key>StandardOutPath</key>
  <string>$OUT_LOG</string>

  <key>StandardErrorPath</key>
  <string>$ERR_LOG</string>
</dict>
</plist>
EOF
}

wait_healthy() {
  local tries=30
  for ((i = 1; i <= tries; i++)); do
    if curl --noproxy '*' --max-time 2 -fsS "http://127.0.0.1:$PORT/api/auth/token" 2>/dev/null |
      "$NODE_BIN" -e 'try { const auth = JSON.parse(require("fs").readFileSync(0)); if (!auth.token || auth.redactionGateway !== 1 || auth.maitianFlow !== 2) process.exit(1); } catch { process.exit(1); }'; then
      echo "✅ 工作台、脱敏网关与麦田分发均已就绪 http://127.0.0.1:$PORT"
      return 0
    fi
    sleep 0.5
  done
  echo "⚠️ 服务未通过脱敏或麦田版本检查，请查看错误日志: $ERR_LOG" >&2
  tail -n 30 "$ERR_LOG" >&2 || true
  return 1
}

cmd="${1:-status}"
case "$cmd" in
  install)
    if [[ ! -f "$APP_DIR/dist/index.html" ]]; then
      echo "📦 未发现 dist/index.html，先执行前端构建..."
      (cd "$APP_DIR" && npm run build)
    fi
    write_plist
    launchctl bootout "gui/$UID_NUM/$LABEL" >/dev/null 2>&1 || true
    launchctl bootstrap "gui/$UID_NUM" "$PLIST_PATH"
    launchctl enable "gui/$UID_NUM/$LABEL" >/dev/null 2>&1 || true
    echo "🚀 已安装并启动 macOS LaunchAgent: $PLIST_PATH"
    wait_healthy
    ;;
  restart)
    if [[ ! -f "$PLIST_PATH" ]]; then
      exec bash "$0" install
    fi
    write_plist
    if launchctl print "gui/$UID_NUM/$LABEL" >/dev/null 2>&1; then
      launchctl kickstart -k "gui/$UID_NUM/$LABEL"
    else
      launchctl bootstrap "gui/$UID_NUM" "$PLIST_PATH"
    fi
    echo "🔄 已热重启工作台常驻服务..."
    wait_healthy
    ;;
  status)
    echo "Plist: $PLIST_PATH ($( [[ -f "$PLIST_PATH" ]] && echo '已安装' || echo '未安装' ))"
    if launchctl print "gui/$UID_NUM/$LABEL" >/dev/null 2>&1; then
      launchctl print "gui/$UID_NUM/$LABEL" | grep -E 'state =|pid =|last exit code =' || true
    else
      echo "LaunchAgent 状态: 未加载"
    fi
    if curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
      echo "HTTP 健康检查: $(curl -fsS "http://127.0.0.1:$PORT/api/health")"
    else
      echo "HTTP 健康检查: 不可达 (http://127.0.0.1:$PORT)"
    fi
    ;;
  logs)
    echo "=== STDOUT ($OUT_LOG) ==="
    tail -n 40 "$OUT_LOG" 2>/dev/null || echo "(暂无日志)"
    echo "=== STDERR ($ERR_LOG) ==="
    tail -n 40 "$ERR_LOG" 2>/dev/null || echo "(暂无错误)"
    ;;
  uninstall)
    launchctl bootout "gui/$UID_NUM/$LABEL" >/dev/null 2>&1 || true
    rm -f "$PLIST_PATH"
    echo "🗑️ 已停止并卸载 macOS LaunchAgent ($LABEL)"
    ;;
  *)
    echo "用法: bash scripts/launchd-service.sh {install|restart|status|logs|uninstall}"
    exit 1
    ;;
esac
