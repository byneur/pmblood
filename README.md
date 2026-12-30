# pmblood

A dependency manager for npm projects, written in [Blood](https://github.com/anomalyco/blood). It sets up each package once in a shared store, next to its dependencies, and `node_modules` is just a handful of links: installing a project whose packages are already there takes milliseconds and no disk space.

It is experimental: Blood is not stable yet.

## Install pmblood

It is a single file, for any x64 or arm64 Linux with `curl` 7.75 or later. It does not need npm.

```sh
f=pmblood-linux-$(uname -m | sed 's/x86_64/x64/; s/aarch64/arm64/')
curl -fL --remote-name-all "https://github.com/byneur/pmblood/releases/latest/download/{$f,SHA256SUMS}" &&
sha256sum --check --ignore-missing SHA256SUMS &&
install -D "$f" ~/.local/bin/pmblood && rm "$f" SHA256SUMS
```

If your shell cannot find `pmblood` afterwards, add `~/.local/bin` to your `PATH`. GitHub builds the executables from this code, and you can check that with `gh attestation verify ~/.local/bin/pmblood --repo byneur/pmblood`.

To build it yourself, with Blood 0.0.26: `blood build pmblood.main -o pmblood`.

## Usage

```sh
pmblood install              # install what pmblood.lock says; without one, choose the versions and write it
pmblood ci                   # the same, but fail if there is no pmblood.lock
pmblood install --prod       # without development dependencies
pmblood install --force      # again, even over a node_modules that pmblood did not make

pmblood add react            # add and install
pmblood add -D typescript    # only for development
pmblood remove react         # remove it, and what only it needed
pmblood update               # move to newer versions that package.json accepts
pmblood update react         # only this one
pmblood lock                 # choose versions and write pmblood.lock, without installing
pmblood import               # write pmblood.lock again from package-lock.json

pmblood run build            # a script from package.json
pmblood exec tsc --version   # a command from an installed package
pmblood rebuild esbuild      # run the install scripts of a package
pmblood audit                # known vulnerabilities

pmblood verify               # find packages in the store that have changed
pmblood prune                # delete from the store what no project uses
pmblood help                 # all the commands and options
```

In an npm project, just run `pmblood install`: the first time, it writes `pmblood.lock` with the exact versions in `package-lock.json`. You can delete npm's lockfile after that, because pmblood no longer reads it.

The store is in `~/.pmblood/store`; `PMBLOOD_STORE` moves it.

## How it chooses versions

By npm's rules: ranges, tags, `peerDependencies`, `optionalDependencies`, `overrides`, aliases (`npm:`) and workspaces. In 15 real projects, from Angular to Next, every dependency gets a version within its range, and in 7 of them the list is identical to npm's. In the others a few versions differ, also within their range.

- **It respects what is there.** `add` and `remove` leave the other versions alone; `update` is for that.
- **Missing peers are installed**, as npm does. If one does not fit, npm fails, while pmblood warns and goes on.
- **It waits 24 hours:** it does not choose versions published just now, because that is when most hijacked packages are found. `--now` accepts them.
- **Registries:** it reads `registry` and `@scope:registry` from `.npmrc`, but only asks those you allow with `--allow-host`.
- **`engines` does not count:** your version of Node neither picks nor rules out versions.

## What `node_modules` looks like

- **Each package sees only what it declares**, as in pnpm. If your code uses a package that is not in your `package.json`, and it happened to work with npm, it fails here: add it.
- **The packages are outside the project.** If you delete the store, projects stop working until the next `pmblood install`.
- **`--local`** puts them inside, in `node_modules/.packages`. You need it to copy `node_modules` somewhere else, such as a Docker image, and it is slower: see the table below.
- **It turns itself on** if the project asks for `next` 15 or later, `react-native`, `expo` or `metro`, which do not accept files from outside. `--shared` prevents that, for example to build Next with webpack.
- **Projects share files.** If you edit one inside `node_modules`, it changes for all of them; `pmblood verify` detects it. The same goes for tools that write inside a package, such as Prisma if you do not give it an output folder: use `--local`.

Tested with webpack, Vite, Next, Jest, ESLint, Babel, Tailwind, TypeScript, Prettier and Metro.

## Performance

A project with 613 packages ([bench/project](bench/project)), median of 45 installs when cached, 9 from scratch and 7 without a lockfile; 3 of each with npm:

| | pmblood 0.1.1 | Bun 1.5.0 | pnpm 12.31.0 | npm 10.9.9 |
|---|---|---|---|---|
| Cached | 8 ms | 65 ms | 202 ms | 8,027 ms |
| Cached, with a global store | 8 ms | 27 ms | 107 ms | has none |
| Cached, with `--local` | 68 ms | – | – | – |
| Nothing to do | 2 ms | 10 ms | 40 ms | 8,354 ms |
| From scratch | 721 ms | 648 ms | 1,892 ms | 10,148 ms |
| No lockfile, from scratch | 1,651 ms | 968 ms | 2,211 ms | 24,169 ms |
| Only choosing versions | 859 ms | 634 ms | 2,150 ms | 14,430 ms |
| CPU, from scratch | 2,015 ms | 1,693 ms | 4,803 ms | 14,158 ms |
| Memory, cached | 3 MiB | 12 MiB | 145 MiB | 813 MiB |
| Memory, from scratch | 56 MiB | 62 MiB | 499 MiB | 435 MiB |
| Memory, choosing versions | 99 MiB | 163 MiB | 235 MiB | 437 MiB |
| Disk | 480 MiB | 621 MiB | 531 MiB | 765 MiB |

- **Cached** is where the difference is. Bun and pnpm also have a global store like pmblood's, but it is off by default: `BUN_INSTALL_GLOBAL_STORE=1` with `--linker isolated`, and `enableGlobalVirtualStore`.
- **From scratch**, Bun is faster and uses less CPU; pmblood uses less memory.
- **Without a lockfile**, Bun is faster too. That only happens the first time, in a project that has none: from then on, `pmblood.lock` decides.
- **With `--local`**, which Next 15 and React Native need, pmblood is about as fast as Bun, not faster.
- **Disk:** part of the saving comes from leaving out the binaries for musl, which are of no use on a glibc system.

None of them ran install scripts. Results vary from one measurement to the next: on this machine, Bun has taken between 62 and 88 ms when cached, and between 26 and 42 ms with its global store.

These figures come from a single machine, with the published executable: x64 Linux with 4 cores, on 30 December 2026. What 0.1.1 changes is the installs from scratch, so only those four rows were measured again, for pmblood and Bun, with 15 installs, or 9 without a lockfile. To measure on yours, with Python 3.9 or later:

```sh
python3 bench/measure.py --rounds 15 warm noop cold choose new
```

## Security

- **It never runs install scripts.** It tells you which packages have them; if you trust one and it needs them: `pmblood rebuild NAME`.
- **It only downloads from `registry.npmjs.org`**, and each URL must be exactly that of the package and version it claims to be. `--allow-host` allows another server.
- **It requires SHA-512** and checks it before storing or linking anything.
- **Editing only the lockfile gets nothing past it.** What it gives your project must fit your `package.json`, and what it gives each package must fit the `package.json` in that package's own tarball. It can still pick an old version within the range: `pmblood audit` is for that.
- **A repository cannot bring its own `node_modules`:** pmblood only trusts one that it made on this machine.
- **A project cannot alter another project's packages:** the name of each package in the store comes from its contents and those of everything it uses, and pmblood always works it out, without trusting the lockfile.
- **It waits 24 hours** when choosing versions, except with `--now`. It uses the date of the tarball, and if the registry does not give one, it waits too.
- **It refuses tarballs** with paths or links that lead outside their folder, over 1 GiB, or over 2 GiB unpacked.
- **All or nothing:** if the connection breaks, it asks again for what is missing, and if something still fails, the old `node_modules` stays as it was.
- `pmblood verify` looks for files in the store that have changed. It finds accidents, not an attacker who can already write to your home folder.

`curl` does the TLS, because Blood's own is unaudited. The SHA-512 is Blood's.

## What it does not do yet

- npm packages that depend on a folder in your own repository.
- Dependencies from git, folders or URLs, and packages without SHA-512.
- Lockfiles from Yarn, pnpm or Bun, and `pnpm-workspace.yaml`: pmblood ignores them and chooses the versions again.
- Lockfiles from npm 6 or older: delete them, and pmblood chooses the versions again.
- Private registries with a password or a token.
- Windows. macOS is untested.

## Development

```sh
blood check && blood test && blood lint
tests/compare-with-npm.sh   # each package finds the same versions and files as with npm
tests/shared-store.sh       # damages, deletes and moves things, and checks that it recovers
tests/one-copy.sh           # packages that several projects set up in different ways
tests/broken-network.sh     # installs with downloads that break off
node tests/hostile.js       # malicious tarballs, lockfiles and repositories
node tests/choose.js 100    # chooses versions from a made-up registry and in 100 random projects
```

GitHub runs all of this on every change, on x64 and arm64. The "Run workflow" button in [Release](https://github.com/byneur/pmblood/actions/workflows/release.yml) publishes the version.

| File | What it does |
|---|---|
| `main.blood` | Commands and options |
| `lock.blood` | Reads, writes and checks `pmblood.lock` |
| `npm.blood`, `merge.blood` | Reads `package.json`; converts `package-lock.json` |
| `change.blood`, `manifest.blood` | `lock`, `add`, `remove` and `update`; edits `package.json` without touching the rest |
| `resolve.blood`, `peers.blood`, `overrides.blood` | Chooses the versions and who shares a copy |
| `gather.blood`, `registry.blood`, `scan.blood` | Asks the registry ahead of time and reads its answers |
| `semver.blood`, `spec.blood` | Versions and ranges, by npm's rules; what a `package.json` can ask for |
| `graph.blood` | Picks the packages for this machine and names them in the store |
| `install.blood` | The order of an install, and the change of `node_modules` |
| `store.blood` | Downloads, checks, unpacks and sets up the packages |
| `inflate.blood` | Decompresses the large ones |
| `run.blood`, `audit.blood`, `upkeep.blood` | `run`, `exec` and `rebuild`; `audit`; `verify` and `prune` |
| `curl.blood`, `posix.blood` | Downloads; system calls |

## License

[MIT](LICENSE). An independent project, not affiliated with npm or the authors of Blood.
