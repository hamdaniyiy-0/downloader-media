#!/usr/bin/env bash
# Entrypoint container: nyalakan server PO Token bgutil di background,
# lalu jalankan API MediaVault. Plugin yt-dlp otomatis memakai server ini
# (default http://127.0.0.1:4416) tanpa perlu flag tambahan.
set -uo pipefail

POT_PORT="${BGUTIL_POT_PORT:-4416}"
POT_LOG="/tmp/bgutil-pot.log"
POT_PID=""

cleanup() {
  if [ -n "$POT_PID" ] && kill -0 "$POT_PID" 2>/dev/null; then
    kill "$POT_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT TERM INT

if [ -f /opt/bgutil/server/build/main.js ]; then
  echo "[start] Menjalankan server PO Token bgutil pada 127.0.0.1:${POT_PORT}"
  node /opt/bgutil/server/build/main.js --port "$POT_PORT" --host 127.0.0.1 \
    >"$POT_LOG" 2>&1 &
  POT_PID=$!

  # Tunggu server benar-benar siap sebelum request pertama masuk.
  ready=0
  for _ in $(seq 1 40); do
    if curl -fsS "http://127.0.0.1:${POT_PORT}/ping" >/dev/null 2>&1; then
      ready=1
      break
    fi
    if ! kill -0 "$POT_PID" 2>/dev/null; then
      break
    fi
    sleep 0.5
  done

  if [ "$ready" = "1" ]; then
    echo "[start] Server PO Token siap (pid ${POT_PID})"
  else
    echo "[start] PERINGATAN: server PO Token tidak merespons. Log terakhir:"
    tail -n 20 "$POT_LOG" 2>/dev/null || true
  fi
else
  echo "[start] PERINGATAN: bgutil POT server tidak ditemukan; lanjut tanpa PO Token."
fi

npm start &
APP_PID=$!

# Teruskan sinyal berhenti dari Docker ke proses aplikasi.
forward_term() {
  kill -TERM "$APP_PID" 2>/dev/null || true
}
trap 'forward_term; cleanup' TERM INT

wait "$APP_PID"
EXIT_CODE=$?
cleanup
exit "$EXIT_CODE"
