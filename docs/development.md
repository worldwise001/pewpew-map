# Development

```bash
# pewpath is not on PyPI yet: install it from a local checkout next to this one
pip install -e ../pewpath
python3 -m unittest discover -s tests -t .          # no network needed
pip install coverage ruff
coverage run -m unittest discover -s tests -t . && coverage report
ruff check .
node --check pewpew/static/*.js
node --test                                         # frontend unit tests (tests/js, Node >= 18, no npm)
```

Frontend logic that can be pure (marker scale, device labels, panel back-stack, ...) lives in `pewpew/static/lib.js`, loaded by `index.html` before `app.js` and `require`d by the tests.

CI ([.github/workflows/ci.yml](../.github/workflows/ci.yml)) runs:

- ruff
- [Semgrep](https://semgrep.dev/) Community Edition ([semgrep.yml](../.github/workflows/semgrep.yml): `p/python`, `p/javascript`, `p/github-actions`; no account needed; also runs weekly). Locally: `uvx semgrep@1.188.0 scan --config p/python --config p/javascript --config p/github-actions --metrics=off --error`
- a syntax check of the frontend JS and `node --test`
- the tests on Python 3.10–3.13 (Linux) and 3.13 (macOS)
- a coverage gate

Notes for AI coding agents: [AGENTS.md](../AGENTS.md).
