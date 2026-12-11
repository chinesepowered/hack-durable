#!/usr/bin/env bash
# Create the Diagrid project + App ID the agent runs under, and print the .env values.
# Needs the Diagrid CLI (https://docs.diagrid.io/getting-started/local-installation) and either
# `diagrid login` or DIAGRID_API_KEY in the environment.
set -euo pipefail
PROJECT=${DIAGRID_PROJECT:-npt-signed}
APP_ID=${DAPR_APP_ID:-ap-agent}
[ -n "${DIAGRID_API_KEY:-}" ] && diagrid login --api-key "$DIAGRID_API_KEY" >/dev/null
# signing can only be set at creation: every run gets a tamper-evident, verifiable history
diagrid project create "$PROJECT" --enable-workflow-history-signing --wait 2>/dev/null || true
diagrid project use "$PROJECT"
TOKEN_LINE=$(diagrid appid create "$APP_ID" --project "$PROJECT" --wait --ignore-if-exists 2>&1 | grep -o 'diagrid://[^ ]*' || true)
P=$(diagrid project get "$PROJECT" -o json)
echo "DIAGRID_PROJECT=$PROJECT"
echo "DAPR_APP_ID=$APP_ID"
echo "DAPR_GRPC_ENDPOINT=$(echo "$P" | jq -r '.status.endpoints.grpc.url')"
echo "DAPR_HTTP_ENDPOINT=$(echo "$P" | jq -r '.status.endpoints.http.url')"
if [ -n "$TOKEN_LINE" ]; then echo "DAPR_API_TOKEN=$TOKEN_LINE"; else
  echo "# DAPR_API_TOKEN: copy it from the Diagrid console (App IDs -> $APP_ID -> API token)"; fi
