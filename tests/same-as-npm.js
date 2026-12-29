// Usage: node same-as-npm.js NPM_PROJECT PMBLOOD_PROJECT
// Walks both projects from their package.json, as Node would. Every package must find the same
// version of everything it declares and have the same files, byte for byte, in both.
const fs = require("fs"), path = require("path");
const [npm, ours] = process.argv.slice(2).map((dir) => fs.realpathSync(dir));
const read = (dir) => JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
const problems = [];

// Where Node finds `name` from the folder `dir`, or undefined.
function find(dir, name) {
  for (;;) {
    if (path.basename(dir) !== "node_modules") {
      const found = path.join(dir, "node_modules", name);
      if (fs.existsSync(path.join(found, "package.json"))) return fs.realpathSync(found);
    }
    const above = path.dirname(dir);
    if (above === dir) return undefined;
    dir = above;
  }
}

// Every file of a package with its size and whether it can run. The node_modules inside belong to
// the packages there, unless they came in the tarball, and those are walked too.
function files(root) {
  const out = new Map();
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== "node_modules" || dir !== "") walk(file); }
      // npm renames .gitignore to .npmignore.
      else if (entry.isFile() && entry.name !== ".gitignore" && entry.name !== ".npmignore") out.set(file, fs.statSync(path.join(root, file)));
    }
  };
  walk("");
  return out;
}

function compare(a, b, label) {
  const left = files(a), right = files(b);
  for (const [file, stat] of left) {
    const other = right.get(file);
    if (!other) problems.push(`${label}: only npm has ${file}`);
    else if (stat.mode !== other.mode) problems.push(`${label}: ${file} has other permissions`);
    else if (stat.size !== other.size || !fs.readFileSync(path.join(a, file)).equals(fs.readFileSync(path.join(b, file)))) problems.push(`${label}: ${file} differs`);
  }
  for (const file of right.keys()) if (!left.has(file)) problems.push(`${label}: only pmblood has ${file}`);
  return left.size;
}

const seen = new Set(), compared = new Set();
let uses = 0, bytes = 0;
const queue = [[npm, ours, true]];
const locked = JSON.parse(fs.readFileSync(path.join(npm, "package-lock.json"), "utf8"));
const workspaces = Object.keys(locked.packages).filter((dir) => dir !== "" && !dir.includes("node_modules"));
for (const dir of workspaces) queue.push([path.join(npm, dir), path.join(ours, dir), true]);
while (queue.length > 0) {
  const [a, b, project] = queue.pop();
  if (seen.has(a + "\n" + b)) continue;
  seen.add(a + "\n" + b);
  const about = read(a), label = `${about.name}@${about.version}`;
  if (!project && !compared.has(b)) { compared.add(b); bytes += compare(a, b, label); }
  const names = { ...about.dependencies, ...about.optionalDependencies, ...about.peerDependencies, ...about.peerDependenciesMeta, ...(project ? about.devDependencies : {}) };
  for (const name of Object.keys(names)) {
    const left = find(a, name), right = find(b, name);
    if (!left && !right) continue;
    uses += 1;
    // npm also installs builds for musl, which are no use with glibc.
    if (left && !right && /musl/.test(name)) continue;
    if (!left || !right) { problems.push(`${label} finds ${name} only with ${left ? "npm" : "pmblood"}`); continue; }
    const [x, y] = [read(left), read(right)];
    if (x.name !== y.name || x.version !== y.version) { problems.push(`${label} finds ${name}@${x.version} with npm and ${y.name}@${y.version} with pmblood`); continue; }
    queue.push([left, right, workspaces.includes(path.relative(npm, left))]);
  }
}
for (const problem of problems.slice(0, 40)) console.log(problem);
if (problems.length > 0) { console.log(`${problems.length} differences`); process.exit(1); }
console.log(`Same as npm: ${compared.size} packages, ${uses} dependencies and ${bytes} files`);
