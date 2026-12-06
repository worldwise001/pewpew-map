# Grafana

[contrib/grafana](../contrib/grafana) has a dashboard and a Prometheus scrape config.

## Dashboard panels

- an embedded spinning globe
- hosts, scans per minute and plaintext share
- traffic by direction and by encryption
- inbound traffic by port and by country
- errors by kind

## Globe panel

The globe panel is an iframe. Grafana renders it only with `disable_sanitize_html = true` under `[panels]` in `grafana.ini`.

The iframe URL accepts:

| Parameter | Effect |
|---|---|
| `embed=1` | no chrome |
| `view=globe\|flat\|home` | which view to show |
| `spin=1` | auto-rotate the globe |
| `color=enc\|dir\|…` | colour mode |
| `inbound=1` | inbound only |
| `bg=transparent` | transparent background |
| `routes=0` | don't follow traceroute paths |
| `fade=0` | don't fade idle dots |
| `infra=1`, `infra=0` | cables, IXPs and facilities overlay on or off |
| `backbone=1`, `backbone=0` | observed backbone routes overlay on or off |
| `approx=1`, `approx=0` | show or hide unplaced (country-only) hosts |

Without a parameter, each overlay keeps the choice saved in that browser. To pin the home location in the embed, add `lat` and `lon`: see [Home location](configuration.md#home-location).
