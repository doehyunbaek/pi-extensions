import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import register from "./index.ts";

test("registered provider discovers Qwen and dispatches through Chat Completions, retaining Codex Responses", async () => {
  const requests: { url: string; body: any; authorization?: string }[] = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    requests.push({ url: req.url!, body, authorization: req.headers.authorization });
    if (req.url === "/api/fleet/summary") {
      res.end(JSON.stringify({ accounts: [{ accountId: "acct3", displayName: "Plus", status: "active", primary: {remainingPercent: 34} }] }));
    } else if (req.url === "/v1/pinned/responses") {
      assert.equal(req.headers["x-codex-lb-account"], "acct3");
      res.writeHead(409, { "Content-Type": "application/json" });
      res.end(JSON.stringify({error: { message: "Owner unavailable" }}));
    } else if (req.url === "/v1/models") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ data: [
        { id: "codex-test", api_types: ["chat_completions"] },
        { id: "qwen-test", preferred_api: "chat_completions" },
      ] }));
    } else if (req.url === "/v1/chat/completions") {
      res.setHeader("Content-Type", "text/event-stream");
      const base = { id: "chat-test", object: "chat.completion.chunk", created: 0, model: "qwen-test" };
      res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "Hello Qwen" }, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 } })}\n\n`);
      res.end("data: [DONE]\n\n");
    } else {
      // Dispatch is the assertion; the standard Responses implementation handles the error.
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "mock Responses endpoint" } }));
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const dir = await mkdtemp(join(tmpdir(), "codex-qwen-test-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  try {
    const address = server.address() as { port: number };
    await writeFile(join(dir, "models.json"), JSON.stringify({ providers: { "doehyunbaek-llm": {
      baseUrl: `http://127.0.0.1:${address.port}/v1`, apiKey: "gateway-test-key",
    } } }));
    let provider: any;
    const commands: Record<string, any> = {}, events: Record<string, any> = {};
    await register({ on(name: string, handler: any) { events[name] = handler; }, registerProvider(value: any) { provider = value; },
      registerCommand(name: string, command: any) { commands[name] = command; } } as any);
    const [codex, qwen] = provider.getModels();
    assert.equal(codex.api, "openai-responses");
    assert.equal(qwen.api, "openai-completions");
    const context = { messages: [{ role: "user", content: "Hello", timestamp: Date.now() }] };
    const result = await provider.streamSimple(qwen, context, { apiKey: "gateway-test-key" }).result();
    assert.equal(result.stopReason, "stop");
    assert.equal(result.content[0].text, "Hello Qwen");
    assert.equal(result.usage.input, 12);
    assert.equal(result.usage.output, 3);
    await provider.streamSimple(codex, context, { apiKey: "gateway-test-key" }).result();
    assert.deepEqual(requests.map(req => req.url), ["/v1/models", "/v1/chat/completions", "/v1/responses"]);
    assert.ok(requests.every(req => req.authorization === "Bearer gateway-test-key"));
    assert.equal(requests[1].body.model, "qwen-test");
    assert.equal(requests[1].body.stream, true);
    const message = { role: "assistant", provider: codex.provider, stopReason: "error",
      errorMessage: 'doehyunbaek-llm API error (502): 502 {"cloudflare_error":true,"status":502,"ray_id":"a6d6c9c2493edb9d","retry_after":60,"error_name":"origin_bad_gateway"}' };
    const summary = events.message_end({ message }).message.errorMessage;
    assert.match(summary, /60.*a6d6c9c2493edb9d/);
    assert.doesNotMatch(summary, /[{}]|quota exhausted/i);
    assert.equal(events.message_end({message: {...message, provider: "other"}}), undefined);
    assert.equal(events.message_end({message: {...message, errorMessage: "502 unknown"}}), undefined);
    let notice = "";
    const ctx = { ui: { notify(value: string) { notice = value; } } };
    await commands["codex-lb-usage"].handler("", ctx);
    assert.match(notice, /34%/);
    await commands["codex-lb-account"].handler("1", ctx);
    await provider.streamSimple(codex, context, { apiKey: "gateway-test-key" }).result();
    assert.equal(requests.at(-1)?.url, "/v1/pinned/responses");
    await commands["codex-lb-account"].handler("auto", ctx);
    await provider.streamSimple(codex, context, { apiKey: "gateway-test-key" }).result();
    assert.equal(requests.at(-1)?.url, "/v1/responses");
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});
