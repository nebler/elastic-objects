"""LiteLLM proxy: hold the most a request can cost in an allowance before the
provider is called, and settle the real cost afterwards.

config.yaml:

    litellm_settings:
      callbacks: allowance_hook.allowance

Environment: ALLOWANCE_URL, ALLOWANCE_TOKEN, and ALLOWANCE_REGION (us-east, us-west, eu, asia, sa).

A virtual key names its allowances in its metadata, and all of them have to agree:

    {"allowance": ["org:acme", "team:search"]}

A key without this is left alone. Tested with LiteLLM 1.115.1. The estimate is
LiteLLM's own (`estimate_request_max_cost`), which is not a public API, so
check it when you upgrade.
"""
import asyncio
import math
import os
import uuid
from dataclasses import dataclass, field
from decimal import Decimal

import httpx
import litellm
from fastapi import HTTPException
from litellm.integrations.custom_logger import CustomLogger
from litellm.proxy.spend_tracking.budget_reservation import count_request_input_tokens, estimate_request_max_cost

TTL_MS = int(os.environ.get("ALLOWANCE_TTL_MS", "900000"))  # longer than any request
ROUTES = {"completion": "/v1/chat/completions", "acompletion": "/v1/chat/completions"}


def micro_dollars(usd: float) -> int:
    """Rounded up, so that a sum of holds is never too small."""
    return math.ceil(Decimal(str(usd)) * 1_000_000)


def certainly_free(e: BaseException) -> bool:
    """Did the provider certainly not charge for this attempt? It answered with an error, or was never reached."""
    seen: BaseException | None = e
    while seen is not None:
        if isinstance(seen, (httpx.ConnectError, httpx.ConnectTimeout)):
            return True
        if isinstance(seen, (httpx.TransportError, litellm.Timeout, litellm.APIConnectionError)):
            return False
        seen = seen.__cause__ or seen.__context__
    status = getattr(e, "status_code", None)
    return isinstance(status, int) and 400 <= status < 500 and status not in (408, 499)


@dataclass
class Request:
    allowance: list[str]
    amount: int
    call: str
    #: One per attempt at the provider that may have been charged for, and one for the attempt under way.
    holds: list[str] = field(default_factory=list)
    doubtful: bool = False


class Allowance(CustomLogger):
    def __init__(self) -> None:
        super().__init__()
        self.open: dict[str, Request] = {}
        self.http: httpx.AsyncClient | None = None
        self.background: set[asyncio.Task] = set()

    async def post(self, path: str, body: dict) -> dict:
        self.http = self.http or httpx.AsyncClient(
            base_url=os.environ["ALLOWANCE_URL"],
            headers={"authorization": f"Bearer {os.environ['ALLOWANCE_TOKEN']}", "x-allowance-region": os.environ.get("ALLOWANCE_REGION", "us-east")},
            timeout=15,
        )
        for attempt in range(4):
            try:
                r = await self.http.post(path, json={**body, "repeat": True} if attempt and path == "/v1/reserve" else body)
                if r.status_code < 500 or "granted" in r.text:
                    return r.json()
            except httpx.TransportError:
                pass
            await asyncio.sleep(0.1 * 2**attempt)
        return {"granted": False, "reason": "unavailable", "settled": False}

    async def hold(self, r: Request) -> None:
        got = await self.post("/v1/reserve", {"allowance": r.allowance, "call": r.call, "token": uuid.uuid4().hex, "amount": r.amount, "ttlMs": TTL_MS})
        if got.get("granted"):
            r.holds.append(got["hold"])
            return
        reason = got.get("reason") or got.get("error") or "unavailable"
        # Fail closed: no answer, no call.
        refused = reason in ("exhausted", "in_debt", "not_found")
        raise HTTPException(status_code=402 if refused else 503, detail={"error": f"allowance: {reason}", "allowance": got.get("allowance")})

    def later(self, path: str, body: dict) -> None:
        """Nobody's answer waits for a settlement. If this process dies first, the hold expires and is charged in full."""
        task = asyncio.create_task(self.post(path, body))
        self.background.add(task)
        task.add_done_callback(self.background.discard)

    # ---- LiteLLM's hooks, in the order in which they run --------------------

    async def async_pre_call_hook(self, user_api_key_dict, cache, data, call_type):
        names = (user_api_key_dict.metadata or {}).get("allowance")
        if not names:
            return None
        from litellm.proxy.proxy_server import llm_router

        route = ROUTES.get(call_type)
        cost = None
        if route:
            counts = await count_request_input_tokens(request_body=data, route=route, llm_router=llm_router, team_id=user_api_key_dict.team_id)
            cost = estimate_request_max_cost(data, route, llm_router, counts)
        if not cost:
            raise HTTPException(status_code=400, detail={"error": f"allowance: no upper bound is known for the cost of this {call_type} request"})
        call = data.setdefault("litellm_call_id", str(uuid.uuid4()))
        r = Request([names] if isinstance(names, str) else list(names), micro_dollars(cost), call)
        await self.hold(r)
        self.open[call] = r
        return None

    async def async_pre_call_deployment_hook(self, kwargs, call_type):
        """Before every attempt. If the one before may have been charged for, this one needs a hold of its own."""
        r = self.open.get(kwargs.get("litellm_call_id") or "")
        if r and r.doubtful:
            await self.hold(r)
            r.doubtful = False
        return None

    async def async_post_call_failure_deployment_hook(self, request_data, exception, call_type, fallback_depth=None):
        r = self.open.get(request_data.get("litellm_call_id") or "")
        if r and not certainly_free(exception):
            r.doubtful = True

    async def async_log_success_event(self, kwargs, response_obj, start_time, end_time):
        """Also at the end of a stream."""
        r = self.open.pop(kwargs.get("litellm_call_id") or "", None)
        if r is None:
            return
        cost = kwargs.get("response_cost")
        *lost, last = r.holds
        for h in lost:
            self.later("/v1/settle", {"hold": h, "used": r.amount})
        self.later("/v1/settle", {"hold": last, "used": r.amount if cost is None else micro_dollars(cost)})

    async def async_post_call_failure_hook(self, request_data, original_exception, user_api_key_dict, traceback_str=None):
        """The request failed for good."""
        r = self.open.pop(request_data.get("litellm_call_id") or "", None)
        if r is None:
            return None
        *lost, last = r.holds
        for h in lost:
            self.later("/v1/settle", {"hold": h, "used": r.amount})
        if r.doubtful:
            self.later("/v1/settle", {"hold": last, "used": r.amount})
        else:
            self.later("/v1/release", {"hold": last})
        return None


allowance = Allowance()
