// Tests server.js against LOCAL MOCKS of OpenAI, Supabase and Resend. Verifies our request/response handling, not the real services.
const test = require("node:test"), assert = require("node:assert/strict"), http = require("http"), { spawn } = require("child_process");
const db = { reports: [], leads: [] }, mail = [], seen = {};
const mock = http.createServer((q, r) => { let d = ""; q.on("data", c => d += c); q.on("end", () => {
  const j = (c, o) => { r.writeHead(c, { "Content-Type": "application/json" }); r.end(JSON.stringify(o)); };
  if (q.url === "/v1/chat/completions") { seen.openai = q.headers.authorization; const u = JSON.parse(d).messages[1].content;
    if (u.includes("RATE")) return j(429, {}); if (u.includes("BADJSON")) return j(200, { choices: [{ message: { content: "not json" } }] });
    return j(200, { choices: [{ message: { content: JSON.stringify({ rows: [{ model: "OpenAI|3", req: 50000, inT: 1000, outT: 200, task: 0, q: "good", pre: 30, bat: 0, inferred: ["pre", "bogus"] }, { model: "Fake|9" }] }) } }] }); }
  if (q.url === "/emails") { seen.resend = q.headers.authorization; mail.push(JSON.parse(d)); return j(200, { id: "x" }); }
  if (q.headers.apikey !== "svc-key" || q.headers.authorization !== "Bearer svc-key") return j(401, {});
  if (q.method === "POST" && q.url === "/rest/v1/reports") { db.reports.push(JSON.parse(d)); return j(201, {}); }
  if (q.method === "POST" && q.url === "/rest/v1/leads") { db.leads.push(JSON.parse(d)); return j(201, {}); }
  const m = q.url.match(/^\/rest\/v1\/reports\?id=eq\.([a-f0-9]+)/); if (m) return j(200, db.reports.filter(x => x.id === m[1]).map(x => ({ payload: x.payload })));
  j(404, {}); }); });
let app; const post = (p, b) => fetch("http://127.0.0.1:4011" + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });
test.before(async () => { await new Promise(r => mock.listen(4010, r));
  app = spawn("node", ["server.js"], { env: { ...process.env, PORT: "4011", OPENAI_API_KEY: "test-key", OPENAI_BASE_URL: "http://127.0.0.1:4010", SUPABASE_URL: "http://127.0.0.1:4010", SUPABASE_SERVICE_ROLE_KEY: "svc-key", RESEND_API_KEY: "rs-key", RESEND_BASE_URL: "http://127.0.0.1:4010" } });
  await new Promise(r => setTimeout(r, 800)); });
test.after(() => { app.kill(); mock.close(); });
test("intake: valid reply is validated, bad rows dropped, inferred filtered, key sent server-side", async () => {
  const r = await post("/api/intake", { text: "a chatbot with fifty thousand chats a month" }), j = await r.json();
  assert.equal(r.status, 200); assert.equal(j.rows.length, 1); assert.equal(j.errors.length, 1); assert.deepEqual(j.rows[0].inferred, ["pre"]); assert.equal(seen.openai, "Bearer test-key"); });
test("intake: provider 429 and non-JSON reply return clear errors", async () => {
  assert.equal((await post("/api/intake", { text: "RATE limited request here" })).status, 429);
  assert.equal((await post("/api/intake", { text: "BADJSON request here ok" })).status, 422); });
test("intake: too-short input rejected", async () => assert.equal((await post("/api/intake", { text: "hi" })).status, 400));
test("report + email: stored in (mock) Supabase, lead saved with consent, email sent, public page hides email", async () => {
  const r = await post("/api/report", { rows: [{ model: "OpenAI|3", req: 1000, inT: 500, outT: 100 }], rt: .6, email: "me@example.com", consent: true }), j = await r.json();
  assert.equal(r.status, 200); assert.equal(j.storage, "supabase"); assert.equal(j.email, "sent");
  assert.equal(db.leads[0].email, "me@example.com"); assert.equal(db.leads[0].consent, true); assert.equal(seen.resend, "Bearer rs-key"); assert.deepEqual(mail[0].to, ["me@example.com"]);
  assert.ok(!JSON.stringify(db.reports).includes("me@example.com"), "email must not be in report payload");
  const page = await fetch(j.url.replace(/^http:\/\/[^/]+/, "http://127.0.0.1:4011")); assert.equal(page.status, 200); const t = await page.text();
  assert.ok(!t.includes("me@example.com") && t.includes("og:title")); });
test("unknown report id returns 404", async () => assert.equal((await fetch("http://127.0.0.1:4011/r/aaaaaaaaaaaa")).status, 404));
