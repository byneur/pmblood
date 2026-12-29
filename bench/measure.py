#!/usr/bin/env python3
"""Compares pmblood with npm, pnpm and Bun on the project in bench/project.

    python3 bench/measure.py [--rounds N] [--tools pmblood,bun] [new|choose|cold|warm|noop ...]

bun-global and pnpm-global are the same tools with their shared store on, which works like
pmblood's. They have it off by default. pmblood-local puts the packages in the project, as pmblood
does by itself for the tools that need it.

new: only package.json, so the tool chooses the versions too, and nothing downloaded yet. choose: the
same without installing. cold: with a lockfile, nothing downloaded yet. warm: everything in the
cache, no node_modules. noop: nothing to do.

Each round runs every tool once, in a different order, so a slow moment of the network or the disk
does not always hit the same one. Memory is sampled in an extra round, because sampling slows the
tools down. It covers the whole process tree and counts shared pages once. Linux only.
"""
import argparse
import os
import re
import resource
import shutil
import statistics
import subprocess
import sys
import tempfile
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
PROJECT = os.path.join(HERE, "project")
PMBLOOD = os.path.join(HERE, "..", "pmblood")

# command: the install. cache: the variables that move the tool's cache to a folder. convert: how
# the tool turns package-lock.json into its own lockfile, so that all install the same versions.
# new, choose: the commands for a project without a lockfile. settings: a file to write in the project.
TOOLS = {
    "pmblood": dict(
        command=[PMBLOOD, "install"],
        cache=lambda c: {"PMBLOOD_STORE": c},
        convert=[PMBLOOD, "import"],
        new=[PMBLOOD, "install"],
        choose=[PMBLOOD, "lock"],
    ),
    "pmblood-local": dict(
        command=[PMBLOOD, "install", "--local"],
        cache=lambda c: {"PMBLOOD_STORE": c},
        convert=[PMBLOOD, "import"],
    ),
    "bun": dict(
        command=["bun", "install", "--frozen-lockfile", "--ignore-scripts"],
        cache=lambda c: {"BUN_INSTALL_CACHE_DIR": c},
        convert=["bun", "install", "--lockfile-only"],
        new=["bun", "install", "--ignore-scripts"],
        choose=["bun", "install", "--lockfile-only", "--ignore-scripts"],
    ),
    "pnpm": dict(
        command=["pnpm", "install", "--frozen-lockfile", "--ignore-scripts"],
        cache=lambda c: {"XDG_DATA_HOME": c, "XDG_CACHE_HOME": c + "/cache", "XDG_STATE_HOME": c + "/state", "CI": "1"},
        convert=["pnpm", "import"],
        new=["pnpm", "install", "--no-frozen-lockfile", "--ignore-scripts"],
        choose=["pnpm", "install", "--lockfile-only", "--no-frozen-lockfile", "--ignore-scripts"],
    ),
    "bun-global": dict(
        command=["bun", "install", "--frozen-lockfile", "--ignore-scripts", "--linker", "isolated"],
        cache=lambda c: {"BUN_INSTALL_CACHE_DIR": c, "BUN_INSTALL_GLOBAL_STORE": "1"},
        convert=["bun", "install", "--lockfile-only"],
    ),
    "pnpm-global": dict(
        command=["pnpm", "install", "--frozen-lockfile", "--ignore-scripts"],
        # Without CI: pnpm turns its global store off there.
        cache=lambda c: {"XDG_DATA_HOME": c, "XDG_CACHE_HOME": c + "/cache", "XDG_STATE_HOME": c + "/state", "CI": ""},
        convert=["pnpm", "import"],
        settings=("pnpm-workspace.yaml", "enableGlobalVirtualStore: true\n"),
    ),
    "npm": dict(
        command=["npm", "ci", "--ignore-scripts", "--no-audit", "--no-fund"],
        cache=lambda c: {"npm_config_cache": c},
        new=["npm", "install", "--ignore-scripts", "--no-audit", "--no-fund"],
        choose=["npm", "install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"],
    ),
}


def memory(pid):
    """MiB used now by a process and everything it started."""
    total, todo = 0, [pid]
    while todo:
        p = todo.pop()
        try:
            for thread in os.listdir(f"/proc/{p}/task"):
                with open(f"/proc/{p}/task/{thread}/children") as f:
                    todo += [int(child) for child in f.read().split()]
            with open(f"/proc/{p}/smaps_rollup") as f:
                total += int(re.search(r"^Pss:\s+(\d+)", f.read(), re.M)[1])
        except (OSError, TypeError):
            pass  # It ended while we looked.
    return total / 1024


def forget(folder, tool):
    """Leaves only package.json and the settings of the tool."""
    keep = {"package.json", tool.get("settings", ("",))[0]}
    for name in os.listdir(folder):
        path = f"{folder}/{name}"
        if name not in keep:
            shutil.rmtree(path) if os.path.isdir(path) else os.remove(path)


def run(command, folder, env, sample=False):
    """Runs a command and returns its wall time and CPU time in ms, and its peak memory in MiB."""
    before, start = resource.getrusage(resource.RUSAGE_CHILDREN), time.perf_counter()
    # A file, not a pipe: a tool must never wait for us to read what it prints.
    with tempfile.TemporaryFile() as output:
        process = subprocess.Popen(command, cwd=folder, env=env, stdout=output, stderr=output)
        peak = [0.0]

        def watch():
            while process.poll() is None:
                peak[0] = max(peak[0], memory(process.pid))
                time.sleep(0.004)

        if sample:
            watcher = threading.Thread(target=watch)
            watcher.start()
            watcher.join()
        process.wait()
        wall, after = time.perf_counter() - start, resource.getrusage(resource.RUSAGE_CHILDREN)
        if process.returncode:
            output.seek(0)
            sys.exit(f"{' '.join(command)} failed:\n{output.read().decode(errors='replace')[-2000:]}")
    cpu = after.ru_utime + after.ru_stime - before.ru_utime - before.ru_stime
    return wall * 1000, cpu * 1000, peak[0]


def disk(*folders):
    """MiB used by some folders together, counting each hard-linked file once."""
    out = subprocess.run(["du", "-sck", *folders], capture_output=True, text=True, check=True).stdout
    return int(out.splitlines()[-1].split()[0]) / 1024


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("cases", nargs="*", default=["cold", "warm", "noop"], help="new, choose, cold, warm or noop")
    parser.add_argument("--rounds", type=int, default=10)
    parser.add_argument("--tools", help="for example pmblood,bun; by default, every one that is installed")
    args = parser.parse_args()
    if set(args.cases) - {"new", "choose", "cold", "warm", "noop"} or args.rounds < 1:
        parser.error("cases are new, choose, cold, warm and noop, and there must be at least one round")
    if not os.path.exists(PMBLOOD):
        sys.exit("Build pmblood first: blood build pmblood.main -o pmblood")
    names = args.tools.split(",") if args.tools else [n for n in TOOLS if shutil.which(TOOLS[n]["command"][0])]
    for name in names:
        if name not in TOOLS or not shutil.which(TOOLS[name]["command"][0]):
            sys.exit(f"{name} is not installed, or this script does not know it")

    # Options from this shell must not favor or slow down a tool.
    clean = {k: v for k, v in os.environ.items() if k not in ("BUN_OPTIONS", "NODE_OPTIONS", "PMBLOOD_STORE", "BLOOD_THREADS")}
    with tempfile.TemporaryDirectory(prefix="pmblood-bench-") as work:
        folder = {n: f"{work}/{n}/app" for n in names}
        cache = {n: f"{work}/{n}/cache" for n in names}
        env = {n: {**clean, **TOOLS[n]["cache"](cache[n])} for n in names}
        for name in names:
            shutil.copytree(PROJECT, folder[name], ignore=shutil.ignore_patterns("node_modules"))
            os.makedirs(cache[name])
            if "settings" in TOOLS[name]:
                with open(f"{folder[name]}/{TOOLS[name]['settings'][0]}", "w") as f:
                    f.write(TOOLS[name]["settings"][1])
            version = subprocess.run([TOOLS[name]["command"][0], "--version"], cwd=work, env=env[name], capture_output=True, text=True)
            print(f"{name} {version.stdout.strip().removeprefix('pmblood ')}", end="  ")
            if "convert" in TOOLS[name]:
                run(TOOLS[name]["convert"], folder[name], env[name])
                os.remove(f"{folder[name]}/package-lock.json")
        print()

        everyone = names
        for case in args.cases:
            # Without a lockfile the tools can choose different versions, so those cases go apart.
            fresh = case in ("new", "choose")
            names = [n for n in everyone if not fresh or case in TOOLS[n]]
            if case in ("warm", "noop"):
                for name in names:
                    run(TOOLS[name]["command"], folder[name], env[name])
            timed, peak = {n: [] for n in names}, {}
            for i in range(args.rounds + 1):
                last = i == args.rounds
                shift = i % len(names)
                for name in names[shift:] + names[:shift]:
                    place = f"{work}/{name}/new" if fresh else folder[name]
                    if fresh:
                        shutil.copytree(folder[name], place, dirs_exist_ok=True, ignore=shutil.ignore_patterns("node_modules"))
                        forget(place, TOOLS[name])
                    elif case != "noop":
                        shutil.rmtree(f"{place}/node_modules", ignore_errors=True)
                    if fresh or case == "cold":
                        shutil.rmtree(cache[name])
                        os.makedirs(cache[name])
                    result = run(TOOLS[name][case if fresh else "command"], place, env[name], sample=last)
                    if last:
                        peak[name] = result[2]
                    else:
                        timed[name].append(result)
            print(f"\n{case}, median of {args.rounds} (fastest-slowest)")
            for name in names:
                wall = [r[0] for r in timed[name]]
                cpu = statistics.median(r[1] for r in timed[name])
                space = disk(f"{work}/{name}/new" if fresh else f"{folder[name]}/node_modules", cache[name])
                print(f"  {name:11} {statistics.median(wall):6.{1 if statistics.median(wall) < 10 else 0}f} ms ({min(wall):.0f}-{max(wall):.0f})"
                      f"  cpu {cpu:6.0f} ms  memory {peak[name]:4.0f} MiB  disk {space:4.0f} MiB")


if __name__ == "__main__":
    main()
