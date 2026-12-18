// Zero-dependency Node server: static files, AI intake, reports (Supabase or demo memory), email, share pages.
const http = require("http"), fs = require("fs"), path = require("path"), crypto = require("crypto");
const E = require("./engine.js"), { loadEnvFile, intEnv, boolEnv, baseUrlEnv } = require("./env.js");
loadEnvFile(path.join(__dirname, ".env"));
const env = process.env, PORT = intEnv(env, "PORT", 3000, 1, 65535);
const RATE = intEnv(env, "RATE_LIMIT_PER_MIN", 20, 1, 10000), TRUST_PROXY = boolEnv(env, "TRUST_PROXY");
const PUBLIC_BASE = baseUrlEnv(env.PUBLIC_BASE_URL); if (String(env.PUBLIC_BASE_URL || "").trim() && !PUBLIC_BASE) console.warn("PUBLIC_BASE_URL is not a valid http(s) URL and was ignored.");
const SB_URL = baseUrlEnv(env.SUPABASE_URL), SB = SB_URL && String(env.SUPABASE_SERVICE_ROLE_KEY || "").trim() ? { url: SB_URL, key: env.SUPABASE_SERVICE_ROLE_KEY.trim() } : null;
const mem = new Map(); // demo storage when Supabase is not configured (lost on restart)
const hits = new Map(); // ip -> request timestamps within the last minute
const sweep = () => { const now = Date.now(); for (const [k, a] of hits) { const f = a.filter(t => now - t < 60000); f.length ? hits.set(k, f) : hits.delete(k); } };
setInterval(sweep, 30000).unref();
const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const usd = n => "$" + Math.round(n).toLocaleString("en-US");
const send = (res, code, body, type = "application/json", extra = {}) => { if (res.headersSent) return; res.writeHead(code, { "Content-Type": type + "; charset=utf-8", "X-Content-Type-Options": "nosniff", ...extra }); res.end(type === "application/json" ? JSON.stringify(body) : body); };
const httpErr = (status, message) => Object.assign(new Error(message), { status });
// Client IP for rate limiting. X-Forwarded-For is spoofable, so it is only trusted when TRUST_PROXY is set (you run behind your own proxy/host).
const clientIp = req => { if (TRUST_PROXY) { const x = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim(); if (x) return x; } return req.socket.remoteAddress || "unknown"; };
// Returns 0 when the request is allowed, else the number of seconds to wait. Rejected requests are not counted, so the window really slides.
const limited = ip => { const now = Date.now(); if (hits.size > 10000) sweep(); const a = (hits.get(ip) || []).filter(t => now - t < 60000); if (a.length >= RATE) { hits.set(ip, a); return Math.max(1, Math.ceil((60000 - (now - a[0])) / 1000)); } a.push(now); hits.set(ip, a); return 0; };
function body(req) { return new Promise((ok, no) => { const chunks = []; let n = 0, over = false;
  req.on("data", c => { if (over) return; n += c.length; if (n > 20000) { over = true; chunks.length = 0; return; } chunks.push(c); });
  req.on("error", () => no(httpErr(400, "The request was interrupted.")));
  req.on("end", () => { if (over) return no(httpErr(413, "Request too large"));
    let j; try { j = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { return no(httpErr(400, "Invalid JSON")); }
    if (!j || typeof j !== "object" || Array.isArray(j)) return no(httpErr(400, "Expected a JSON object.")); ok(j); }); }); }
const sb = (p, opt = {}) => fetch(SB.url + "/rest/v1/" + p, { signal: AbortSignal.timeout(10000), ...opt, headers: { apikey: SB.key, Authorization: "Bearer " + SB.key, "Content-Type": "application/json", Prefer: "return=minimal", ...(opt.headers || {}) } });

async function intake(text) {
  const sys = `Extract LLM workloads from the user's description. Reply with JSON only: {"rows":[{"model":ID,"req":monthly requests,"inT":avg input tokens,"outT":avg output tokens,"task":0-5,"q":"frontier|good|cheap","pre":0-100 repeated prefix %,"bat":0-100 % that can wait 24h,"inferred":[names of fields you guessed]}]}. ` +
    `model ID must be one of: ${E.M.map(m => m.id).join(", ")}. task: ${E.TASKS.map((t, i) => i + "=" + t).join(", ")}. Never calculate costs. If unsure, guess and list the field in "inferred".`;
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), 15000);
  // Base URL may or may not already end in /v1 and may have trailing slashes. Official OpenAI takes max_completion_tokens (max_tokens is deprecated and rejected by newer models); other OpenAI-compatible servers usually still expect max_tokens.
  const baseAi = String(env.OPENAI_BASE_URL || "https://api.openai.com").trim().replace(/\/+$/, "").replace(/\/v1$/, ""), official = /^https:\/\/api\.openai\.com$/i.test(baseAi);
  try {
    const r = await fetch(baseAi + "/v1/chat/completions", { method: "POST", signal: ac.signal, headers: { Authorization: "Bearer " + env.OPENAI_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ model: env.OPENAI_MODEL || "gpt-4o-mini", [official ? "max_completion_tokens" : "max_tokens"]: 1500, response_format: { type: "json_object" }, messages: [{ role: "system", content: sys }, { role: "user", content: text }] }) });
    if (r.status === 429) throw Object.assign(new Error("The AI service is rate limited. Try again shortly or fill the form manually."), { code: 429 });
    if (r.status === 401 || r.status === 403) { console.error("AI provider rejected the API key (HTTP " + r.status + ")."); throw Object.assign(new Error("The AI service rejected this server's API key. Fill the form manually."), { code: 502 }); }
    if (!r.ok) { console.error("AI provider error: HTTP " + r.status + " (check OPENAI_MODEL and OPENAI_BASE_URL)."); throw Object.assign(new Error("The AI service returned an error. Fill the form manually."), { code: 502 }); }
    const j = await r.json(), ch = j && j.choices && j.choices[0], content = ch && ch.message && ch.message.content;
    if (typeof content !== "string" || !content.trim()) throw Object.assign(new Error(ch && ch.finish_reason === "length" ? "The AI reply was cut off. Shorten the description or fill the form manually." : "The AI gave an empty reply. Fill the form manually."), { code: 422 });
    let parsed; try { parsed = JSON.parse(content.trim().replace(/^```(?:json)?\s*|\s*```$/g, "")); } catch { throw Object.assign(new Error("The AI reply was not valid JSON. Fill the form manually."), { code: 422 }); }
    const v = E.validateRows(Array.isArray(parsed) ? parsed : parsed && parsed.rows);
    if (!v.rows.length) throw Object.assign(new Error("The AI reply had no usable workloads. Add more detail or fill the form manually."), { code: 422 });
    return v;
  } catch (e) { if (e.name === "AbortError") throw Object.assign(new Error("The AI request timed out. Fill the form manually."), { code: 504 }); throw e.code ? e : Object.assign(new Error("Could not reach the AI service. Fill the form manually."), { code: 502 }); }
  finally { clearTimeout(t); }
}
async function sendEmail(to, id, s, link) {
  if (!env.RESEND_API_KEY) return "demo-not-sent";
  const r = await fetch(String(env.RESEND_BASE_URL || "https://api.resend.com").trim().replace(/\/+$/, "") + "/emails", { method: "POST", signal: AbortSignal.timeout(10000), headers: { Authorization: "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env.EMAIL_FROM || "Meterwise <onboarding@resend.dev>", to: [to], subject: "Your Meterwise LLM cost report",
      html: `<p>Estimated current spend ${usd(s.tot)}/mo; estimated savings ${usd(s.sv)}/mo (${s.pct.toFixed(1)}%) from prompt caching and batch pricing on verified OpenAI prices.${s.unverifiedRows ? " " + s.unverifiedRows + " workload(s) use unverified sample prices and show no savings." : ""} Model downgrades and committed-capacity discounts are not included.</p><p><a href="${esc(link)}">View your report</a></p>` }) });
  if (!r.ok) console.error("Email provider returned HTTP " + r.status);
  return r.ok ? "sent" : "failed";
}
async function saveReport(id, payload, lead) {
  if (!SB) { mem.set(id, payload); if (lead) mem.set("lead:" + id, lead); return "demo-memory"; }
  let r = await sb("reports", { method: "POST", body: JSON.stringify({ id, payload }) }); if (!r.ok) throw new Error("db");
  if (lead) { r = await sb("leads", { method: "POST", body: JSON.stringify({ report_id: id, email: lead.email, consent: true }) }); if (!r.ok) throw new Error("db"); }
  return "supabase";
}
async function loadReport(id) {
  if (!/^[a-f0-9]{12}$/.test(id)) return null;
  if (!SB) return mem.get(id) || null;
  const r = await sb(`reports?id=eq.${id}&select=payload`, { headers: { Prefer: "" } }); if (!r.ok) return null;
  const a = await r.json(); return a[0] ? a[0].payload : null;
}
// Share-link origin: PUBLIC_BASE_URL wins. Otherwise follow the proxy's X-Forwarded-Proto (Render, Railway, Fly terminate TLS before Node), else the connection itself.
function base(req) {
  if (PUBLIC_BASE) return PUBLIC_BASE;
  const fp = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase(), proto = fp === "https" || fp === "http" ? fp : req.socket.encrypted ? "https" : "http";
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "localhost").split(",")[0].trim();
  return proto + "://" + (/^[a-z0-9.\-:\[\]]+$/i.test(host) ? host : "localhost");
}
function page(req, id, p) {
  const s = E.summarize(p.rows, p.rt), n = s.rows.length;
  const title = s.sv > 0 ? `Meterwise report: ${usd(s.sv * 12)}/yr estimated LLM savings` : "Meterwise LLM cost report", desc = `Current ${usd(s.tot)}/mo, ${usd(s.comb)}/mo after caching and batch pricing (${s.pct.toFixed(1)}% lower). OpenAI rates verified; other providers are unverified samples with no savings claimed.`;
  const rowsHtml = s.rows.map((w, k) => { const m = E.byId(w.model), x = s.per[k]; return `<tr><td>${k + 1}</td><td>${esc(m.prov)} ${E.TN[m.tier]}${m.verified ? "" : " (sample price)"}</td><td>${esc(w.req.toLocaleString("en-US"))}</td><td>${esc(x.levers)}</td><td>${usd(x.base)}</td><td>${usd(x.comb)}</td></tr>`; }).join("");
  const warn = (s.unverifiedRows ? `${s.unverifiedRows} of ${n} workload(s) use unverified sample prices (${usd(s.unverifiedSpend)}/mo of current spend): illustrative, no savings claimed. ` : "") + (s.longCtxRows ? `${s.longCtxRows} workload(s) exceed ${E.LONG_CTX.toLocaleString("en-US")} input tokens: long-context pricing is not modelled, so real cost is higher. ` : "");
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="description" content="${esc(desc)}"><meta property="og:type" content="website"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(base(req) + "/r/" + id)}"><meta property="og:image" content="${esc(base(req) + "/og/" + id + ".svg")}"><meta name="twitter:card" content="summary_large_image">
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:760px;margin:0 auto;padding:24px;color:#101828}.t{overflow-x:auto}table{border-collapse:collapse;width:100%}th,td{padding:8px;border-bottom:1px solid #d9dde4;text-align:left}.n{background:#fdf0d8;color:#92400e;padding:10px;border-radius:8px}</style></head><body>
<h1>${esc(title)}</h1><p><b>${usd(s.tot)}</b> per month now, <b>${usd(s.comb)}</b> after caching and batch pricing. Saves <b>${usd(s.sv)}/mo</b> (${s.pct.toFixed(1)}%).</p>
${warn ? `<p class="n">${esc(warn.trim())}</p>` : ""}
<div class="t"><table><thead><tr><th>#</th><th>Model</th><th>Requests/mo</th><th>Levers applied</th><th>Now</th><th>Optimized</th></tr></thead><tbody>${rowsHtml}</tbody></table></div>
<p class="n">This is a public, read-only report. It contains no email or personal data. Savings come only from prompt caching and batch pricing on verified OpenAI Standard prices (cache read 5-10% of input rate, Batch 50% off). Model downgrades, routing and committed-capacity discounts are not included. Estimates are not guaranteed.</p><p><a href="/">Make your own estimate</a></p></body></html>`;
}
const ogSvg = (s, id) => `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630"><rect width="1200" height="630" fill="#0f766e"/><text x="60" y="130" font-family="sans-serif" font-size="48" fill="#fff">Meterwise LLM cost report</text><text x="60" y="330" font-family="sans-serif" font-size="110" font-weight="700" fill="#fff">${usd(s.sv * 12)}/yr</text><text x="60" y="420" font-family="sans-serif" font-size="44" fill="#d8f0ec">estimated savings (${s.pct.toFixed(1)}% lower, caching + batch)</text></svg>`;

http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x"), ip = clientIp(req);
  try {
    if (req.method === "GET" && (u.pathname === "/" || u.pathname === "/index.html")) return send(res, 200, fs.readFileSync(path.join(__dirname, "index.html")), "text/html");
    if (req.method === "GET" && u.pathname === "/engine.js") return send(res, 200, fs.readFileSync(path.join(__dirname, "engine.js")), "application/javascript");
    if (req.method === "GET" && u.pathname === "/api/config") return send(res, 200, { ai: !!env.OPENAI_API_KEY, storage: SB ? "supabase" : "demo-memory", email: env.RESEND_API_KEY ? "resend" : "demo", pricing: E.PRICING });
    let m;
    if (req.method === "GET" && (m = u.pathname.match(/^\/(?:(r)\/([a-f0-9]{12})|(og)\/([a-f0-9]{12})\.svg)$/))) {
      m = m[1] ? ["", "r", m[2]] : ["", "og", m[4]];
      const p = await loadReport(m[2]);
      if (!p || !E.summarize(p.rows, p.rt).rows.length) return send(res, 404, `<!DOCTYPE html><meta charset="utf-8"><title>Report not found</title><body style="font:16px system-ui;padding:24px"><h1>Report not found</h1><p>This link is wrong or the report no longer exists.</p><a href="/">Make a new estimate</a>`, "text/html");
      return m[1] === "r" ? send(res, 200, page(req, m[2], p), "text/html") : send(res, 200, ogSvg(E.summarize(p.rows, p.rt), m[2]), "image/svg+xml");
    }
    if (req.method === "POST" && u.pathname.startsWith("/api/")) {
      const wait = limited(ip);
      if (wait) return send(res, 429, { error: "Too many requests. Wait " + wait + " seconds and try again." }, "application/json", { "Retry-After": String(wait) });
      const b = await body(req);
      if (u.pathname === "/api/intake") {
        const text = typeof b.text === "string" ? b.text.trim() : "";
        if (text.length < 10 || text.length > 2000) return send(res, 400, { error: "Describe your usage in 10 to 2000 characters." });
        if (!env.OPENAI_API_KEY) return send(res, 503, { error: "AI intake is not configured on this server. Use the manual form." });
        try { return send(res, 200, await intake(text)); } catch (e) { return send(res, e.code || 502, { error: e.message }); }
      }
      if (u.pathname === "/api/report") {
        const v = E.validateRows(b.rows); if (!v.rows.length) return send(res, 400, { error: "Add at least one valid workload." });
        const rt = Math.min(1, Math.max(0, +b.rt || 0)), email = typeof b.email === "string" ? b.email.trim() : "";
        if (email && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200)) return send(res, 400, { error: "Enter a valid email address." });
        if (email && b.consent !== true) return send(res, 400, { error: "Please tick the consent box to receive the report by email." });
        const id = crypto.randomBytes(6).toString("hex"), link = base(req) + "/r/" + id;
        const clean = v.rows.map(({ inferred, ...r }) => r); // public payload: no email, no inferred flags
        let storage; try { storage = await saveReport(id, { rows: clean, rt, pricing: E.PRICING.status, createdAt: new Date().toISOString() }, email ? { email } : null); } catch { return send(res, 502, { error: "Could not save the report. Try again later." }); }
        const mail = email ? await sendEmail(email, id, E.summarize(clean, rt), link).catch(() => "failed") : "none";
        return send(res, 200, { id, url: link, storage, email: mail });
      }
    }
    send(res, 404, { error: "Not found" });
  } catch (e) { if (e.status) return send(res, e.status, { error: e.message }); console.error(e); send(res, 500, { error: "Something went wrong on the server. Try again later." }); }
}).listen(PORT, () => console.log("Meterwise on :" + PORT + (SB ? " (Supabase)" : " (demo storage)")));
