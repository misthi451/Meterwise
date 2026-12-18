// Server hardening tests against LOCAL MOCKS only (share links, rate limiting, error handling, OpenAI request shape). Not the real services.
const test = require("node:test"), assert = require("node:assert/strict"), http = require("http"), { spawn } = require("child_process");
const ai = { last: null, mode: "ok" };
const mock = http.createServer((q, r) => { let d = ""; q.on("data", c => d += c); q.on("end", () => {
  const j = (c, o) => { r.writeHead(c, { "Content-Type": "application/json" }); r.end(JSON.stringify(o)); };
  ai.last = { url: q.url, body: d ? JSON.parse(d) : null };
  const rows = [{ model: "OpenAI|2", req: 1000, inT: 500, outT: 100, task: 0, q: "good", pre: 0, bat: 0 }];
  if (ai.mode === "401") return j(401, {}); if (ai.mode === "500") return j(500, {});
  if (ai.mode === "nullcontent") return j(200, { choices: [{ message: { content: null, refusal: "no" }, finish_reason: "stop" }] });
  if (ai.mode === "length") return j(200, { choices: [{ message: { content: "" }, finish_reason: "length" }] });
  if (ai.mode === "json-null") return j(200, { choices: [{ message: { content: "null" } }] });
  if (ai.mode === "fenced") return j(200, { choices: [{ message: { content: "```json\n" + JSON.stringify({ rows }) + "\n```" } }] });
  if (ai.mode === "array") return j(200, { choices: [{ message: { content: JSON.stringify(rows) } }] });
  return j(200, { choices: [{ message: { content: JSON.stringify({ rows }) } }] }); }); });
const procs = [];
const start = (port, extra) => { const p = spawn("node", ["server.js"], { env: { ...process.env, PORT: String(port), PUBLIC_BASE_URL: "", TRUST_PROXY: "", RATE_LIMIT_PER_MIN: "", SUPABASE_URL: "", SUPABASE_SERVICE_ROLE_KEY: "", RESEND_API_KEY: "", OPENAI_API_KEY: "", OPENAI_BASE_URL: "", ...extra } }); procs.push(p); return p; };
const post = (port, p, b, headers = {}) => fetch("http://127.0.0.1:" + port + p, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: typeof b === "string" ? b : JSON.stringify(b) });
const ROW = { model: "OpenAI|3", req: 1000, inT: 500, outT: 100, pre: 50, bat: 40 };
test.before(async () => { await new Promise(r => mock.listen(4020, r));
  start(4021, {}); // plain: no proxy trust, default rate limit
  start(4022, { RATE_LIMIT_PER_MIN: "3", TRUST_PROXY: "1" });
  start(4023, { PUBLIC_BASE_URL: "meterwise.example.com/" });
  start(4024, { OPENAI_API_KEY: "k", OPENAI_BASE_URL: "http://127.0.0.1:4020/v1/" });
  start(4025, { RATE_LIMIT_PER_MIN: "abc" });
  start(4026, {}); // dedicated: used to prove spoofed X-Forwarded-For cannot dodge the limit
  await new Promise(r => setTimeout(r, 900)); });
test.after(() => { procs.forEach(p => p.kill()); mock.close(); });

test("share link follows X-Forwarded-Proto (https behind a TLS-terminating proxy)", async () => {
  const j = await (await post(4021, "/api/report", { rows: [ROW] }, { "X-Forwarded-Proto": "https", "X-Forwarded-Host": "app.example.com" })).json();
  assert.ok(j.url.startsWith("https://app.example.com/r/"), j.url);
  const k = await (await post(4021, "/api/report", { rows: [ROW] })).json(); assert.ok(k.url.startsWith("http://127.0.0.1:4021/r/"), k.url);
  const bad = await (await post(4021, "/api/report", { rows: [ROW] }, { "X-Forwarded-Proto": "javascript", Host: "127.0.0.1:4021" })).json(); assert.ok(bad.url.startsWith("http://"), bad.url);
});
test("PUBLIC_BASE_URL without a scheme becomes https and wins over headers; og tags use it", async () => {
  const j = await (await post(4023, "/api/report", { rows: [ROW] }, { "X-Forwarded-Proto": "http" })).json();
  assert.ok(j.url.startsWith("https://meterwise.example.com/r/") && !j.url.includes("//r/"), j.url);
  const t = await (await fetch("http://127.0.0.1:4023/r/" + j.id)).text(); assert.ok(t.includes('og:url" content="https://meterwise.example.com/r/' + j.id));
});
test("rate limit: over-limit gets 429 + Retry-After; X-Forwarded-For gives separate buckets only when TRUST_PROXY is set", async () => {
  for (let i = 0; i < 3; i++) assert.equal((await post(4022, "/api/report", { rows: [ROW] }, { "X-Forwarded-For": "9.9.9.9" })).status, 200);
  const r = await post(4022, "/api/report", { rows: [ROW] }, { "X-Forwarded-For": "9.9.9.9" }); assert.equal(r.status, 429); assert.ok(+r.headers.get("retry-after") >= 1);
  assert.equal((await post(4022, "/api/report", { rows: [ROW] }, { "X-Forwarded-For": "8.8.8.8" })).status, 200, "other client must not be limited");
  // untrusted proxy header must not let a client dodge the limit on the plain server (limit 20): 25 calls with rotating XFF
  let limited = 0; for (let i = 0; i < 25; i++) if ((await post(4026, "/api/report", { rows: [ROW] }, { "X-Forwarded-For": "1.1.1." + i })).status === 429) limited++; assert.equal(limited, 5);
});
test("invalid RATE_LIMIT_PER_MIN falls back to 20 instead of disabling or breaking limiting", async () => {
  let ok = 0; for (let i = 0; i < 22; i++) if ((await post(4025, "/api/report", { rows: [ROW] })).status === 200) ok++; assert.equal(ok, 20);
});
test("error handling: bad JSON 400, non-object 400, oversized 413, unknown route 404", async () => {
  assert.equal((await post(4021, "/api/report", "{nope")).status, 400);
  assert.equal((await post(4021, "/api/report", "null")).status, 400);
  assert.equal((await post(4021, "/api/report", "[1]")).status, 400);
  const big = await post(4021, "/api/report", JSON.stringify({ rows: [], pad: "x".repeat(30000) })); assert.equal(big.status, 413);
  assert.equal((await post(4021, "/api/nothing", {})).status, 404);
});
test("report validation: empty/invalid workloads rejected, unknown model ids ignored", async () => {
  assert.equal((await post(4021, "/api/report", { rows: [] })).status, 400);
  assert.equal((await post(4021, "/api/report", { rows: [{ model: "Gone|1", req: 5 }] })).status, 400);
  assert.equal((await post(4021, "/api/report", { rows: [{ model: "Gone|1", req: 5 }, ROW] })).status, 200);
});
test("share page + OG image: accurate numbers, no committed discount, sample-price warning, 404 for bad ids", async () => {
  const j = await (await post(4021, "/api/report", { rows: [{ model: "OpenAI|3", req: 1000, inT: 1000, outT: 500, pre: 50, bat: 40 }, { model: "Anthropic|3", req: 1000, inT: 1000, outT: 500 }] })).json();
  const t = await (await fetch("http://127.0.0.1:4021/r/" + j.id)).text();
  assert.ok(t.includes("<b>$58</b>") && t.includes("<b>$49</b>"), "now=28+30(sample)=58, optimized=19.36+30=49.36"); assert.ok(t.includes("$9/mo")); assert.ok(t.includes("sample price") && t.includes("unverified"));
  assert.ok(t.includes("Caching + Batch") && !t.includes("committed 20% off"));
  const svg = await fetch("http://127.0.0.1:4021/og/" + j.id + ".svg"); assert.equal(svg.status, 200); assert.ok((await svg.text()).includes("$104/yr"));
  assert.equal((await fetch("http://127.0.0.1:4021/r/ZZZZ")).status, 404); assert.equal((await fetch("http://127.0.0.1:4021/r/" + j.id + ".svg")).status, 404);
});
test("OpenAI compat: custom base URL with trailing /v1/ works; request shape uses max_tokens for non-OpenAI hosts", async () => {
  ai.mode = "ok"; const r = await post(4024, "/api/intake", { text: "a chatbot with fifty thousand chats a month" }); assert.equal(r.status, 200);
  assert.equal(ai.last.url, "/v1/chat/completions"); assert.equal(ai.last.body.max_tokens, 1500); assert.ok(!("max_completion_tokens" in ai.last.body));
});
test("OpenAI compat: fenced JSON and bare array replies are accepted", async () => {
  for (const m of ["fenced", "array"]) { ai.mode = m; const r = await post(4024, "/api/intake", { text: "a chatbot with fifty thousand chats a month" }); assert.equal(r.status, 200, m); assert.equal((await r.json()).rows.length, 1); }
});
test("OpenAI error handling: 401, 500, null/empty content, 'null' JSON all give clear JSON errors, never a crash", async () => {
  const exp = { 401: 502, 500: 502, nullcontent: 422, length: 422, "json-null": 422 };
  for (const [m, code] of Object.entries(exp)) { ai.mode = m; const r = await post(4024, "/api/intake", { text: "a chatbot with fifty thousand chats a month" }); assert.equal(r.status, code, m); assert.equal(typeof (await r.json()).error, "string"); }
  ai.mode = "ok"; assert.equal((await post(4024, "/api/intake", { text: "a chatbot with fifty thousand chats a month" })).status, 200, "server still alive");
});
