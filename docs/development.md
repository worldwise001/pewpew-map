# Development

## Set up

```bash
uv sync
```

To work against a local pewpath checkout instead, run `uv pip install -e ../pewpath` afterwards.

## Run the tests

```bash
uv run python -m unittest discover -s tests -t .    # no network needed
node --test                                         # frontend unit tests (tests/js, Node >= 18, no npm)
```

## Run the other checks

```bash
uv run --with 'coverage[toml]' coverage run -m unittest discover -s tests -t . && uv run --with 'coverage[toml]' coverage report
uvx ruff check .
for f in pewpew/static/*.js; do node --check "$f"; done
```

Semgrep, with the same rules as CI:

```bash
uvx semgrep@1.188.0 scan --config p/python --config p/javascript --config p/github-actions --metrics=off --error
```

## Frontend code layout

Frontend logic that can be pure (marker scale, device labels, panel back-stack, ...) lives in `pewpew/static/lib.js`. It is loaded by `index.html` before `app.js` and `require`d by the tests.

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

## AI coding agents

Notes for AI coding agents: [AGENTS.md](../AGENTS.md).

## Reference data sources

Slow-changing reference data (cables, IXPs, provider datacenters) is kept fresh by one scheduler, `pewpew/refresh.py`. A source is four things:

```python
from . import refresh

def fetch():            # network: return a JSON-able raw payload; raise on any failure
    ...

def build(raw):         # pure: raw payload -> the object the rest of pewpew uses
    ...

SOURCE = refresh.Source("my-source", fetch, build, ttl=refresh.DEFAULT_TTL, version=1,
                        note="who is contacted, for docs")
```

To add one: define `SOURCE` in its module, add it to the list passed to `refresh.Refresher(...)` in `server.py` (only when it should run: never with `--offline`, and say in `docs/privacy.md` what it sends), read it with `refresher.get("my-source")`, and add a row to `docs/privacy.md`. Route PeeringDB calls through `lookups.PeeringDB`.

- The raw payload is stored in the SQLite `cache` table (kind `source`, key `name:v<version>`) with its fetch time, and rebuilt at startup, so improving `build` (or upgrading pewpath) reinterprets old data without refetching. Bump `version` only when the raw shape changes; old rows are then ignored.
- One source is fetched per tick, after a random start-up delay. A failure keeps the previous object, backs off exponentially (5 min doubling to 6 h) and never retries in a loop. Payloads over 64 MB are refused.
- A long, polite crawl (the opt-in `cable-details` source) saves its own progress and raises `refresh.Partial(message, delay)` after each chunk: the scheduler shows the message as the status and comes back after `delay` seconds, without counting a failure or backing off. Any other exception is a failure.
- Tests never touch the network: build a `Refresher` with a fake store, a fake clock, a fake rng and fake sources, and call `tick()` (see `tests/test_refresh.py`). Stub `lookups.PeeringDB.get` for PeeringDB sources.
- `/api/info` reports `sources`: name, ttl, fetched_at, age, stale, ok, error, fails, next_due, note. `stale` is true when the stored copy is older than the source's ttl (default `refresh.DEFAULT_TTL`, 7 days); the stale copy keeps being served while a refresh is pending or failing.
