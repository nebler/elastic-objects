"""For e2e.py only: stands in for LiteLLM's virtual keys, which need PostgreSQL.
The key `sk-org:e2e,key:1` names its allowances itself. Do not use this anywhere else."""
from litellm.proxy._types import UserAPIKeyAuth


async def who(request, api_key: str) -> UserAPIKeyAuth:
    names = [n for n in api_key.removeprefix("sk-").split(",") if ":" in n]
    return UserAPIKeyAuth(api_key=api_key, metadata={"allowance": names} if names else {})
