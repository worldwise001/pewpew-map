# Development

```bash
python3 -m unittest discover -s tests -t .          # stdlib only, no network needed
pip install coverage ruff
coverage run -m unittest discover -s tests -t . && coverage report
ruff check .
```

CI ([.github/workflows/ci.yml](../.github/workflows/ci.yml)) runs:

- ruff
- a syntax check of the frontend JS
- the tests on Python 3.10–3.13 (Linux) and 3.13 (macOS)
- a coverage gate

Notes for AI coding agents: [AGENTS.md](../AGENTS.md).
