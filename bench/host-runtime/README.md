# Host runtime benchmark

The same host four ways: Node or Bun, from source or as one standalone executable. One client, always on Node,
measures all four. Every host runs `serve --fake` (the real engine, herdr front and session service on the
repo's fixtures; no hc, no codex, no network beyond 127.0.0.1) in its own sandbox: its own config, state, runtime
and cache folders, its own port and local token. Linux only (/proc, taskset).

## Build the four

    # Node worktree (branch exp/host-node-sea)
    npm ci && git submodule update --init && node packages/plugin/build.mjs
    node scripts/build-node-sea.mjs                 # → build/gjetr-live-node
    # Bun worktree (branch exp/host-bun)
    npm ci && git submodule update --init && node packages/plugin/build.mjs
    node scripts/build-bun-exe.mjs                  # → build/gjetr-live-bun (see that branch)

Copy the executables out of the repo before measuring them, so nothing can reach back into a checkout.

## Config

A JSON file (bench.example.json): the modes, each with the argv before the CLI's own arguments and a port, the
sandbox root, and the CPUs the hosts are pinned to. Give runtimes by their real path, not a version manager's
shim (a shim adds its own start time).

## Run

    taskset -c 8,9,18,19 node bench/host-runtime/parity.ts --config bench.json --out results/parity
    taskset -c 8,9,18,19 node bench/host-runtime/bench.ts --config bench.json --out results/run1 \
        --client-cpus 8,9,18,19 --startups 30 --cold 10 --rounds 2 --load-secs 60 --clients 16
    node bench/host-runtime/summarize.ts results/run1 > results/run1/summary.md

What bench.ts measures, per mode, interleaved (ABCD, BCDA, …) so the machine's drift spreads over all four:

- **startup** (`--startups`, the first `--cold` of them with an emptied cache): spawn → first accepted hello
  (`readyMs`; the client retries every 2 ms with the token it wrote ahead), the `endpoint` line, CPU used to
  ready, PSS at ready, the workspace snapshot, each fixture session opened cold then warm, one terminal attach,
  and SIGTERM → exit.
- **steady** (`--rounds`): 20 s idle (PSS, RSS, threads, CPU), then one client, sequential: ping ×2000, ping with
  64 KB ×300 and 700 KB ×60 bodies, term.pending ×2000, session.earlier ×500, warm session opens ×200, terminal
  attach ×30.
- **load**: `--clients` clients in `--procs` processes, closed loop for `--load-secs`; each holds two sessions
  open and one terminal stream and mixes term.pending, ping, session.earlier and 64 KB pings. Throughput,
  latency, CPU, PSS (mean, max, drift), and PSS 15 s after.

Every record carries the load average. raw.jsonl keeps every latency sample.
