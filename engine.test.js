const test = require("node:test"), assert = require("node:assert/strict");
const E = require("./engine.js");
const W = (o = {}) => ({ model: "OpenAI|3", req: 1000, inT: 1000, outT: 500, task: 0, q: "good", pre: 0, bat: 0, ...o });
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, a + " != " + b);
test("token cost: 1000 req x (1000 in @8 + 500 out @40) per 1M = $28 (gpt-6.3-astra)", () => near(E.calc(W(), .6).base, 28));
test("zero requests give zero cost and zero savings", () => { const r = E.calc(W({ req: 0 }), .6); near(r.base, 0); near(r.comb, 0); near(r.dg, 0); });
test("caching: 50% prefix saves 95% of that input cost ($3.80)", () => near(E.calc(W({ pre: 50 }), .6).ca, 3.8));
test("batch: 40% eligible gets 50% off ($5.60)", () => near(E.calc(W({ bat: 40 }), .6).ba, 5.6));
test("routing is disabled: no routing saving without benchmark evidence", () => { near(E.calc(W(), .6).ro, 0); near(E.calc(W({ q: "cheap" }), 1).ro, 0); });
test("model downgrade is disabled by default: no recommendation, model unchanged, even for 'cheapest that works'", () => {
  assert.equal(E.FEATURES.downgrade, false);
  for (const q of ["cheap", "good", "frontier"]) { const r = E.calc(W({ q, task: 1 }), .6); assert.equal(r.best, null); near(r.dg, 0); assert.equal(r.t.id, "OpenAI|3"); } });
test("committed capacity is hypothetical: reported as a flat 20% but never in the combined figure", () => {
  const r = E.calc(W(), .6); near(r.co, 5.6); near(r.comb, r.base);
  const s = E.summarize([W()], .6); near(s.hypothetical.committed, 5.6); near(s.sv, 0); assert.ok(!("co" in s.levers)); });
test("combined scenario: cache + batch on the current model's verified rates, nothing else", () => {
  const r = E.calc(W({ pre: 50, bat: 40 }), .6), t = r.m;
  const exp = (1000 * 1000 * t.in / 1e6 * (1 - .5 * (1 - t.cacheR)) + 1000 * 500 * t.out / 1e6) * (1 - .4 * .5); near(r.comb, exp); near(r.comb, 19.36);
  assert.equal(r.t.id, r.m.id); });
test("verified rates match OpenAI's official page: cached input and batch ratios", () => {
  const rate = id => E.byId(id); near(rate("OpenAI|3").in * rate("OpenAI|3").cacheR, .4); near(rate("OpenAI|2").in * rate("OpenAI|2").cacheR, .1); near(rate("OpenAI|1").in * rate("OpenAI|1").cacheR, .01);
  assert.ok(E.M.filter(m => m.verified).every(m => m.batchD === .5)); });
test("luna cache uses its own 10% read rate (not 5%)", () => near(E.calc(W({ model: "OpenAI|1", pre: 100, inT: 1000, outT: 0 }), 0).ca, 1000 * 1000 * .1 / 1e6 * .9));
test("long-context requests (> 272K input tokens) get no savings claim", () => {
  const r = E.calc(W({ inT: 300000, pre: 80, bat: 80 }), 0); assert.equal(r.longCtx, true); near(r.comb, r.base); near(r.ca + r.ba + r.co, 0);
  assert.equal(E.summarize([W({ inT: 300000, pre: 80 })], 0).longCtxRows, 1); });
test("calc tolerates unknown/stale model ids instead of crashing; summarize skips them", () => {
  assert.equal(E.calc({ model: "Gone|7", req: 5 }, .6), null); assert.equal(E.calc(null, .6), null);
  const s = E.summarize([{ model: "Gone|7", req: 5 }, W()], .6); assert.equal(s.per.length, 1); assert.equal(s.rows.length, 1); });
test("restoreRows: drops stale model ids, survives corrupt/non-array JSON, never throws", () => {
  const ok = JSON.stringify([W(), { model: "Old|9", req: 5 }, { model: "OpenAI|2", req: "12", inT: "x", pre: 500, task: "1" }]);
  const r = E.restoreRows(ok); assert.equal(r.rows.length, 2); assert.equal(r.dropped, 1); assert.equal(r.rows[1].req, 12); assert.equal(r.rows[1].inT, 0); assert.equal(r.rows[1].pre, 100); assert.equal(r.rows[1].task, 1);
  assert.deepEqual(E.restoreRows("{not json"), { rows: [], dropped: 0, corrupt: true }); assert.equal(E.restoreRows('{"a":1}').corrupt, true);
  assert.deepEqual(E.restoreRows(null), { rows: [], dropped: 0, corrupt: false }); assert.equal(E.restoreRows(JSON.stringify(Array(30).fill(W()))).rows.length, 20); });
test("combined savings never exceed current spend", () => { const s = E.summarize([W({ pre: 100, bat: 100, q: "cheap" })], 1); assert.ok(s.comb >= 0 && s.comb <= s.tot); });
test("summarize is reproducible", () => assert.deepEqual(E.summarize([W()], .6), E.summarize([W()], .6)));
test("validateRows rejects unknown models and clamps bad numbers", () => {
  const v = E.validateRows([{ model: "Nope|1" }, W({ req: -5, inT: "abc", pre: 900, q: "weird", task: 99 })]);
  assert.equal(v.rows.length, 1); assert.equal(v.errors.length, 1);
  const r = v.rows[0]; assert.equal(r.req, 0); assert.equal(r.inT, 0); assert.equal(r.pre, 100); assert.equal(r.q, "good"); assert.equal(r.task, 0); });
test("validateRows rejects non-arrays (schema-invalid AI output)", () => assert.equal(E.validateRows({ rows: 1 }).rows.length, 0));
test("unverified (sample) models get no savings claims at all, including no committed discount", () => {
  const r = E.calc(W({ model: "Anthropic|3", pre: 50, bat: 50 }), .6); assert.equal(r.unverified, true);
  assert.equal(r.dg + r.ca + r.ba + r.ro + r.co, 0); near(r.comb, r.base);
  const s = E.summarize([W({ model: "Anthropic|3", pre: 50, bat: 50 })], .6); near(s.sv, 0); assert.equal(s.unverifiedRows, 1); near(s.unverifiedSpend, s.tot); });
test("unverified models carry no cache/batch assumptions that could leak into a calculation", () => assert.ok(E.M.filter(m => !m.verified).every(m => m.cacheR === null && m.batchD === null)));
test("only verified models are ever recommended", () => assert.ok(E.M.filter(m => m.verified).every(m => m.prov === "OpenAI" && m.checked)));
