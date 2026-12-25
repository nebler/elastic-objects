"""End to end on this machine: LiteLLM's real proxy with the hook, the allowance
in local workerd, and a fake model server that keeps the true bill.

    pip install 'litellm[proxy]==1.115.1'      # in a virtual environment
    python e2e.py

It starts three processes on ports 8830 to 8832, and stops them again.
"""
import asyncio
import os
import secrets
import signal
import subprocess
import sys
import time
from pathlib import Path

import httpx

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
TOKEN = secrets.token_hex(16)
ALLOWANCE, UPSTREAM, PROXY = "http://127.0.0.1:8830", "http://127.0.0.1:8831", "http://127.0.0.1:8832"
MAX_TOKENS = 100


def start(cmd: list[str], cwd: Path, env: dict[str, str]) -> subprocess.Popen:
    out = None if os.environ.get("VERBOSE") else subprocess.DEVNULL
    return subprocess.Popen(cmd, cwd=cwd, env={**os.environ, **env}, stdout=out, stderr=out, start_new_session=True)


async def up(http: httpx.AsyncClient, url: str, p: subprocess.Popen) -> None:
    for _ in range(360):
        if p.poll() is not None:
            raise SystemExit(f"the process for {url} ended: run again with VERBOSE=1")
        try:
            await http.get(url)
            return
        except httpx.TransportError:
            await asyncio.sleep(0.5)
    raise SystemExit(f"{url} did not start")


async def scenarios(http: httpx.AsyncClient) -> None:
    async def allowance(path: str, body: dict) -> dict:
        r = await http.post(ALLOWANCE + path, json=body, headers={"authorization": f"Bearer {TOKEN}"})
        assert r.status_code == 200, r.text
        return r.json()

    async def chat(key: str, text: str, stream: bool = False) -> int:
        body = {"model": "fake-model", "max_tokens": MAX_TOKENS, "stream": stream, "messages": [{"role": "user", "content": text}]}
        r = await http.post(PROXY + "/v1/chat/completions", json=body, headers={"authorization": f"Bearer {key}"})
        if stream and r.status_code == 200:
            assert "[DONE]" in r.text
        return r.status_code

    async def settled(name: str) -> dict:
        for _ in range(100):
            b = await allowance("/v1/balance", {"allowance": name})
            if b["held"] == 0:
                return b
            await asyncio.sleep(0.2)
        raise AssertionError(f"still held: {b}")

    async def bill() -> dict:
        return (await http.get(UPSTREAM + "/bill")).json()

    async def reset() -> None:
        await http.post(UPSTREAM + "/reset")

    print("1. 60 calls at once, money for about 10 of them")
    await allowance("/v1/create", {"allowance": "org:e2e", "amount": 10_500})
    await allowance("/v1/create", {"allowance": "key:1", "amount": 1_000_000})
    await reset()
    codes = await asyncio.gather(*(chat("sk-org:e2e,key:1", f"[n=100] [ms=1500] call {i}", stream=i % 2 == 0) for i in range(60)))
    b, true = await settled("org:e2e"), await bill()
    print(f"   {codes.count(200)} answered, {codes.count(402)} refused; provider billed {true['microDollars']}, allowance charged {b['charged']} of {b['minted']}")
    assert codes.count(200) + codes.count(402) == 60 and codes.count(200) >= 5
    assert true["microDollars"] == b["charged"] <= b["minted"]
    k = await settled("key:1")
    assert k["charged"] == b["charged"], "both allowances agree"

    print("2. A provider that refuses costs nothing")
    await allowance("/v1/create", {"allowance": "key:2", "amount": 100_000})
    await reset()
    assert await chat("sk-key:2", "[429] hello") == 429
    b = await settled("key:2")
    assert b["charged"] == 0 and b["free"] == 100_000, b

    print("3. A provider that bills and then loses the answer: LiteLLM tries again, and both attempts are covered")
    await reset()
    code = await chat("sk-key:2", "[drop] [n=80] hello")
    b, true = await settled("key:2"), await bill()
    print(f"   status {code}; {true['calls']} attempts billed {true['microDollars']}, allowance charged {b['charged']}")
    assert true["calls"] >= 2 and b["charged"] >= true["microDollars"], (b, true)

    print("4. No allowance, no call")
    await reset()
    assert await chat("sk-key:nobody", "hello") == 402
    assert (await bill())["calls"] == 0

    print("5. Time that the hook adds (this machine, no injected latency)")
    await allowance("/v1/create", {"allowance": "key:3", "amount": 100_000_000})
    for name, key in (("without", "sk-none"), ("with", "sk-key:3")):
        times = []
        for i in range(60):
            t = time.perf_counter()
            assert await chat(key, "[n=1] [ms=0] hello") == 200
            times.append(1000 * (time.perf_counter() - t))
        times.sort()
        print(f"   {name:8} p50 {times[30]:.0f} ms, p95 {times[57]:.0f} ms")
    print("all passed")


async def main() -> None:
    procs = [
        start(["npx", "wrangler", "dev", "--port", "8830", "--var", f"ALLOWANCE_TOKEN:{TOKEN}", "--var", "LATENCY_SCALE:0", "--persist-to", os.environ.get("STATE", "/tmp/allowance-e2e-" + TOKEN[:8])], ROOT, {"CI": "1"}),
        start(["npx", "tsx", "local/upstream.ts"], ROOT, {"PORT": "8831"}),
        start([str(Path(sys.executable).parent / "litellm"), "--config", "config.yaml", "--port", "8832", "--host", "127.0.0.1"], HERE, {"ALLOWANCE_URL": ALLOWANCE, "ALLOWANCE_TOKEN": TOKEN, "LITELLM_MASTER_KEY": "sk-" + secrets.token_hex(32), "LITELLM_TELEMETRY": "False", "LITELLM_LOCAL_MODEL_COST_MAP": "True"}),
    ]
    try:
        async with httpx.AsyncClient(timeout=60, limits=httpx.Limits(max_connections=100)) as http:
            for url, p in ((ALLOWANCE, procs[0]), (UPSTREAM + "/bill", procs[1]), (PROXY + "/health/liveliness", procs[2])):
                await up(http, url, p)
            await scenarios(http)
    finally:
        for p in procs:
            if p.poll() is None:
                os.killpg(p.pid, signal.SIGTERM)
        for p in procs:
            p.wait(20)


asyncio.run(main())
