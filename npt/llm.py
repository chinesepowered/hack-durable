"""LLM calls through any OpenAI-compatible endpoint (W&B Inference by default, or Nasiko's LLM router).

Returns plain dicts so results can be checkpointed in the Diagrid workflow history as-is.
"""

from __future__ import annotations

from typing import Any

from openai import OpenAI

from .config import LLM_API_KEY, LLM_BASE_URL, LLM_MODEL, LLM_PRICE_IN, LLM_PRICE_OUT, LLM_THINKING

_client: OpenAI | None = None


def client() -> OpenAI:
    global _client
    if _client is None:
        _client = OpenAI(base_url=LLM_BASE_URL, api_key=LLM_API_KEY or "unset", max_retries=2, timeout=60)
    return _client


def _nasiko_client() -> OpenAI | None:
    """Nasiko's LLM router, when routing is on (NASIKO_ROUTER=1)."""
    from . import nasiko

    if not nasiko.ENABLED:
        return None
    try:
        return OpenAI(base_url=nasiko.router_base_url(), api_key=nasiko.routing_token(), max_retries=0, timeout=60)
    except Exception:
        return None


def chat(messages: list[dict], tools: list[dict] | None = None, json_mode: bool = False,
         max_tokens: int = 900, traceparent: str | None = None) -> dict[str, Any]:
    kwargs: dict[str, Any] = {"model": LLM_MODEL, "messages": messages}
    if "api.openai.com" in LLM_BASE_URL or LLM_MODEL.startswith("gpt-"):
        # OpenAI reasoning models: function tools on /v1/chat/completions need reasoning_effort "none"
        kwargs["max_completion_tokens"] = max_tokens
        kwargs["reasoning_effort"] = "none" if (tools or not LLM_THINKING) else "low"
    else:
        # vLLM-style open models (e.g. Qwen on W&B Inference): turn thinking off for speed
        kwargs["max_tokens"] = max_tokens
        kwargs["temperature"] = 0.1
        kwargs["extra_body"] = {"chat_template_kwargs": {"enable_thinking": LLM_THINKING}}
    if tools:
        kwargs["tools"] = tools
    if json_mode:
        kwargs["response_format"] = {"type": "json_object"}
    via = "direct"
    r = None
    if traceparent:
        from . import nasiko

        nc = _nasiko_client()
        if nc is not None:
            try:
                r = nc.chat.completions.create(**kwargs,
                                               extra_headers={"traceparent": nasiko.child_traceparent(traceparent)})
                via = "nasiko"
            except Exception as e:  # flow ended / token expired: never let observability stop a payment run
                via = f"direct (nasiko refused: {str(e)[:80]})"
    if r is None:
        r = client().chat.completions.create(**kwargs)
    msg = r.choices[0].message
    tin = r.usage.prompt_tokens if r.usage else 0
    tout = r.usage.completion_tokens if r.usage else 0
    tool_calls = [{"id": tc.id, "name": tc.function.name, "arguments": tc.function.arguments or "{}"}
                  for tc in (msg.tool_calls or [])]
    out_msg: dict[str, Any] = {"role": "assistant", "content": msg.content or ""}
    if tool_calls:
        out_msg["tool_calls"] = [{"id": t["id"], "type": "function",
                                  "function": {"name": t["name"], "arguments": t["arguments"]}} for t in tool_calls]
    return {
        "message": out_msg,
        "tool_calls": tool_calls,
        "tokens_in": tin,
        "tokens_out": tout,
        "tokens": tin + tout,
        "cost_usd": tin / 1e6 * LLM_PRICE_IN + tout / 1e6 * LLM_PRICE_OUT,
        "model": r.model or LLM_MODEL,
        "via": via,
        "finish_reason": r.choices[0].finish_reason,
    }
