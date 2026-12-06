# Grafana

[contrib/grafana](../contrib/grafana) has a dashboard and a Prometheus scrape config:

- an embedded spinning globe
- hosts, scans per minute and plaintext share
- traffic by direction and by encryption
- inbound traffic by port and by country
- errors by kind

The globe panel is an iframe, which Grafana only renders with `disable_sanitize_html = true` under `[panels]` in `grafana.ini`. The iframe URL accepts:

- `embed=1` (no chrome)
- `view=globe|flat|home`
- `spin=1`
- `color=enc|dir|…`
- `inbound=1`
- `bg=transparent`
- `routes=0`
- `fade=0`
- `infra=0`
