# Development

## Set up

```bash
uv sync
```

The third-party frontend files (d3, topojson-client, the basemaps) are not in git. Fetch them once after cloning, and again after a pin changes:

```bash
uv run python scripts/fetch_vendor.py           # download and verify
uv run python scripts/fetch_vendor.py --check   # verify only; exit 1 if any file is missing or differs
```

`--force` downloads every file again. The script uses only the standard library, checks the npm registry's sha512 and the recorded sha256 of each file, reads only the listed tarball members, and runs nothing it downloads. It also writes the licence texts to `vendor/LICENSES/`. Without the files the server prints a WARNING at start that names this command and `--cdn`, and the page says so instead of drawing an empty map. Nothing falls back to the network silently.

To work against a local pewpath checkout instead, start pewpew with `PEWPATH_DEV=../pewpath` in the environment (for example `PEWPATH_DEV=../pewpath uv run pewpew-map`). pewpew reads it in `pewpew/__init__.py` and puts that folder first on the import path. `uv run --with-editable ../pewpath` does not work, because the project's own environment holds a real `pewpath` folder that Python finds first. At startup pewpew prints which pewpath it runs and warns when that is the published copy next to a checkout ([Running pewpew](usage.md#start-it)).

## Run the tests

```bash
uv run python -m unittest discover -s tests -t .    # no network needed
node --test                                         # frontend unit tests (tests/js, Node >= 18, no npm)
```

## Run the other checks

```bash
uv run --with 'coverage[toml]' coverage run -m unittest discover -s tests -t . && uv run --with 'coverage[toml]' coverage report
uvx ruff check .
for f in pewpew/static/*.js pewpew/static/js/*.js; do node --check "$f"; done
```

Semgrep, with the same rules as CI:

```bash
uvx semgrep@1.188.0 scan --config p/python --config p/javascript --config p/github-actions --metrics=off --error
```

## Python code layout

The `pewpew` package is grouped by responsibility, one level deep. Subpackages import each other with relative imports (`from ..geoip import geo`); a new subpackage must be added to `packages` in `pyproject.toml` or it will be missing from the wheel.

| Package | Holds |
|---|---|
| `pewpew/` (top level) | `server.py` (entry point and wiring), `cli.py` (flags), `state.py` (hosts, links, geo refinement), `store.py` (SQLite cache), `static/` (the frontend) |
| `pewpew/api/` | the HTTP side: `web.py` (handler base, static files), `frontend.py` (vendored file list), `about.py`, and one module per group of endpoints: `live.py`, `hosts.py`, `trace.py`, `places.py`, `meta.py` |
| `pewpew/geoip/` | where an address is: `geo.py` and `mmdb.py` (the MaxMind reader), `cloud.py` (provider ranges), `ipinfo.py`, `ipbackfill.py` |
| `pewpew/lookup/` | on-demand facts about a host: `lookups.py` with `net.py`, `paths.py`, `registry.py` and `trace.py`; `shodan.py`, `probable.py`, `badges.py`, `suggest.py` |
| `pewpew/trace/` | traceroutes: `autotrace.py`, `customtrace.py`, `multitrace.py`, `tcptrace.py`, `sanity.py`, and `replace_saved.py` (re-placing saved hops) |
| `pewpew/packets/` | capture and what is read from it: `capture.py`, `classify.py`, `health.py`, `hopest.py`, `macs.py`, `procs.py`, `ownlookups.py`, `netaddr.py`, and the demo source (`demo.py`, `demoworld.py`) |
| `pewpew/reference/` | slow-changing reference data: `refresh.py` (the scheduler), `infra.py`, `providers.py`, `pops.py`, `mikrotik.py` |

## Frontend code layout

Frontend logic that can be pure lives in the `pewpew/static/lib-*.js` files, one per area: marker scale, device labels, the panel back-stack, badge order, seen-link edges. `index.html` loads them before `js/*.js`. The tests `require` `pewpew/static/lib.js`, a Node loader that evaluates the same files in one scope. The page code is split by area into classic scripts under `pewpew/static/js/` (file map in [static-files.md](static-files.md)).

## Debugging packets in the browser

`pewDebug` in the browser console shows counts of what happened to each event: events received, packets drawn, and each reason one was dropped. `pewDebug.reset()` clears them. For example, `rejected endpoint` counts packets refused for a bad end point, and `drop:fade would end over water` counts packets that would have faded out over open water.

## CI

[ci.yml](../.github/workflows/ci.yml) runs:

- ruff
- a syntax check of the frontend JS and `node --test`
- the tests on Python 3.10–3.13 (Linux) and 3.13 (macOS)
- a coverage gate

[semgrep.yml](../.github/workflows/semgrep.yml) runs [Semgrep](https://semgrep.dev/) Community Edition:

- rule sets `p/python`, `p/javascript` and `p/github-actions`
- no account needed
- on every push to `main` and pull request, and weekly

## The demo's addresses

The demo world uses documentation ranges (`192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24`, `2001:db8::/32`), which Python's `ipaddress` calls non-global. So that the demo's hosts are drawn, looked up and traced like real ones, `pewpew/packets/netaddr.py` `is_public` treats those ranges as public, but only after `netaddr.set_demo(True)`, which the server calls when the source is `demo`. With any other source they stay non-public and real traffic is classified as before. Where a demo address must count as remote, use `netaddr.is_public` rather than `ipaddress` `is_global` (some paths, such as the IPinfo and suggestion code, still use `is_global` on purpose: demo addresses must not reach them). Keep real addresses out of `pewpew/packets/demoworld.py`. What the demo is: [demo.md](demo.md).

## AI coding agents

Notes for AI coding agents: [AGENTS.md](../AGENTS.md).

## Reference data sources

One scheduler, `pewpew/reference/refresh.py`, keeps slow-changing reference data fresh (cables, IXPs, provider datacenters). A source is a name, a `fetch`, a `build` and a TTL:

```python
from . import refresh

def fetch():            # network: return a JSON-able raw payload; raise on any failure
    ...

def build(raw):         # pure: raw payload -> the object the rest of pewpew uses
    ...

SOURCE = refresh.Source("my-source", fetch, build, ttl=refresh.DEFAULT_TTL, version=1,
                        note="who is contacted, for docs")
```

To add a source:

1. Define `SOURCE` in its module.
2. Add it to the list passed to `refresh.Refresher(...)` in `server.py`, only when it should run. It must never run with `--offline`.
3. Read it with `refresher.get("my-source")`.
4. Add a row to `docs/privacy.md` that says what it sends and to whom.

Route PeeringDB calls through `lookups.PeeringDB`, so they share its rate limit.

How the scheduler behaves:


- **Storage.** It stores the raw payload in the SQLite `cache` table (kind `source`, key `name:v<version>`) with its fetch time, and rebuilds the object at startup. A better `build`, or a pewpath upgrade, then reinterprets old data without refetching. Bump `version` only when the raw shape changes; old rows are then ignored.
- **Pace.** It fetches one source per tick, after a random start-up delay. A failure keeps the previous object and backs off exponentially (5 min, doubling to 6 h). It never retries in a loop, and it refuses payloads over 64 MB.
- **Long crawls.** A crawl such as the opt-in `cable-details` source saves its own progress and raises `refresh.Partial(message, delay)` after each chunk. The scheduler shows the message as the status and comes back after `delay` seconds, without counting a failure. Any other exception is a failure.
- **Tests.** Tests never touch the network. Build a `Refresher` with a fake store, clock, rng and sources, then call `tick()` (see `tests/test_refresh.py`). Stub `lookups.PeeringDB.get` for PeeringDB sources.
- **Status.** `/api/info` reports `sources`: name, ttl, fetched_at, age, stale, ok, error, fails, next_due, note. `stale` is true when the stored copy is older than the source's ttl (default `refresh.DEFAULT_TTL`, 7 days). pewpew keeps serving the stale copy while a refresh is pending or failing.

## Vendored frontend files

d3, topojson-client and the basemaps live in `pewpew/static/vendor/` and reach the wheel through package-data, but git ignores them: `scripts/fetch_vendor.py` downloads them (see [Set up](#set-up)). [vendor/README.md](../pewpew/static/vendor/README.md) has the licences, hashes and the update procedure. To change a pin, update `scripts/fetch_vendor.py` and `pewpew/api/frontend.py` (`FILES`, used by `--cdn`) together; `tests/test_vendor.py` checks them against the vendored bytes. Those file checks are skipped on a tree without the files (CI and fresh clones), but the tests still check that `index.html` loads nothing from outside.

Wheels from PyPI contain the files, so pip users need no extra step and the app works offline.

## Releasing

The release workflow fetches the files, runs `fetch_vendor.py --check`, builds, and confirms the wheel contains `static/vendor/world/countries-10m.json`, so a wheel is never published without them. For a manual release, run `uv run python scripts/fetch_vendor.py --check` before `uv build`.
