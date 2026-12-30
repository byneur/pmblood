# Changelog

## 0.1.2

- Installs from scratch take about 8% less time and use about 10% less CPU. The store has the files of each package in one folder instead of two, which leaves it with almost half as many files and folders.
- `pmblood rebuild` waits until other installs finish before it runs the scripts.
- It works with the store that you already have. If you go back to 0.1.1 and run its `pmblood prune`, run `pmblood verify` with it too.

## 0.1.1

- Installs from scratch take about 15% less time and use about 18% less CPU. [How it compares now](https://github.com/byneur/pmblood#performance).
- They use more memory than before: 56 MiB instead of 38 in the same project.

## 0.1.0

The first version of pmblood, a dependency manager for npm projects written in Blood.

- Installs 613 packages in 8 ms with everything cached. Bun takes 65 ms, pnpm 202 ms and npm 8 s. [How it was measured](https://github.com/byneur/pmblood#performance).
- Chooses the versions by itself, by npm's rules, and does not need npm.
- Stores each package once for all your projects.
- Never runs install scripts, and waits 24 hours before it accepts a version published just now.

[How to install it](https://github.com/byneur/pmblood#install-pmblood). The executables work on any x64 or arm64 Linux with `curl` 7.75 or later.

It is experimental. It does not support git dependencies, registries with a password or Windows yet, and it is untested on macOS.
