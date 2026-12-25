/**
 * A fake model server, OpenAI style. It calls no model. It keeps a bill, in
 * micro-dollars, which is the truth that an allowance is compared with.
 *
 *   npm run upstream                 port 8831
 *   POST /v1/chat/completions        "[n=50]" in the prompt: answer with 50 tokens (default: a tenth of max_tokens)
 *                                    "[drop]": bill it, then cut the connection   "[429]": refuse, bill nothing
 *                                    "[ms=800]": take that long (default 50)
 *   GET  /bill    POST /reset
 */
import { createServer } from "node:http";

/** Micro-dollars per token. */
export const PRICE = { input: 1, output: 10 };
const bill = { calls: 0, microDollars: 0, dropped: 0, refused: 0 };

const server = createServer(async (req, res) => {
  const json = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  if (req.url === "/bill") return void json(200, bill);
  if (req.url === "/reset") return void json(200, Object.assign(bill, { calls: 0, microDollars: 0, dropped: 0, refused: 0 }));
  let text = "";
  for await (const chunk of req) text += chunk;
  if (!req.url?.endsWith("/chat/completions")) return void json(404, { error: { message: "no such path" } });
  const body = JSON.parse(text);
  const prompt = JSON.stringify(body.messages);
  const number = (name: string, otherwise: number) => Number(new RegExp(`\\[${name}=(\\d+)\\]`).exec(prompt)?.[1] ?? otherwise);
  if (prompt.includes("[429]")) {
    bill.refused++;
    return void json(429, { error: { message: "slow down", type: "rate_limit_error" } });
  }
  const max = body.max_tokens ?? body.max_completion_tokens ?? 1000;
  const usage = { prompt_tokens: 5, completion_tokens: Math.min(max, number("n", Math.ceil(max / 10))), total_tokens: 0 };
  usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
  await new Promise((r) => setTimeout(r, number("ms", 50)));
  bill.calls++;
  bill.microDollars += usage.prompt_tokens * PRICE.input + usage.completion_tokens * PRICE.output;
  if (prompt.includes("[drop]")) {
    bill.dropped++;
    return void req.socket.destroy();
  }
  const head = { id: `fake-${bill.calls}`, created: 0, model: body.model };
  if (!body.stream) return void json(200, { ...head, object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage });
  res.writeHead(200, { "content-type": "text/event-stream" });
  const send = (x: unknown) => res.write(`data: ${typeof x === "string" ? x : JSON.stringify(x)}\n\n`);
  const part = { ...head, object: "chat.completion.chunk" };
  send({ ...part, choices: [{ index: 0, delta: { role: "assistant", content: "o" }, finish_reason: null }] });
  await new Promise((r) => setTimeout(r, 50));
  send({ ...part, choices: [{ index: 0, delta: { content: "k" }, finish_reason: "stop" }] });
  send({ ...part, choices: [], usage });
  send("[DONE]");
  res.end();
});
const port = Number(process.env.PORT ?? 8831);
server.listen(port, "127.0.0.1", () => console.log(`fake model server on ${port}`));
