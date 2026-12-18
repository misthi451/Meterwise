const test = require("node:test"), assert = require("node:assert/strict");
const { parseEnv, intEnv, boolEnv, baseUrlEnv, loadEnvFile } = require("./env.js");
const os = require("os"), fs = require("fs"), path = require("path");

test("parseEnv: comments, blanks, CRLF, BOM, export prefix, digits in names", () => {
  const e = parseEnv("\uFEFF# top comment\r\nPORT=3000\r\n\r\nexport S3_BUCKET = my-bucket  # trailing comment\r\nEMPTY=   # only a comment\r\nNOVAL=\r\n");
  assert.deepEqual(e, { PORT: "3000", S3_BUCKET: "my-bucket", EMPTY: "", NOVAL: "" });
});
test("parseEnv: a # inside a value or quotes is kept; quotes are stripped", () => {
  const e = parseEnv('URL=https://x.test/a#frag\nKEY="ab # cd"\nSQ=\'x y\'\nFROM=Meterwise <onboarding@resend.dev>\nHASH=#notvalue');
  assert.equal(e.URL, "https://x.test/a#frag"); assert.equal(e.KEY, "ab # cd"); assert.equal(e.SQ, "x y"); assert.equal(e.FROM, "Meterwise <onboarding@resend.dev>"); assert.equal(e.HASH, "");
});
test("loadEnvFile: real environment variables win over the file; missing file is fine", () => {
  const f = path.join(os.tmpdir(), "mw-" + process.pid + ".env"); fs.writeFileSync(f, "A=file\nB=file\n");
  const target = { A: "real" }; assert.deepEqual(loadEnvFile(f, target), ["B"]); assert.equal(target.A, "real"); assert.equal(target.B, "file");
  fs.unlinkSync(f); assert.deepEqual(loadEnvFile(f, {}), []);
});
test("intEnv: only clean integers in range; everything else uses the default", () => {
  const e = { A: "4000", B: "abc", C: "3000abc", D: "0", E: "99999", F: "", G: " 8080 " };
  assert.equal(intEnv(e, "A", 1, 1, 65535), 4000); for (const k of ["B", "C", "D", "E", "F", "Z"]) assert.equal(intEnv(e, k, 3000, 1, 65535), 3000); assert.equal(intEnv(e, "G", 1, 1, 65535), 8080);
});
test("boolEnv", () => { assert.equal(boolEnv({ T: "1" }, "T"), true); assert.equal(boolEnv({ T: "TRUE" }, "T"), true); assert.equal(boolEnv({ T: "0" }, "T"), false); assert.equal(boolEnv({}, "T"), false); });
test("baseUrlEnv: adds https, upgrades http for public hosts, strips slashes/paths, rejects junk", () => {
  assert.equal(baseUrlEnv("my-app.onrender.com"), "https://my-app.onrender.com");
  assert.equal(baseUrlEnv("https://my-app.onrender.com///"), "https://my-app.onrender.com");
  assert.equal(baseUrlEnv("http://my-app.onrender.com/x"), "https://my-app.onrender.com");
  assert.equal(baseUrlEnv("http://localhost:3000/"), "http://localhost:3000");
  assert.equal(baseUrlEnv("ftp://x.test"), ""); assert.equal(baseUrlEnv(""), ""); assert.equal(baseUrlEnv(undefined), ""); assert.equal(baseUrlEnv("http://"), "");
});
