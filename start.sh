#!/bin/bash
set -e
cd "$(dirname "$0")"

export APP_PORT=${APP_PORT:-3001}
export BACKEND_PORT=$((${APP_PORT:-3001} + 100))
export PATH="$HOME/.local/bin:$PATH"
export UV_LINK_MODE=copy
export UV_PROJECT_ENVIRONMENT="$HOME/.cache/sale-items-venv"

if [ -f /usr/local/lib/workshop-devguard.sh ]; then
    source /usr/local/lib/workshop-devguard.sh
    devguard_acquire "$APP_PORT" "$BACKEND_PORT"
fi

# Start backend
uv run --no-sync uvicorn backend.app.main:app --host 0.0.0.0 --port "$BACKEND_PORT" &
BACKEND_PID=$!

# Start frontend
FRONTEND_DIR="$HOME/Projects/Sale-items-inventory-frontend"
if [ ! -x "$FRONTEND_DIR/node_modules/.bin/vite" ]; then
    echo "Frontend dependencies not found at $FRONTEND_DIR" >&2
    kill "$BACKEND_PID"
    exit 1
fi
cd "$FRONTEND_DIR"
BACKEND_PORT="$BACKEND_PORT" npx vite --port "$APP_PORT" --strictPort &
FRONTEND_PID=$!

# Wait for either to exit
wait $BACKEND_PID $FRONTEND_PID
