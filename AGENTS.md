# Notes for AI coding agents

pewpew is a public repo, written mostly by AI agents under human direction. Read this before changing it.

## Hard rules

- **No private data in the repo.** That means no real IPs, hostnames, MACs, locations, account IDs, paths under a user's home, or captures. For examples, use documentation ranges (`192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24`, `2001:db8::/32`) or well-known public services.
- **Secrets come only from environment variables:** `PEWPEW_AUTH`, `PEWPEW_MIKROTIK_PASSWORD`, `SHODAN_API_KEY`, `PEERINGDB_API_KEY`. Never take them as flags, write them to files or log them.
- **`hints.json` (shipped in pewpath, not here) holds generic, public facts only:** CDN edge ASNs, naming schemes, single-site networks. Its `prefix` section stays empty (pewpath's tests enforce this). User-specific corrections go in a separate file passed with `--hints`, outside the repo.
- **Don't bundle third-party datasets.** TeleGeography cable data is CC BY-NC-SA: it is fetched at runtime, cached, and shown with attribution. The same goes for MaxMind databases, cloud IP ranges and PeeringDB.
- **Screenshots and demos come from `--demo`.** It runs against a made-up world ([docs/demo.md](docs/demo.md)): documentation-range addresses, `example.*` names, home in downtown Toronto, a fake LAN, and lookups, traces and pings answered from that world with no network and no CDN PoP probe, so nothing reveals where it runs. Pin another home by URL if a shot needs one (for example `?lat=37.77&lon=-122.42`, San Francisco). Keep real addresses and names out of the demo world. Check every image for real hostnames, LAN addresses or locations before committing it.
- **Stdlib plus pewpath on the server.** The only runtime dependency is [pewpath](https://github.com/worldwise001/pewpath) (itself stdlib only); add no others. The frontend is plain JS with d3, topojson and the basemaps in `pewpew/static/vendor/` (jsDelivr only with `--cdn`). Those files are not in git: `scripts/fetch_vendor.py` downloads and verifies them, and wheels carry them. There is no build step.
- **Commits stay small and focused**: one concern per commit, not a pile of unrelated changes.

## Layout

| File | Role |
|---|---|
| `server.py` (top level) | shim for `python3 server.py`; the code lives in the `pewpew/` package |
| `pewpew/server.py`, `cli.py`, `state.py` | entry point and wiring, the flags, and `State` (hosts, links, geo refinement, `geo_worker`) |
| `pewpew/api/`, `geoip/`, `lookup/`, `trace/`, `packets/`, `reference/` | the rest, grouped by responsibility (table in docs/development.md, "Python code layout"); a new subpackage must be listed in `packages` in `pyproject.toml` |
| `pewpew/packets/demo.py`, `pewpew/packets/demoworld.py` | the demo: traffic generator and `DemoLookups`, and the made-up world they draw on |
| `pewpew/packets/netaddr.py` | address classification (`is_public`); documentation ranges count as public only in the demo |
| `pewpew/geoip/geo.py` | built-in MaxMind reader; `Geo.lookup` priority: hint prefix > cloud CDN > cloud region > anycast > GeoIP |
| `pewpew/geoip/cloud.py` | cloud provider IP-range parsers and longest-prefix lookup; `hint_ranges` turns `Hints.prefixes` into a table |
| `pewpew/reference/pops.py` | which Cloudflare/Fastly/CloudFront PoP serves this machine |
| `pewpew/reference/infra.py` | submarine cables, IXPs and facilities for the overlay |
| `pewpew/lookup/lookups.py` | rDNS, Team Cymru, RDAP, PeeringDB, RIPEstat, traceroute, Shodan |
| `pewpew/reference/mikrotik.py` | RouterOS REST topology poller (**untested on hardware**) |
| `pewpew/store.py` | SQLite cache and the per-minute history rollup |
| `pewpew/static/` | `js/*.js` (map, globe, LAN graph; one file per area, see docs/static-files.md), `lib-*.js` (pure helpers, one file per area; `lib.js` loads them for Node), `css/*.css`, `hits.js` (hits page) |

Hostname/hop location inference (gazetteer, `hints.json`, `place`, `place_path`, `annotate_shared_ixs`) lives in the separate [pewpath](https://github.com/worldwise001/pewpath) library, which is stateless: pewpew builds one `Hints` at startup (`pewpath.load(--hints files)`) and passes `hints=` explicitly. Fix gazetteer or generic-hint problems in pewpath, not here.

Inside the package, modules import each other relatively (`from . import cloud`); tests use `from pewpew import ...`.

## Placement

Getting locations right is most of the subtle work; see [docs/locations.md](docs/locations.md). Principles:

- Never draw a country-only location as if it were precise. Such hosts stay hidden until the user asks for unplaced hosts.
- Prefer authoritative sources: a provider's own published ranges beat GeoIP, and GeoIP beats guesses.
- Whenever a dot's position changes, its `loc_src` must say why, because the UI shows it.

## Checks

```bash
python3 -m unittest discover -s tests -t .
ruff check .
node --check pewpew/static/*.js pewpew/static/js/*.js
node --test    # frontend unit tests in tests/js (node:test, no dependencies)
uvx semgrep@1.188.0 scan --config p/python --config p/javascript --config p/github-actions --metrics=off --error
```

Pure frontend helpers live in `pewpew/static/lib-*.js` (loaded by the page before `js/*.js`); `tests/js` reads them through `pewpew/static/lib.js`. Keep new testable logic in the `lib-*.js` file for its area.

Tests are offline: stub network calls the way `tests/test_infra.py` and `tests/test_pops.py` do. CI enforces a coverage floor; see `pyproject.toml`. Every workflow `uses:` stays pinned to a full commit SHA with a `# vX` comment (Dependabot updates them).

## Untested areas

- The MikroTik REST topology poller. It is written from RouterOS documentation and tested only with synthetic data.
- Platforms other than macOS and Linux.

## Be gentle with free APIs

PeeringDB, RDAP, RIPEstat, Team Cymru and the cloud range lists are free services. Cache in SQLite with long TTLs, batch where possible, send every PeeringDB call through `lookups.PeeringDB` (spacing plus 429 backoff), and never fetch in a loop while testing: stub the network instead.

## Memory

pewpew is meant to run for weeks on a small VM, often with a tab left open just as long. Keep every in-memory structure bounded: hosts and flows are pruned (server after 30-40 min idle, browser after 60), caches are capped, and live tshark runs with `-M` so its session state resets. In the browser, never project static geometry every frame: cache it (see `globeBaseLayer`).
