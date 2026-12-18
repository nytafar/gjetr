# Host runtime benchmark

The same host four ways: Node or Bun, from source or as one standalone executable. One client, always on Node,
measures all four. Every host runs `serve --fake` (the real engine, herdr front and session service on the
repo's fixtures; no hc, no codex, no network beyond 127.0.0.1) in its own sandbox: its own config, state, runtime
and cache folders, its own port, local token and paired devices. Linux only (/proc, taskset, ss).

They began the same on exp/host-node-sea and exp/host-bun; host-bun has since added an expected version per mode
(`version` in a mode, checked by parity.ts), for release builds that carry their own version.

## Build the four

    # either worktree, once
    npm ci && git submodule update --init && node packages/plugin/build.mjs
    # Node worktree (exp/host-node-sea)
    node scripts/build-node-sea.mjs                 # → build/gjetr-live-node
    node scripts/build-node-sea.mjs --code-cache    # → build/gjetr-live-node-codecache
    # Bun worktree (exp/host-bun)
    scripts/build-bun-exe.sh                        # → build/gjetr-live-bun
    scripts/build-bun-exe.sh --bytecode             # → build/gjetr-live-bun-bytecode

Copy the executables out of the repo before measuring them, so nothing can reach back into a checkout.

## Config

A JSON file like bench.example.json: the modes, each with the argv before the CLI's own arguments and a port, the
sandbox root, and the CPUs the hosts are pinned to. Give runtimes by their real path, not a version manager's
shim (a shim adds its own start time).

## Run

    taskset -c 8,9,18,19 node bench/host-runtime/parity.ts --config bench.json --out results/parity
    taskset -c 8,9,18,19 node bench/host-runtime/bench.ts --config bench.json --out results/run1 \
        --client-cpus 8,9,18,19 --phases startup,steady,load --startups 30 --cold 10 --rounds 2 --load-secs 60 --clients 16
    node bench/host-runtime/summarize.ts results/run1 > results/run1/summary.md

`--phases` takes any of startup, steady, load. Modes are interleaved (ABCD, BCDA, …) so the machine's drift
spreads over all of them.

- **startup** (`--startups`, the first `--cold` of them with an emptied cache): spawn → first accepted hello
  (`readyMs`; the client retries every 2 ms with the token it wrote ahead), the `endpoint` line, CPU used to
  ready, memory at ready, the workspace snapshot, each fixture session opened cold then warm, one terminal
  attach, and SIGTERM → exit.
- **steady** (`--rounds`): 20 s idle (memory, threads, CPU), then one client, sequential: ping ×2000, ping with
  64 KB ×300 and 700 KB ×60 bodies, term.pending ×2000, session.earlier ×500, warm session opens ×200, terminal
  attach ×30.
- **load** (`--rounds`; after steady when both are given): `--clients` clients in `--procs` processes, each its
  own paired device (the host keeps one link per device and closes the older), closed loop for `--load-secs`.
  Each holds two sessions open and one terminal stream and mixes term.pending, ping, session.earlier and 64 KB
  pings. Throughput (each round shown; a round whose host got under 90 % CPU is marked), latency from a uniform
  sample of 20,000 answers per op and process (counts and max exact), CPU, memory and its drift, and memory 15 s
  after.

Memory: compare RSS (every page touched) and anon (heaps, stacks). PSS and USS are recorded too but move with
whatever else maps the same binary (another process running the same node, bun or executable), so they are not
comparable across modes or runs.

Every record carries the load average. raw.jsonl keeps every sample; the driver refuses a port something already
listens on and kills the hosts it started when it fails.

## Also here

- `stalls.ts --config c.json --mode <name>`: back-to-back term.pending for `--secs`, every answer over `--over` ms
  with its time since start.
- `standalone-proof.sh <executable> <port> <name> serve --fake`: runs an executable under bubblewrap where no
  checkout and no node or bun exist; reach it with
  `node scripts/time-session-open.ts --endpoint 'ws://127.0.0.1:<port>/v1#proof-<name>-local-token-0123456789'`.
