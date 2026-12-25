#!/usr/bin/env bash
# Native-mode E2E verification wrapper for BoxCompute VM.
# Usage:
#   ./scripts/e2e_boxcompute.sh [--update] [--base-url http://127.0.0.1:8080] [--report /tmp/e2e_report.json]

set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
BASE_URL="${SIM_BASE_URL:-http://127.0.0.1:8080}"
SNMP_HOST="${SIM_SNMP_HOST:-127.0.0.1}"
REPORT_PATH="${E2E_REPORT_PATH:-/tmp/e2e_report.json}"
ISSUE_BODY_PATH="${E2E_ISSUE_BODY_PATH:-/tmp/e2e_issue_body.md}"
SHA_FILE="${LAST_TESTED_SHA_FILE:-/workspace/.last_tested_sha}"
DO_UPDATE=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --update)
      DO_UPDATE=1
      shift
      ;;
    --base-url)
      BASE_URL="$2"
      shift 2
      ;;
    --snmp-host)
      SNMP_HOST="$2"
      shift 2
      ;;
    --report)
      REPORT_PATH="$2"
      shift 2
      ;;
    --repo-dir)
      REPO_DIR="$2"
      shift 2
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

cd "$REPO_DIR"

if [[ "$DO_UPDATE" -eq 1 ]]; then
  if [[ -n "$(git status --porcelain)" ]]; then
    echo "Refusing --update because working tree has uncommitted changes." >&2
    exit 2
  fi
  ./update.sh
fi

PYTHON_BIN="$REPO_DIR/.venv/bin/python"
if [[ ! -x "$PYTHON_BIN" ]]; then
  PYTHON_BIN="python3"
fi

SCRIPT_PATH="$(cd "$(dirname "$0")" && pwd)/e2e_boxcompute.py"
set +e
"$PYTHON_BIN" "$SCRIPT_PATH" \
  --base-url "$BASE_URL" \
  --snmp-host "$SNMP_HOST" \
  --repo-dir "$REPO_DIR" \
  --report "$REPORT_PATH" \
  --issue-body "$ISSUE_BODY_PATH"
STATUS=$?
set -e

if [[ "$STATUS" -eq 0 && -z "$(git status --porcelain 2>/dev/null || true)" ]]; then
  mkdir -p "$(dirname "$SHA_FILE")"
  git rev-parse HEAD > "$SHA_FILE"
  echo "Recorded last tested SHA in $SHA_FILE"
fi

exit "$STATUS"
