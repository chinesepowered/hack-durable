#!/usr/bin/env bash
# Register the agent in Nasiko and give it an LLM-router config (one time).
# Needs the nasiko CLI (curl -fsSL https://registry.nasiko.com/r/nasiko/install | bash) and an account
# (Nasiko Cloud: https://app.nasiko.com, hackathon promo code NASIKOHACK).
set -euo pipefail
: "${OPENAI_API_KEY:?set OPENAI_API_KEY}"
CLUSTER=${NASIKO_URL:-https://free.app.nasiko.com}
nasiko connect "$CLUSTER" --name npt 2>/dev/null || true            # device login in the browser
URL=$(jq -r '.clusters[.active].url' ~/.nasiko/config.json)
TOK=$(jq -r '.clusters[.active].token' ~/.nasiko/config.json)
curl -sf -X POST "$URL/api/agents" -H "Authorization: Bearer $TOK" -H 'content-type: application/json' \
  -d @AgentCard.json >/dev/null && echo "registered agent never-pay-twice" || echo "agent already registered"
nasiko llm-config create --name luna --provider openai --model "${OPENAI_MODEL:-gpt-6-luna}" \
  --api-key-secret NPT_OPENAI_KEY --secret-value "$OPENAI_API_KEY" || true
nasiko llm-config attach never-pay-twice luna
nasiko llm-config get never-pay-twice
