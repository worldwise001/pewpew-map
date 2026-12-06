# Development

## Set up

```bash
pip install -e .
pip install coverage ruff
```

This installs [pewpath](https://pypi.org/project/pewpath/) from PyPI. To work against a local pewpath checkout instead, run `pip install -e ../pewpath` afterwards.

## Run the tests

```bash
python3 -m unittest discover -s tests -t .          # no network needed
node --test                                         # frontend unit tests (tests/js, Node >= 18, no npm)
```

## Run the other checks

```bash
coverage run -m unittest discover -s tests -t . && coverage report
ruff check .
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
