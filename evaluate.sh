#!/bin/sh
# Run from anywhere. Keep the API credential out of build tools and child processes.
set -eu
cd "$(dirname "$0")"
umask 077
if [ -x /usr/libexec/java_home ] && ! java -version 2>&1 | grep -Eq 'version "(2[1-9]|[3-9][0-9])\.'; then
  JAVA_HOME=$(/usr/libexec/java_home)
  export JAVA_HOME
fi
if [ -n "${JAVA_HOME:-}" ]; then PATH="$JAVA_HOME/bin:$PATH"; export PATH; fi
if [ -z "${PYTHON:-}" ]; then
  for p in .venv/bin/python target/venv/bin/python python3.13 python3; do
    if command -v "$p" >/dev/null && "$p" -c 'import mcp' 2>/dev/null; then PYTHON=$p; break; fi
  done
fi
export PYTHON="${PYTHON:-python3}"
exec node frontend/eval/run.mjs "$@"
