// Pure, deterministic cost engine. Runs in browser and Node. No AI, no I/O.
(function (root) {
  // SAMPLE catalog (USD per 1M tokens). NOT verified provider prices. tier: 3 flagship, 2 mid, 1 small.
  const PRICING = { status: "partial", checkedAt: "2026-12-18", note: "OpenAI Standard short-context rates re-checked 2026-12-18 against OpenAI's official pricing page. All other providers are unverified sample data: they get no savings claims at all." };
  // Verified models: per-1M-token Standard short-context rates (<= LONG_CTX input tokens per request).
  // cacheR = cached-input rate / input rate (8 -> 0.40, 2 -> 0.10, 0.10 -> 0.01). batchD = Batch discount (Batch rates are exactly half, and Batch cached input is half of Standard cached input, so cache and batch stack).
  const V = { "OpenAI|3": { name: "gpt-6.3-astra", in: 8, out: 40, cacheR: .05, batchD: .5 }, "OpenAI|2": { name: "gpt-6.2-sol", in: 2, out: 10, cacheR: .05, batchD: .5 }, "OpenAI|1": { name: "gpt-6-luna", in: .1, out: .5, cacheR: .1, batchD: .5 } };
  const P = [["OpenAI",[10,30],[2,8],[.3,1.2]],["Anthropic",[12,36],[3,12],[.5,2]],["Google Gemini",[6,20],[1.5,6],[.2,.8]],["Mistral",[8,24],[2,6],[.25,.75]],["DeepSeek",[1.5,5],[.6,2],[.15,.5]],["Open-weight host",[.9,.9],[.3,.3],[.1,.1]]];
  // Where to verify each provider's real prices (links not checked from the build sandbox).
  const SOURCES = { "OpenAI":"https://developers.openai.com/api/docs/pricing","Anthropic":"https://www.anthropic.com/pricing","Google Gemini":"https://ai.google.dev/gemini-api/docs/pricing","Mistral":"https://mistral.ai/pricing","DeepSeek":"https://api-docs.deepseek.com/quick_start/pricing","Open-weight host":"https://groq.com/pricing" };
  const TN = { 3: "Flagship", 2: "Mid", 1: "Small" };
  // CACHE/BATCH are ASSUMPTIONS kept only for display of sample rows; they are never used in a calculation. COMMIT is a hypothetical negotiation target, never a saving.
  const CACHE = .1, BATCH = .5, COMMIT = .2;
  // Above this many input tokens per request OpenAI bills the whole request at a higher long-context rate that is not modelled here.
  const LONG_CTX = 272000;
  // Downgrade and routing recommendations need benchmark evidence that the cheaper model is good enough. None exists yet, so they are OFF.
  const FEATURES = Object.freeze({ downgrade: false, routing: false });
  const M = [];
  P.forEach(p => [3,2,1].forEach((t,i) => { const id = p[0]+"|"+t, v = V[id]; M.push(v ? { id, prov: p[0], tier: t, ...v, verified: true, checked: PRICING.checkedAt } : { id, prov: p[0], tier: t, in: p[i+1][0], out: p[i+1][1], name: null, verified: false, cacheR: null, batchD: null, checked: null }); }));
  const TASKS = ["Chat","Classification / extraction","Summarization","Code generation","RAG / Q&A","Agentic / multi-step"];
  const QS = [["frontier","Must stay frontier"],["good","Good enough is fine"],["cheap","Cheapest that works"]];
  const byId = id => M.find(m => m.id === id);
  const cost = (m, r, i, o) => r * (i * m.in + o * m.out) / 1e6;
  function need(w) { const easy = w.task === 1 || w.task === 2; const b = { frontier: 3, good: 2, cheap: 1 }[w.q]; return w.q === "frontier" ? 3 : Math.max(1, b - (easy ? 1 : 0)); }
  const unit = v => Math.min(1, Math.max(0, +v || 0));
  function calc(w, rt, features = FEATURES) {
    const m = w && byId(w.model); if (!m) return null; // unknown/stale model id: caller must skip the row, never crash
    const r = +w.req || 0, i = +w.inT || 0, o = +w.outT || 0, p = unit((+w.pre || 0) / 100), b = unit((+w.bat || 0) / 100);
    const base = cost(m, r, i, o), longCtx = m.verified && i > LONG_CTX;
    // co = hypothetical committed-capacity value. It is reported separately and is NEVER part of comb (the savings headline).
    const res = { m, t: m, base, best: null, dg: 0, ca: 0, ba: 0, ro: 0, co: 0, comb: base, unverified: !m.verified, longCtx };
    // Unverified sample prices or unmodelled long-context pricing: show the spend, claim no savings.
    if (!m.verified || longCtx) return res;
    res.co = base * COMMIT;
    const inC = r * i * m.in / 1e6;
    if (features.downgrade) {
      const cands = M.filter(x => x.verified && x.tier >= need(w)).map(x => ({ m: x, c: cost(x, r, i, o) })).sort((a, c) => a.c - c.c);
      res.best = cands[0] && cands[0].c < base ? cands[0] : null;
      res.dg = res.best ? base - res.best.c : 0; res.t = res.best ? res.best.m : m;
    }
    if (features.routing && w.q !== "frontier") { const sm = M.find(x => x.verified && x.prov === m.prov && x.tier === 1); if (sm) res.ro = Math.max(0, base - ((1 - unit(rt)) * base + unit(rt) * cost(sm, r, i, o))); }
    res.ca = inC * p * (1 - m.cacheR); res.ba = base * b * m.batchD;
    const t = res.t;
    // Verified levers only: (model) -> cache + batch on that model's verified rates. Cache and batch stack on OpenAI (Batch cached-input is half the Standard cached rate).
    res.comb = (r * i * t.in / 1e6 * (1 - p * (1 - t.cacheR)) + r * o * t.out / 1e6) * (1 - b * t.batchD);
    return res;
  }
  function summarize(rows, rt) {
    const v = validateRows(rows).rows, R = v.map(w => calc(w, rt)), s = k => R.reduce((a, x) => a + x[k], 0), tot = s("base"), comb = s("comb"), sv = Math.max(0, tot - comb);
    return { rows: v, tot, comb, sv, pct: tot > 0 ? 100 * sv / tot : 0,
      levers: { dg: s("dg"), ca: s("ca"), ba: s("ba"), ro: s("ro") }, hypothetical: { committed: s("co") },
      disabled: Object.keys(FEATURES).filter(k => !FEATURES[k]),
      unverifiedRows: R.filter(x => x.unverified).length, unverifiedSpend: R.filter(x => x.unverified).reduce((a, x) => a + x.base, 0), longCtxRows: R.filter(x => x.longCtx).length,
      per: R.map(x => ({ model: x.m.id, target: x.t.id, base: x.base, comb: x.comb, saved: x.base - x.comb, unverified: x.unverified, longCtx: x.longCtx,
        levers: x.unverified ? "None: unverified price" : x.longCtx ? "None: long-context price not modelled" : [x.ca > 0 && "Caching", x.ba > 0 && "Batch", x.dg > 0 && "Downgrade", x.ro > 0 && "Routing"].filter(Boolean).join(" + ") || "None" })) };
  }
  const num = (v, max) => { v = parseFloat(v); return !isFinite(v) || v < 0 ? 0 : Math.min(v, max); };
  function validateRows(a) {
    if (!Array.isArray(a)) return { rows: [], errors: ["Expected a list of workloads."] };
    const rows = [], errors = [];
    a.slice(0, 20).forEach((x, k) => {
      if (!x || typeof x !== "object" || !byId(x.model)) { errors.push("Workload " + (k + 1) + ": unknown model."); return; }
      const task = Math.trunc(+x.task);
      rows.push({ model: x.model, req: num(x.req, 1e10), inT: num(x.inT, 1e7), outT: num(x.outT, 1e7), task: task >= 0 && task < 6 ? task : 0,
        q: ["frontier","good","cheap"].includes(x.q) ? x.q : "good", pre: num(x.pre, 100), bat: num(x.bat, 100),
        inferred: Array.isArray(x.inferred) ? x.inferred.filter(f => ["model","req","inT","outT","task","q","pre","bat"].includes(f)) : [] });
    });
    return { rows, errors };
  }
  // Safely read workloads saved by an older/newer version of the app (localStorage). Never throws; drops rows whose model id no longer exists.
  function restoreRows(raw) {
    if (raw == null) return { rows: [], dropped: 0, corrupt: false };
    let a; try { a = JSON.parse(raw); } catch { return { rows: [], dropped: 0, corrupt: true }; }
    if (!Array.isArray(a)) return { rows: [], dropped: 0, corrupt: true };
    const v = validateRows(a); return { rows: v.rows, dropped: a.length - v.rows.length, corrupt: false };
  }
  const api = { PRICING, SOURCES, P, TN, M, TASKS, QS, CACHE, BATCH, COMMIT, LONG_CTX, FEATURES, byId, cost, need, calc, summarize, validateRows, restoreRows };
  if (typeof module !== "undefined") module.exports = api; else Object.assign(root, api);
})(typeof window !== "undefined" ? window : globalThis);
