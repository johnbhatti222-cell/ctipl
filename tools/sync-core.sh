#!/usr/bin/env bash
# Copies the shared backend logic into the frontend so demo mode matches the backend.
# Run after editing backend/Core.gs or backend/Tenancy.gs.
set -euo pipefail
cd "$(dirname "$0")/.."
cp backend/Core.gs frontend/js/crm-core.js
cp backend/Tenancy.gs frontend/js/crm-tenancy.js
echo "frontend/js/crm-core.js and crm-tenancy.js updated from backend/"
