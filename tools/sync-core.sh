#!/usr/bin/env bash
# Copies the shared business logic into the frontend so demo mode matches the backend.
# Run after editing backend/Core.gs.
set -euo pipefail
cd "$(dirname "$0")/.."
cp backend/Core.gs frontend/js/crm-core.js
echo "frontend/js/crm-core.js updated from backend/Core.gs"
