# Changelog

## 0.1.0

The first version of pmblood, a dependency manager for npm projects written in Blood.

- Installs 613 packages in 8 ms with everything cached. Bun takes 79 ms, pnpm 251 ms and npm 8.8 s. [How it was measured](https://github.com/byneur/pmblood#performance).
- Chooses the versions by itself, by npm's rules, and does not need npm.
- Stores each package once for all your projects.
- Never runs install scripts, and waits 24 hours before it accepts a version published just now.

[How to install it](https://github.com/byneur/pmblood#install-pmblood). The executables work on any x64 or arm64 Linux with `curl` 7.75 or later.

It is experimental. It does not support git dependencies, registries with a password or Windows yet, and it is untested on macOS.
