// Small, dependency-free .env parsing and typed env helpers.
const fs = require("fs");

// Handles: CRLF, BOM, `export KEY=v`, digits in names, "quoted" / 'quoted' values (a # inside quotes is kept),
// inline comments (` # ...` after an unquoted value), and values that merely contain a # (e.g. a URL fragment or token).
function parseEnv(text) {
  const out = {};
  for (let line of String(text).replace(/^\uFEFF/, "").split(/\r?\n/)) {
    line = line.trim();
    if (!line || line[0] === "#") continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2];
    if (v[0] === '"' || v[0] === "'") {
      const q = v[0], end = v.indexOf(q, 1);
      v = end > 0 ? v.slice(1, end) : v.slice(1);
      if (q === '"') v = v.replace(/\\n/g, "\n");
    } else {
      v = (v[0] === "#" ? "" : v.replace(/\s+#.*$/, "")).trim();
    }
    out[m[1]] = v;
  }
  return out;
}

// Real environment variables always win over the file. Returns the list of keys it set.
function loadEnvFile(file, target = process.env) {
  let text; try { text = fs.readFileSync(file, "utf8"); } catch { return []; }
  const set = [];
  for (const [k, v] of Object.entries(parseEnv(text))) if (!(k in target)) { target[k] = v; set.push(k); }
  return set;
}

// Integer env var within [min, max]; anything else (empty, "abc", "3000abc", out of range) falls back to the default.
function intEnv(env, name, def, min, max) {
  const raw = String(env[name] ?? "").trim();
  if (!/^\d+$/.test(raw)) return def;
  const n = Number(raw);
  return n >= min && n <= max ? n : def;
}

const boolEnv = (env, name) => ["1", "true", "yes", "on"].includes(String(env[name] ?? "").trim().toLowerCase());

// Normalises PUBLIC_BASE_URL: adds https:// when the scheme is missing, upgrades http:// to https:// for any
// non-local host, strips path/trailing slashes. Returns "" when unset or unusable.
function baseUrlEnv(raw) {
  raw = String(raw ?? "").trim();
  if (!raw) return "";
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = "https://" + raw;
  let u; try { u = new URL(raw); } catch { return ""; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return "";
  const local = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|.*\.local)$/i.test(u.hostname);
  if (u.protocol === "http:" && !local) u.protocol = "https:";
  return u.origin;
}

module.exports = { parseEnv, loadEnvFile, intEnv, boolEnv, baseUrlEnv };
