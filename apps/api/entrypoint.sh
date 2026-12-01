#!/bin/sh
set -eu

if [ "${AUTO_MIGRATE:-true}" = "true" ] && [ "${1:-}" = "uvicorn" ]; then
  echo "[homeatlas-api] Running database migrations (alembic upgrade head)..."
  python -m alembic upgrade head
fi

exec "$@"
