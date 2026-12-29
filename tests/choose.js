// Serves made-up packages from a registry of its own and checks which versions pmblood chooses.
// Needs ./pmblood, node 20 and openssl, and no network. With a number, it also tries that many
// projects made at random: node tests/choose.js 1000
const fs = require("fs"), os = require("os"), path = require("path"), zlib = require("zlib"), crypto = require("crypto")
const https = require("https"), { execFile, execFileSync } = require("child_process")
const work = fs.mkdtempSync(path.join(os.tmpdir(), "pmblood-choose-"))
const pmblood = process.env.PMBLOOD || path.join(__dirname, "..", "pmblood")
const HOUR = 3600e3, started = Date.now()

function tarball(files) {
  const parts = []
  for (const [name, text] of Object.entries(files)) {
    const h = Buffer.alloc(512), body = Buffer.from(text)
    h.write("package/" + name, 0); h.write("0000644\0" + "0000000\0" + "0000000\0", 100); h.write(body.length.toString(8).padStart(11, "0") + "\0" + "00000000000\0" + "        0", 124)
    h.write("ustar\0" + "00", 257); h.write(h.reduce((a, b) => a + b).toString(8).padStart(6, "0") + "\0 ", 148)
    parts.push(h, body, Buffer.alloc(-body.length & 511))
  }
  return zlib.gzipSync(Buffer.concat([...parts, Buffer.alloc(1024)]))
}

// A world is { name: { version: package.json, plus `hours` since it was published and `tags` } }.
const worlds = new Map(), made = new Map()
// What goes wrong in a world: a function of what is asked and how many times it was asked.
const faults = new Map()
const asked = []
let host = "", next = 0
function serve(world) { const id = `w${next++}`; worlds.set(id, world); return id }
function packed(name, version, about) {
  const { hours, tags, ...rest } = about, key = JSON.stringify([name, version, rest])
  if (!made.has(key)) { const data = tarball({ "package.json": JSON.stringify({ name, version, ...rest }), "index.js": "" }); made.set(key, { data, integrity: "sha512-" + crypto.createHash("sha512").update(data).digest("base64") }) }
  return made.get(key)
}
const when = (about) => new Date(started - (about.hours ?? 1000) * HOUR)
function reply(request, response) {
  const [, id, rest] = decodeURIComponent(request.url).match(/^\/(w\d+)\/(.*)$/) || []
  const world = worlds.get(id)
  asked.push(`${id} ${request.method} ${rest}`)
  const fault = faults.get(id)?.(rest, asked.filter((q) => q === asked.at(-1)).length)
  if (fault === "error") return response.writeHead(500).end("{}")
  if (fault === "reset") return request.socket.destroy()
  if (fault === "cut") { response.writeHead(200, { "content-length": 1000 }).write("{"); return setTimeout(() => request.socket.destroy(), 20) }
  if (fault === "nonsense") return response.end("<html>")
  const file = rest?.match(/^(.+)\/-\/[^/]*?-(\d.*)\.tgz$/)
  if (file) {
    const about = world?.[file[1]]?.[file[2]]
    if (!about) return response.writeHead(404).end()
    response.setHeader("last-modified", when(about).toUTCString())
    return response.end(request.method === "HEAD" ? undefined : packed(file[1], file[2], about).data)
  }
  const found = world?.[rest]
  if (!found) return response.writeHead(404).end("{}")
  const versions = {}, tags = { latest: Object.keys(found).filter((v) => !v.includes("-")).pop() }
  for (const [version, about] of Object.entries(found)) {
    const { hours, tags: own = [], ...more } = about
    for (const tag of own) tags[tag] = version
    const short = rest.split("/").pop()
    versions[version] = { name: rest, version, ...more, dist: { tarball: `https://${host}/${id}/${rest}/-/${short}-${version}.tgz`, integrity: packed(rest, version, about).integrity } }
  }
  const modified = new Date(Math.max(...Object.values(found).map(when))).toISOString()
  const body = JSON.stringify({ name: rest, modified, "dist-tags": tags, versions })
  if (!/gzip/.test(request.headers["accept-encoding"])) return response.end(body)
  response.setHeader("content-encoding", "gzip")
  response.end(zlib.gzipSync(body, { level: 1 }))
}

let count = 0
// A folder with these files, which can be text or JSON.
function project(files) {
  const dir = path.join(work, `p${count++}`)
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    fs.writeFileSync(path.join(dir, name), typeof content === "string" ? content : JSON.stringify(content, null, 2) + "\n")
  }
  return dir
}
function run(dir, id, ...args) {
  const env = { ...process.env, HOME: work, PMBLOOD_STORE: path.join(work, "store"), CURL_CA_BUNDLE: path.join(work, "cert.pem"), NO_PROXY: "localhost", no_proxy: "localhost", npm_config_registry: `https://${host}/${id}/` }
  return new Promise((done) => execFile(pmblood, [...args, "--allow-host", host], { env, cwd: dir, timeout: 60e3 }, (e, out, err) => done({ code: e ? (e.code ?? "killed") : 0, text: (out + err).trim() })))
}
const read = (dir, file = "package.json") => fs.readFileSync(path.join(dir, file), "utf8")

function readLock(text) {
  const projects = [], packages = new Map()
  let now
  for (const line of text.split("\n")) {
    const [word, a, b] = line.trim().split(" ")
    if (line.startsWith("project ")) projects.push((now = { name: line.slice(8), edges: [] }))
    else if (line.startsWith("package ")) packages.set(`${a}@${b}`, (now = { name: `${a}@${b}`, edges: [] }))
    else if (/^(needs|dev|optional|peer|if-present|workspace)$/.test(word)) now.edges.push({ kind: word, name: a, to: b === "-" ? null : b.startsWith("./") || b.includes("@") ? b : `${a}@${b}` })
  }
  return { projects, packages }
}
// `a>b@1.0.0` for everything that something uses, in order.
function shape(dir) {
  const { projects, packages } = readLock(read(dir, "pmblood.lock"))
  const out = []
  for (const p of [...projects, ...packages.values()]) for (const e of p.edges) out.push(`${p.name === "." ? "" : p.name.replace("@1.0.0", "") + " "}${e.kind === "needs" ? "" : e.kind + " "}${e.name}${e.to ? ">" + e.to.replace(e.name + "@", "") : ">-"}`)
  return out.join(", ")
}

// Every package must get, for each of its peers, the same copy that whoever uses it has.
function wrongPeer(dir) {
  const { projects, packages } = readLock(read(dir, "pmblood.lock"))
  const autos = projects.map(() => new Map())
  // The names that each package needs from whoever uses it, for itself or for what it uses.
  const open = new Map([...packages].map(([name, p]) => [name, new Set(p.edges.filter((e) => /peer|if-present/.test(e.kind)).map((e) => e.name))]))
  for (let again = true; again;) {
    again = false
    for (const [name, p] of packages) {
      const own = p.edges.filter((e) => /needs|optional/.test(e.kind) && e.to), names = new Set(own.map((e) => e.name)), mine = open.get(name), size = mine.size
      for (const e of own) for (const n of open.get(e.to) ?? []) if (!names.has(n)) mine.add(n)
      again ||= mine.size > size
    }
  }
  const real = (e) => e.to && !e.to.startsWith("./")
  for (const strict of [false, true]) for (const [i, start] of projects.entries()) {
    const seen = new Set(), queue = []
    const own = new Map(i ? projects[0].edges.filter(real).map((e) => [e.name, e.to]) : [])
    const auto = (name) => autos[i].get(name) ?? autos[0].get(name)
    const enter = (to, all, from) => { const scope = new Map([...(open.get(to) ?? [])].sort().filter((n) => all.has(n)).map((n) => [n, all.get(n)])), key = to + JSON.stringify([...scope]); if (!seen.has(key) && seen.size < 20000) { seen.add(key); queue.push([to, scope, `${from} > ${to}`]) } }
    for (const e of start.edges) if (real(e)) own.set(e.name, e.to)
    for (const e of start.edges) if (real(e)) enter(e.to, own, start.name)
    if (strict) for (const to of autos[i].values()) enter(to, own, start.name + " (peer)")
    while (queue.length) {
      const [name, scope, way] = queue.shift(), p = packages.get(name)
      if (!p) return `there is no ${name}`
      let same = true
      for (const e of p.edges) {
        if (/needs|optional/.test(e.kind)) continue
        const expected = scope.get(e.name) ?? auto(e.name) ?? null
        if (expected === e.to) continue
        if (!scope.has(e.name) && !autos[i].has(e.name) && e.kind === "peer" && e.to && !strict) { autos[i].set(e.name, e.to); enter(e.to, own, start.name + " (peer)"); continue }
        if (expected === null && !strict) continue
        same = false
        if (!strict) continue
        return `${way} should get ${e.name} ${expected}, not ${e.to}`
      }
      if (!same) continue
      const inside = new Map(scope)
      for (const e of p.edges) if (/needs|optional/.test(e.kind) && e.to) inside.set(e.name, e.to)
      for (const e of p.edges) if (/needs|optional/.test(e.kind) && e.to) enter(e.to, inside, way)
    }
  }
  return ""
}

let failures = 0, tests = 0
const report = (ok, what, detail) => { tests++; if (!ok) { failures++; console.log(`FAILED: ${what}\n   ${detail}`) } }
async function expect(what, world, files, shapeWanted, ...args) {
  const dir = project(files["package.json"] ? files : { "package.json": files })
  const { code, text } = await run(dir, serve(world), ...(args.length ? args : ["lock"]))
  const got = code === 0 ? shape(dir) : text
  report(typeof shapeWanted === "string" ? got === shapeWanted : shapeWanted.test(got), what, `wanted ${shapeWanted}\n   got    ${got}`)
  if (code === 0) report(!wrongPeer(dir), what, wrongPeer(dir))
  return { dir, code, text }
}
const plain = (...versions) => Object.fromEntries(versions.map((v) => [v, {}]))
const deps = (dependencies) => ({ dependencies })

async function choices() {
  const v = { x: { ...plain("1.0.0", "1.2.0", "1.9.0", "2.0.0"), "3.0.0-beta.1": { tags: ["next"] } } }
  await Promise.all([
    expect("the newest in the range", v, deps({ x: "^1.0.0" }), "x>1.9.0"),
    expect("anything is the latest", v, deps({ x: "*" }), "x>2.0.0"),
    expect("a tag", v, deps({ x: "next" }), "x>3.0.0-beta.1"),
    expect("an alias", v, deps({ y: "npm:x@~1.2" }), "y>x@1.2.0"),
    expect("the latest wins over a higher one", { x: { ...plain("1.0.0"), "1.1.0": { tags: ["latest"] }, "1.2.0": {} } }, deps({ x: "^1.0.0" }), "x>1.1.0"),
    expect("versions that their author discourages go last", { x: { "1.0.0": {}, "1.1.0": { deprecated: "broken" }, "2.0.0": {} } }, deps({ x: "^1.0.0" }), "x>1.0.0"),
    expect("unless there is no other", { x: { "1.1.0": { deprecated: "broken" }, "2.0.0": {} } }, deps({ x: "^1.0.0" }), "x>1.1.0"),
    expect("a version that is already used counts", { ...v, a: { "1.0.0": deps({ x: "^1.0.0" }) } }, deps({ a: "1", x: "1.2.0" }), "a>1.0.0, x>1.2.0, a x>1.2.0"),
    expect("two versions if they need to be", { ...v, a: { "1.0.0": deps({ x: "^1.0.0" }) } }, deps({ a: "1", x: "2" }), "a>1.0.0, x>2.0.0, a x>1.9.0"),
    expect("packages that use each other", { a: { "1.0.0": deps({ b: "1" }) }, b: { "1.0.0": deps({ a: "1" }) } }, deps({ a: "1" }), "a>1.0.0, a b>1.0.0, b a>1.0.0"),
    expect("what a package was developed with does not matter", { a: { "1.0.0": { devDependencies: { p: "1" }, peerDependencies: { p: "2" } } }, p: plain("1.0.0", "2.0.0") }, deps({ a: "1" }), "a>1.0.0, a peer p>2.0.0"),
    expect("what comes in the tarball is not asked for", { a: { "1.0.0": { dependencies: { b: "1", c: "1" }, bundleDependencies: ["b"] } }, c: plain("1.0.0") }, deps({ a: "1" }), "a>1.0.0, a c>1.0.0"),
    expect("an optional package that does not exist", { a: { "1.0.0": { optionalDependencies: { gone: "1" } } } }, { optionalDependencies: { nothing: "1", a: "1" } }, "optional a>1.0.0, optional nothing>-, a optional gone>-"),
    expect("a package that does not exist", { a: { "1.0.0": deps({ gone: "1" }) } }, deps({ a: "1" }), /the registry has no gone, which package\.json > a asks for/),
    expect("a version that does not exist", v, deps({ x: "^7" }), /no version of x@\^7, which package\.json asks for/),
    expect("a dependency from git", { a: { "1.0.0": deps({ b: "github:b/b" }) } }, deps({ a: "1" }), /a@1\.0\.0 asks for b@github:b\/b; pmblood does not support git/),
    expect("a name that would leave the folder", { a: { "1.0.0": deps({ "../../x": "1" }) } }, deps({ a: "1" }), /unsafe name/),
    expect("the commands of a package", { a: { "1.0.0": { bin: { "../../run": "../../../run.js", ok: "./ok.js" } } }, "@s/tool": { "1.0.0": { bin: "tool.js" } } }, deps({ a: "1", "@s/tool": "1" }), "@s/tool>1.0.0, a>1.0.0").then(({ dir }) => {
      const bins = read(dir, "pmblood.lock").match(/^  bin .*$/gm).join()
      report(bins === "  bin tool tool.js,  bin run run.js,  bin ok ok.js", "the commands stay inside", bins)
    }),
  ])
}

async function peers() {
  const host2 = { h: plain("1.0.0", "2.0.0") }
  const plugin = { "1.0.0": { peerDependencies: { h: ">=1" } } }
  await Promise.all([
    expect("a peer is what the project has", { ...host2, p: plugin }, deps({ p: "1", h: "1" }), "h>1.0.0, p>1.0.0, p peer h>1.0.0"),
    expect("or what the package that uses it has", { ...host2, p: plugin, a: { "1.0.0": deps({ p: "1", h: "1" }) } }, deps({ a: "1", h: "2" }), "a>1.0.0, h>2.0.0, a h>1.0.0, a p>1.0.0, p peer h>1.0.0"),
    expect("so a plugin can be there twice", { ...host2, p: plugin, a: { "1.0.0": deps({ p: "1", h: "1" }) } }, deps({ a: "1", h: "2", p: "1" }), "a>1.0.0, h>2.0.0, p>1.0.0, a h>1.0.0, a p>1.0.0#2, p peer h>2.0.0, p#2 peer h>1.0.0"),
    expect("a peer that nobody has", { ...host2, p: plugin }, deps({ p: "1" }), "p>1.0.0, p peer h>2.0.0"),
    expect("in a version that all accept", { ...host2, p: plugin, q: { "1.0.0": { peerDependencies: { h: "^1" } } } }, deps({ p: "1", q: "1" }), "p>1.0.0, q>1.0.0, p peer h>1.0.0, q peer h>1.0.0"),
    expect("an optional peer that nobody has", { ...host2, p: { "1.0.0": { peerDependencies: { h: "1" }, peerDependenciesMeta: { h: { optional: true } } } } }, deps({ p: "1" }), "p>1.0.0, p if-present h>-"),
    expect("an optional peer that something brings", { ...host2, p: { "1.0.0": { peerDependencies: { h: "1" }, peerDependenciesMeta: { h: { optional: true } } } } }, deps({ p: "1", h: "1" }), "h>1.0.0, p>1.0.0, p if-present h>1.0.0"),
    expect("a peer through a package that only passes it on", { ...host2, p: plugin, a: { "1.0.0": deps({ p: "1" }) } }, deps({ a: "1", h: "1" }), "a>1.0.0, h>1.0.0, a p>1.0.0, p peer h>1.0.0"),
    expect("two packages that are peers of each other", { a: { "1.0.0": { peerDependencies: { b: "1" } } }, b: { "1.0.0": { peerDependencies: { a: "1" } } } }, deps({ a: "1", b: "1" }), "a>1.0.0, b>1.0.0, a peer b>1.0.0, b peer a>1.0.0"),
    expect("a peer that brings peers", { ...host2, p: plugin, q: { "1.0.0": { peerDependencies: { p: "1" } } } }, deps({ q: "1" }), "q>1.0.0, p peer h>2.0.0, q peer p>1.0.0"),
  ])
  const { text } = await expect("a peer that does not fit", { ...host2, p: { "1.0.0": { peerDependencies: { h: "^1" } } } }, deps({ p: "1", h: "2" }), "h>2.0.0, p>1.0.0, p peer h>2.0.0")
  report(text.includes("warning: p 1.0.0 needs h ^1, but gets 2.0.0"), "the user knows about it", text)
}

async function overrides() {
  const world = { x: plain("1.0.0", "1.5.0", "2.0.0", "3.0.0"), a: { "1.0.0": deps({ x: "^1" }), "2.0.0": deps({ x: "^2" }) }, b: { "1.0.0": deps({ a: "2", x: "^1" }) } }
  const with_ = (dependencies, overrides) => ({ dependencies, overrides })
  await Promise.all([
    expect("an override", world, with_({ a: "1" }, { x: "3.0.0" }), "a>1.0.0, a x>3.0.0"),
    expect("an override only for some versions", world, with_({ b: "1" }, { "x@^2": "3.0.0" }), "b>1.0.0, a@2.0.0 x>3.0.0, b a>2.0.0, b x>1.5.0"),
    expect("an override only inside a package", world, with_({ b: "1" }, { a: { x: "3.0.0" } }), "b>1.0.0, a@2.0.0 x>3.0.0, b a>2.0.0, b x>1.5.0"),
    expect("an override for a package and what is inside", world, with_({ b: "1" }, { a: { ".": "1.0.0", x: "3.0.0" } }), "b>1.0.0, a x>3.0.0, b a>1.0.0, b x>1.5.0"),
    expect("an override with what the project has", world, with_({ a: "1", x: "2.0.0" }, { x: "$x" }), "a>1.0.0, x>2.0.0, a x>2.0.0"),
    expect("an override of what the project asks for", world, with_({ x: "1" }, { x: "2" }), /"overrides" says 2/),
    expect("an override with another package", world, with_({ a: "1" }, { x: "npm:b@1" }), "a>1.0.0, a x>b@1.0.0, a@2.0.0 x>b@1.0.0, b a>2.0.0, b x>b@1.0.0"),
  ])
  // What is installed is checked against each package.json, and overrides explain the difference.
  const { code, text } = await expect("an install with overrides", world, with_({ b: "1" }, { a: { ".": "1.0.0", x: "3.0.0" } }), "b>1.0.0, a x>3.0.0, b a>1.0.0, b x>1.5.0", "install")
  report(code === 0 && text.includes("Installed 4 packages (4 downloaded)"), "an install with overrides ends well", text)
  const inside = await expect("an override in a workspace", world, {
    "package.json": { workspaces: ["w"], overrides: { x: "3.0.0" } }, "w/package.json": { name: "w", version: "1.0.0", dependencies: { x: "^1", a: "1" } },
  }, "workspace w>./w, w a>1.0.0, w x>3.0.0, a x>3.0.0", "install")
  report(inside.code === 0, "an override in a workspace installs", inside.text)
}

async function workspaces() {
  const world = { x: plain("1.0.0", "2.0.0"), h: plain("1.0.0", "2.0.0"), p: { "1.0.0": { peerDependencies: { h: "*" } } } }
  const files = {
    "package.json": { workspaces: ["packages/*", "!packages/old", "tools/**"], dependencies: { h: "1" } },
    "packages/ui/package.json": { name: "ui", version: "1.0.0", dependencies: { x: "1", p: "1" } },
    "packages/app/package.json": { name: "app", version: "1.0.0", dependencies: { ui: "^1.0.0", x: "2", p: "1", h: "2" } },
    "packages/old/package.json": { name: "old", dependencies: { gone: "1" } },
    "packages/empty/readme": "",
    "tools/a/b/package.json": { name: "@me/deep", dependencies: { ui: "workspace:*" } },
    "tools/a/node_modules/c/package.json": { name: "not-mine" },
  }
  const { dir, code } = await expect("workspaces", world, files,
    "h>1.0.0, workspace app>./packages/app, workspace ui>./packages/ui, workspace @me/deep>./tools/a/b, " +
    "packages/app h>2.0.0, packages/app p>1.0.0, packages/app ui>./packages/ui, packages/app x>2.0.0, packages/ui p>1.0.0#2, packages/ui x>1.0.0, tools/a/b ui>./packages/ui, p peer h>2.0.0, p#2 peer h>1.0.0", "install")
  report(code === 0 && fs.realpathSync(path.join(dir, "packages/app/node_modules/ui")).endsWith("packages/ui"), "workspaces link to each other", "")
  const inside = await run(path.join(dir, "packages/ui"), "w0", "add", "x")
  report(inside.code === 1 && inside.text.includes("this is a workspace of"), "a workspace has no lockfile of its own", inside.text)
  await expect("a workspace with a version that does not fit", { ui: plain("2.0.0") }, { ...files, "packages/app/package.json": { name: "app", dependencies: { ui: "^2" } }, "packages/ui/package.json": { name: "ui", version: "1.0.0" }, "tools/a/b/package.json": { name: "deep" }, "package.json": { workspaces: ["packages/app", "./packages/ui/"] } },
    "workspace app>./packages/app, workspace ui>./packages/ui, packages/app ui>2.0.0")
}

async function waiting() {
  const x = { "1.0.0": {}, "1.1.0": { hours: 25 }, "1.2.0": { hours: 2 } }
  await Promise.all([
    expect("a version from two hours ago has to wait", { x }, deps({ x: "^1.0.0" }), "x>1.1.0").then(({ text }) => report(text.includes("x 1.2.0 was published less than 24 hours ago, so pmblood chose 1.1.0"), "the user knows why", text)),
    expect("unless the user says so", { x }, deps({ x: "^1.0.0" }), "x>1.2.0", "lock", "--now"),
    expect("not even with its number", { x }, deps({ x: "1.2.0" }), /1\.2\.0 was published less than 24 hours ago, and --now accepts it/),
    expect("nor as a tag", { x: { ...x, "2.0.0-beta.1": { hours: 30 }, "2.0.0-beta.2": { hours: 3, tags: ["next"] } } }, deps({ x: "next" }), "x>2.0.0-beta.1"),
    expect("nor deep down", { x, a: { "1.0.0": deps({ x: "*" }) } }, deps({ a: "1" }), "a>1.0.0, a x>1.1.0"),
  ])
}

async function changes() {
  const world = { x: plain("1.0.0", "1.1.0", "2.0.0"), y: plain("1.0.0", "1.1.0"), a: { "1.0.0": deps({ x: "^1.0.0", y: "^1.0.0" }) }, b: { "1.0.0": deps({ y: "^1.0.0" }) } }
  const id = serve(world)
  const odd = '{\n    "name": "me",  \n    "dependencies": {\n        "a": "1"\n    },\n    "scripts": {"z": "1", "b": "2"}\n}'
  const dir = project({ "package.json": odd })
  const step = async (what, args, manifest, wanted, says = /./) => {
    asked.length = 0
    const { code, text } = await run(dir, id, ...args)
    report(code === 0 && says.test(text), what, text)
    if (manifest) report(read(dir) === manifest, `${what}: package.json`, read(dir))
    report(shape(dir) === wanted, `${what}: pmblood.lock`, `wanted ${wanted}\n   got    ${shape(dir)}`)
    report(!/ if-present|undefined/.test(shape(dir)) && !wrongPeer(dir), what, wrongPeer(dir))
  }
  await step("install without a lockfile", ["install"], odd, "a>1.0.0, a x>1.1.0, a y>1.1.0", /Installed 3 packages/)
  // From here on there are newer versions.
  world.x["1.2.0"] = {}; world.y["1.2.0"] = {}
  const withB = odd.replace('"a": "1"\n', '"a": "1",\n        "b": "^1.0.0"\n')
  await step("add leaves the others as they were", ["add", "b"], withB, "a>1.0.0, b>1.0.0, a x>1.1.0, a y>1.1.0, b y>1.1.0", /\+ b 1\.0\.0/)
  report(asked.filter((q) => !q.includes(".tgz")).join() === `${id} GET b`, "add asks only about what is new", asked.join())
  await step("lock changes nothing", ["lock"], withB, "a>1.0.0, b>1.0.0, a x>1.1.0, a y>1.1.0, b y>1.1.0")
  report(asked.length === 0, "and asks nothing", asked.join())
  await step("update one", ["update", "x"], withB, "a>1.0.0, b>1.0.0, a x>1.2.0, a y>1.1.0, b y>1.1.0")
  await step("update all", ["update"], withB, "a>1.0.0, b>1.0.0, a x>1.2.0, a y>1.2.0, b y>1.2.0")
  const withDev = (x) => withB.replace(/\n}$/, `,\n    "devDependencies": {\n        "x": "${x}",\n        "z": "npm:y@^1.2.0"\n    }\n}`)
  await step("add for development", ["add", "-D", "x@1.0.0", "z@npm:y"], withDev("1.0.0"), "a>1.0.0, b>1.0.0, dev x>1.0.0, dev z>y@1.2.0, a x>1.2.0, a y>1.2.0, b y>1.2.0")
  await step("add something that is there", ["add", "x@^1"], withDev("^1"), "a>1.0.0, b>1.0.0, dev x>1.2.0, dev z>y@1.2.0, a x>1.2.0, a y>1.2.0, b y>1.2.0", /x 1\.0\.0 -> 1\.2\.0/)
  await step("remove", ["remove", "x", "z", "b"], odd, "a>1.0.0, a x>1.2.0, a y>1.2.0", /- b 1\.0\.0/)
  const before = [read(dir), read(dir, "pmblood.lock")]
  const failed = await run(dir, id, "add", "gone")
  report(failed.code === 1 && read(dir) === before[0] && read(dir, "pmblood.lock") === before[1], "a failed add changes nothing", failed.text)
  world.bad = plain("1.0.0")
  const real = packed("bad", "1.0.0", {}); made.set(JSON.stringify(["bad", "1.0.0", {}]), { ...real, data: tarball({ "package.json": "{}" }) })
  const refused = await run(dir, id, "add", "bad")
  report(refused.code === 1 && /bad/.test(refused.text) && read(dir) === before[0] && read(dir, "pmblood.lock") === before[1], "neither does one with a tarball that is not what the registry said", refused.text)
  const unknown = await run(dir, id, "remove", "gone")
  report(unknown.code === 1 && unknown.text.includes("package.json does not ask for gone"), "remove something that is not there", unknown.text)
  const ci = await run(project({ "package.json": deps({ x: "1" }) }), id, "ci")
  report(ci.code === 1 && ci.text.includes("has no pmblood.lock"), "ci never chooses", ci.text)
}

async function broken() {
  const world = { x: plain("1.0.0"), y: { "1.0.0": { hours: 1 }, "0.9.0": {} }, a: { "1.0.0": deps({ x: "1", y: "*" }) } }
  await Promise.all(["error", "reset", "cut"].map(async (fault) => {
    const id = serve(world), dir = project({ "package.json": deps({ a: "1" }) })
    faults.set(id, (_, times) => times < 3 && fault)
    const { code, text } = await run(dir, id, "lock")
    report(code === 0 && shape(dir) === "a>1.0.0, a x>1.0.0, a y>0.9.0", `a registry that ends in ${fault} twice`, text)
  }))
  await Promise.all(["error", "reset", "cut", "nonsense"].map(async (fault) => {
    const id = serve(world), dir = project({ "package.json": deps({ a: "1" }) })
    faults.set(id, (rest) => rest === "x" && fault)
    const { code, text } = await run(dir, id, "install")
    report(code === 1 && /about (the versions of )?x\b|versions of x/.test(text) && fs.readdirSync(dir).join() === "package.json", `a registry that always ends in ${fault}`, `${text}\n   ${fs.readdirSync(dir)}`)
  }))
  // Without a date nobody knows how old it is.
  const id = serve(world), dir = project({ "package.json": deps({ a: "1" }) })
  faults.set(id, (rest) => rest.endsWith("y-1.0.0.tgz") && "error")
  await run(dir, id, "lock")
  report(shape(dir) === "a>1.0.0, a x>1.0.0, a y>0.9.0", "a version without a date has to wait", "")
  // What is optional misses only if it does not exist.
  const about = { "1.0.0": { optionalDependencies: { gone: "1", x: "3", y: "1.0.0" } } }
  const early = await expect("an optional package that is too new", { ...world, a: about }, deps({ a: "1" }), /y 1\.0\.0 was published less than 24 hours ago/)
  report(early.code === 1, "is not left out in silence", early.text)
  await expect("and there it is with --now", { ...world, a: about }, deps({ a: "1" }), "a>1.0.0, a optional gone>-, a optional x>-, a optional y>1.0.0", "lock", "--now")
  const other = serve({ ...world, a: about }), there = project({ "package.json": deps({ a: "1" }) })
  faults.set(other, (rest) => rest === "gone" && "error")
  const { code, text } = await run(there, other, "lock", "--now")
  report(code === 1 && text.includes("gone"), "an optional package that nobody could ask about", text)
}

async function registries() {
  const world = { x: plain("1.0.0"), "@me/x": plain("1.0.0") }, id = serve(world)
  const dir = project({ "package.json": deps({ x: "1", "@me/x": "1" }), ".npmrc": `@me:registry=https://private.invalid/npm/\n//private.invalid/:_authToken=secret\n` })
  const { code, text } = await run(dir, id, "lock")
  report(code === 1 && text.includes("@me/x comes from private.invalid, which is not allowed"), "a scope with its own registry is never asked to another", text)
  report(!asked.some((q) => q.startsWith(id) && q.includes("@me")), "not even its name", asked.filter((q) => q.startsWith(id)).join())
  const plainText = project({ "package.json": deps({ x: "1" }), ".npmrc": "@me:registry=http://localhost/\n" })
  const refused = await run(plainText, id, "lock")
  report(refused.code === 1 && refused.text.includes("not an https address"), "a registry without https", refused.text)
}

// Small projects with many peers, workspaces and loops, always the same for a number.
function random(seed) {
  let state = seed * 2654435761 >>> 0
  const roll = (n) => { state = Math.imul(state ^ state >>> 15, 2246822519) + 1 >>> 0; return (state >>> 8) % n }
  const names = [..."abcdefghijkl"].slice(0, 3 + roll(10)), world = {}
  const range = () => ["*", "^1.0.0", "^2.0.0", "1.0.0", ">=1.0.0", "^1.1.0", "~1.0.0"][roll(7)]
  const some = (chance) => Object.fromEntries(names.filter(() => roll(100) < chance).map((n) => [n, range()]))
  const many = 5 + roll(25), often = 5 + roll(30)
  const about = () => {
    const peerDependencies = some(often), meta = Object.fromEntries(Object.keys(peerDependencies).filter(() => roll(3) === 0).map((n) => [n, { optional: true }]))
    return { dependencies: some(many), peerDependencies, peerDependenciesMeta: meta, ...(roll(4) === 0 && { optionalDependencies: some(10) }) }
  }
  for (const name of names) world[name] = Object.fromEntries(["1.0.0", "1.1.0", "2.0.0"].map((v) => [v, about()]))
  const files = { "package.json": { name: "me", dependencies: some(40), devDependencies: some(10) } }
  if (roll(3) === 0) { files["package.json"].workspaces = ["w/*"]; for (const w of ["one", "two"]) files[`w/${w}/package.json`] = { name: w, dependencies: some(30), peerDependencies: some(10) } }
  return { world, files }
}
async function fuzz(many) {
  let i = Number(process.env.FROM ?? 0), copies = 0, tangled = 0
  await Promise.all(Array.from({ length: os.cpus().length }, async () => {
    while (i < many) {
      const seed = ++i, { world, files } = random(seed), dir = project(files), id = serve(world)
      const { code, text } = await run(dir, id, "lock")
      const circles = text.includes("go round in circles"), wrong = code === 0 ? circles ? "" : wrongPeer(dir) : text
      report(!wrong, `random project ${seed}`, `${wrong}\n   ${dir}`)
      if (code !== 0) continue
      tangled += circles
      copies = Math.max(copies, readLock(read(dir, "pmblood.lock")).packages.size)
      const before = read(dir, "pmblood.lock"), again = await run(dir, id, "lock")
      report(again.code === 0 && read(dir, "pmblood.lock") === before, `random project ${seed} again`, `another lockfile: ${dir}`)
      if (seed % 5) continue
      const { code: installed, text: said } = await run(dir, id, "ci")
      report(installed === 0, `random project ${seed} installs`, said)
    }
  }))
  console.log(`${many} random projects, the largest with ${copies} packages; ${tangled} with peers in circles`)
}

async function main() {
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "key.pem", "-out", "cert.pem", "-days", "2", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost"], { cwd: work, stdio: "ignore" })
  const server = https.createServer({ key: read(work, "key.pem"), cert: read(work, "cert.pem") }, reply)
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  host = `localhost:${server.address().port}`
  if (!process.env.FROM) {
    await Promise.all([choices(), peers(), overrides(), workspaces(), waiting(), registries(), broken()])
    await changes()
  }
  await fuzz(Number(process.argv[2] ?? 100))
  server.closeAllConnections(); server.close()
  console.log(failures ? `${failures} of ${tests} failed; see ${work}` : `ok ${tests}`)
  if (!failures) fs.rmSync(work, { recursive: true })
  process.exit(failures ? 1 : 0)
}
main()
