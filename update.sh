#!/usr/bin/env bash
# One-command Linux / macOS updater for the Multi-Vendor SNMP Simulator
# Usage:
#   ./update.sh           # Update native Python + React installation
#   ./update.sh --docker  # Pull latest changes and rebuild Docker Compose stack

set -euo pipefail
cd "$(dirname "$0")"

MODE="native"
if [[ "${1:-}" == "--docker" ]]; then
    MODE="docker"
fi

STASHED=0
if [[ -n "$(git status --porcelain)" ]]; then
    echo "Stashing local changes (e.g. config/ or profiles/) before pulling..."
    git stash push -u -m "pre-update-auto-stash" >/dev/null
    STASHED=1
fi

restore_stash() {
    if [[ "$STASHED" -eq 1 ]]; then
        echo "Restoring local changes..."
        git stash pop
    fi
}
trap restore_stash EXIT

echo "Pulling latest updates from origin..."
git pull --ff-only

# Restore stash right after pull so Docker / native build sees user config
trap - EXIT
restore_stash

if [[ "$MODE" == "docker" ]]; then
    echo "Rebuilding and restarting Docker Compose stack..."
    docker compose up -d --build
    echo "Docker update complete!"
    exit 0
fi

if [[ ! -x ".venv/bin/python" ]]; then
    echo "Creating Python virtual environment..."
    python3 -m venv .venv
fi

echo "Updating Python dependencies..."
.venv/bin/pip install -r requirements.txt

echo "Rebuilding React Web Dashboard..."
npm --prefix frontend install
npm --prefix frontend run build

echo ""
echo "Update complete! Start the simulator with:"
echo "  source .venv/bin/activate && python -m backend.main"
