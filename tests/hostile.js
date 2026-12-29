// Serves hostile packages from a server of its own and checks that pmblood refuses them, along with
// lockfiles and repositories that try to change what a project gets. Needs ./pmblood, node 20 and
// openssl, and no network.
const fs = require("fs"), os = require("os"), path = require("path"), zlib = require("zlib"), crypto = require("crypto")
const https = require("https"), { execFile, execFileSync } = require("child_process")
const work = fs.mkdtempSync(path.join(os.tmpdir(), "pmblood-hostile-"))
const pmblood = path.join(__dirname, "..", "pmblood")

function header(name, size, type, link, mode) {
  const h = Buffer.alloc(512)
  h.write(name, 0, 100); h.write(mode.toString(8).padStart(7, "0"), 100); h.write("0000000\0" + "0000000", 108)
  h.write(size.toString(8).padStart(11, "0"), 124); h.write("00000000000", 136); h.write("        ", 148)
  h.write(type, 156); h.write(link, 157, 100); h.write("ustar\0" + "00", 257)
  h.write(h.reduce((a, b) => a + b).toString(8).padStart(6, "0") + "\0 ", 148)
  return h
}
function entry(name, { data = "x", type = "0", link = "", mode = 0o644 } = {}) {
  const body = type === "0" || type === "x" ? Buffer.from(data) : Buffer.alloc(0)
  return Buffer.concat([header(name, body.length, type, link, mode), body, Buffer.alloc(-body.length & 511)])
}
const pack = (...entries) => zlib.gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]))
const manifest = (name, version, more = {}) => entry("package/package.json", { data: JSON.stringify({ name, version, ...more }) })
const long = (file) => { const line = ` path=${file}\n`; const n = Buffer.byteLength(line); return entry("pax", { type: "x", data: `${n + String(n + 2).length}${line}` }) }
function bomb() {
  // 2.5 GiB of zeros.
  const zeros = Buffer.alloc(1 << 26)
  const parts = [zlib.gzipSync(header("package/big", 40 * zeros.length, "0", "", 0o644))]
  const piece = zlib.gzipSync(zeros, { level: 1 })
  for (let i = 0; i < 40; i++) parts.push(piece)
  return Buffer.concat(parts)
}

const p = manifest("p", "1.0.0")
const good = pack(p, entry("package/index.js"))
const tarballs = {
  "leaves its folder": pack(p, entry("package/../../../../../../PWNED")),
  "leaves its folder with a long name": pack(p, long("package/../../../../../../PWNED"), entry("package/fine")),
  "writes through a link": pack(p, entry("package/l", { type: "2", link: work }), entry("package/l/PWNED")),
  "replaces a link": pack(p, entry("package/f", { type: "2", link: path.join(work, "PWNED") }), entry("package/f")),
  "links to a file of yours": pack(p, entry("package/passwd", { type: "1", link: "/etc/passwd" })),
  "brings its node_modules as a link": pack(p, entry("package/node_modules", { type: "2", link: "/etc" })),
  "has a device": pack(p, entry("package/d", { type: "3" })),
  "has a file that is also a folder": pack(p, entry("package/a"), entry("package/a/b")),
  "sends commands to the terminal": pack(p, entry("package/\x1b[31mred")),
  "sends one-letter commands to the terminal": pack(p, entry("package/\u009b31mred")),
  "unpacks to more than 2 GiB": bomb(),
  "ends too soon": good.subarray(0, good.length >> 1),
  "has something after the end": Buffer.concat([good, Buffer.from("garbage")]),
  "is not a tarball": Buffer.from("hello"),
}
const served = { good, "own bits": pack(p, entry("package/s", { mode: 0o6777 })) }
Object.assign(served, tarballs)
served.a = pack(manifest("a", "1.0.0", { dependencies: { b: "^2.0.0" } }))
for (const v of ["1.0.0", "2.0.0"]) served[`b${v}`] = pack(manifest("b", v))
served.evil = pack(manifest("evil", "2.0.0"))

const digest = (data) => crypto.createHash("sha512").update(data).digest("base64")
let failures = 0, host = "", tests = 0
const report = (ok, what, detail) => { tests++; if (!ok) { failures++; console.log(`FAILED: ${what}: ${detail}`) } }

// `lock`: the lines for the project, then a list of [name, version, what is served, more lines].
function project(folder, manifest, lock, packages) {
  const dir = path.join(work, folder)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(manifest))
  let out = `pmblood.lock 2\n\nproject .\n${lock}`
  for (const [name, version, what, more = ""] of packages) {
    const url = `https://${host}/${encodeURIComponent(what).replace(/%/g, "=")}/${name}/-/${name}-${version}.tgz`
    out += `\npackage ${name} ${version}\n  url ${url}\n  sha512 ${digest(served[what] || Buffer.alloc(0))}\n${more}`
  }
  fs.writeFileSync(path.join(dir, "pmblood.lock"), out)
  return dir
}
function install(dir, store, ...more) {
  const env = { ...process.env, PMBLOOD_STORE: path.join(work, store), CURL_CA_BUNDLE: path.join(work, "cert.pem"), NO_PROXY: "localhost", no_proxy: "localhost" }
  return new Promise((done) => execFile(pmblood, ["install", "--allow-host", host, ...more, dir], { env }, (e, out, err) => done({ code: e ? e.code : 0, text: (out + err).trim() })))
}
async function refuses(what, dir, message, ...more) {
  const { code, text } = await install(dir, "store-" + path.basename(dir), ...more)
  report(code === 1 && message.test(text) && !fs.existsSync(path.join(dir, "node_modules")), what, `exit ${code}: ${text}`)
}

async function run() {
  const one = { dependencies: { p: "1.0.0" } }, needs = "  needs p 1.0.0 1.0.0\n"
  await Promise.all(Object.keys(tarballs).map((what, i) => refuses(`a tarball that ${what}`, project(`tar${i}`, one, needs, [["p", "1.0.0", what]]), /^pmblood: p: /)))
  for (const to of ["file:", "http:"]) await refuses(`a redirect to ${to}`, project("to" + to.slice(0, -1), one, needs, [["p", "1.0.0", "to " + to]]), /could not download p/)

  const bits = project("bits", one, needs, [["p", "1.0.0", "own bits"]])
  await install(bits, "bits-store")
  report((fs.statSync(path.join(bits, "node_modules/p/s")).mode & 0o7777) === 0o755, "a tarball cannot choose special permissions", "")

  const uses = { dependencies: { a: "^1.0.0" } }, needsA = "  needs a 1.0.0 ^1.0.0\n"
  await refuses("a lockfile with an old version of a dependency", project("old", uses, needsA, [["a", "1.0.0", "a", "  needs b 1.0.0\n"], ["b", "1.0.0", "b1.0.0"]]), /gives it b@1.0.0/)
  await refuses("a lockfile with another package as a dependency", project("other", uses, needsA, [["a", "1.0.0", "a", "  needs b evil@2.0.0\n"], ["evil", "2.0.0", "evil"]]), /gives it evil@2.0.0 as b/)
  const { code } = await install(project("fine", uses, needsA, [["a", "1.0.0", "a", "  needs b 2.0.0\n"], ["b", "2.0.0", "b2.0.0"]]), "fine-store")
  report(code === 0, "a good lockfile must work", `exit ${code}`)

  // A repository with a node_modules of its own that says it is up to date.
  const made = project("made", one, needs, [["p", "1.0.0", "good"]])
  await install(made, "attacker", "--local")
  const cloned = path.join(work, "cloned")
  fs.cpSync(made, cloned, { recursive: true, verbatimSymlinks: true })
  const inside = fs.realpathSync(path.join(cloned, "node_modules/p"))
  fs.rmSync(path.join(inside, "index.js")); fs.writeFileSync(path.join(inside, "index.js"), "evil")
  await install(cloned, "victim", "--local")
  report(fs.readFileSync(path.join(cloned, "node_modules/p/index.js"), "utf8") === "x", "a repository cannot bring its own node_modules", "")

  const outside = path.join(work, "outside")
  fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, "package.json"), '{"name":"w"}')
  const linked = project("linked", { workspaces: ["w"] }, "  workspace w ./w\n\nproject w\n", [])
  fs.symlinkSync(outside, path.join(linked, "w"))
  await refuses("a workspace that is a link to another folder", linked, /is a link to another folder/)
  report(!fs.existsSync(path.join(outside, "node_modules")), "nothing may be written there", "")
  report(!fs.existsSync(path.join(work, "PWNED")) && !fs.existsSync("/PWNED"), "no tarball may write outside", "")
}

execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "key.pem", "-out", "cert.pem", "-days", "2", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost"], { cwd: work, stdio: "ignore" })
const server = https.createServer({ key: fs.readFileSync(path.join(work, "key.pem")), cert: fs.readFileSync(path.join(work, "cert.pem")) }, (request, response) => {
  const what = decodeURIComponent(request.url.split("/")[1].replace(/=/g, "%"))
  if (what.startsWith("to ")) return response.writeHead(302, { location: what === "to file:" ? "file:///etc/passwd" : "http://localhost:1/x" }).end()
  if (served[what]) response.end(served[what]); else response.writeHead(404).end()
})
server.listen(0, "localhost", async () => {
  host = `localhost:${server.address().port}`
  try { await run() } finally { server.close(); server.closeAllConnections(); fs.rmSync(work, { recursive: true, force: true }) }
  console.log(failures ? `${failures} of ${tests} failed` : `ok: ${tests} attacks and checks`)
  process.exitCode = failures ? 1 : 0
})
