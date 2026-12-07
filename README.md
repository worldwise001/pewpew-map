# pewpew

[![CI](https://github.com/worldwise001/pewpew-map/actions/workflows/ci.yml/badge.svg)](https://github.com/worldwise001/pewpew-map/actions/workflows/ci.yml)
[![Semgrep](https://github.com/worldwise001/pewpew-map/actions/workflows/semgrep.yml/badge.svg)](https://github.com/worldwise001/pewpew-map/actions/workflows/semgrep.yml)
[![PyPI](https://img.shields.io/pypi/v/pewpew-map)](https://pypi.org/project/pewpew-map/)
[![Python](https://img.shields.io/pypi/pyversions/pewpew-map)](https://pypi.org/project/pewpew-map/)
[![License: MIT](https://img.shields.io/github/license/worldwise001/pewpew-map)](https://github.com/worldwise001/pewpew-map/blob/main/LICENSE)

A live "pew pew" map of your network. pewpew draws every packet as a shot flying between your home and the host at the other end.

> [!WARNING]
> **Experimental, and written almost entirely by an AI (Claude) under human direction.** It has unit tests and has run against real traffic (tshark capture), but no human has reviewed it carefully. **Nobody has tested the MikroTik topology poller on real hardware yet.** Read the code before you point it at anything you care about, and don't expose it to the internet.

![Globe view with demo traffic](https://raw.githubusercontent.com/worldwise001/pewpew-map/main/docs/img/globe.jpg)

It has three views, a trace tool and a history page:

- **Internet**: remote hosts on a 3D globe or a flat world map. Saved traceroutes stay drawn as faint routes, and shots travel along them once a host's route is known.
- **Home**: a graph of the devices on your LAN, and the way out through your ISP.
- **This machine**: numbers and charts for this computer, with no map.
- **Trace**: a traceroute to a host or address you type, drawn hop by hop on a globe.
- **Hits**: what was hit over a window from 15 minutes to 7 days.

<table><tr>
<td><img src="https://raw.githubusercontent.com/worldwise001/pewpew-map/main/docs/img/flat.jpg" alt="Flat map"></td>
<td><img src="https://raw.githubusercontent.com/worldwise001/pewpew-map/main/docs/img/home.jpg" alt="Home LAN graph"></td>
<td><img src="https://raw.githubusercontent.com/worldwise001/pewpew-map/main/docs/img/hits.png" alt="Hits page"></td>
</tr><tr><td>flat map</td><td>home LAN</td><td>hits page</td></tr></table>

<sub>Screenshots use `--demo` traffic.</sub>

## Quick start

```bash
uv tool install pewpew-map    # or: pipx install pewpew-map, pip install pewpew-map
pewpew-map --demo
```

Open <http://127.0.0.1:8765> to look around with made-up traffic. The page loads nothing from the internet (d3 and the maps are bundled), so this works offline. Stop it with **Ctrl-C**. pewpew needs Python 3.10 or later; [uv](https://docs.astral.sh/uv/) fetches one if you don't have it.

From a clone, `uv run` does the setup:

```bash
git clone https://github.com/worldwise001/pewpew-map && cd pewpew-map
uv run python scripts/fetch_vendor.py   # d3 and the maps are not in git; pip and uv installs already have them
uv run pewpew-map --demo
```

## Install tshark

To watch your own traffic, pewpew-map needs `tshark`, the command-line part of Wireshark. Live capture and pcap replay (`-r`) both use it. Only `--demo` runs without it.

| System | Install | Capture without root |
|---|---|---|
| macOS (Homebrew) | `brew install --cask wireshark-app` | included: the cask installs ChmodBPF |
| macOS, no app | `brew install wireshark`, then `brew install --cask wireshark-chmodbpf` | the second command |
| Debian, Ubuntu | `sudo apt install tshark` | `sudo dpkg-reconfigure wireshark-common` (answer yes), then `sudo usermod -aG wireshark $USER` |
| Fedora | `sudo dnf install wireshark-cli` | `sudo usermod -aG wireshark $USER` |
| Arch | `sudo pacman -S wireshark-cli` | `sudo usermod -aG wireshark $USER` |

Log out and in again after a `usermod`. Then check that tshark can see your interfaces without `sudo`:

```bash
tshark -D
```

Then run `pewpew-map`. It captures on the interface that holds your default route. Pick another with `-i`, for example `pewpew-map -i en0`. pewpew-map runs on macOS and Linux; Windows is not supported.

## Get GeoIP data

pewpew-map places remote hosts with a GeoIP database, and none is bundled. Without one most hosts stay off the map. The free [DB-IP City Lite](https://db-ip.com/db/download/ip-to-city-lite) file needs no account:

```bash
mkdir -p ~/.local/share/pewpew/geoip && cd ~/.local/share/pewpew/geoip
```

```bash
curl -fLO "https://download.db-ip.com/free/dbip-city-lite-$(date +%Y-%m).mmdb.gz" && gunzip dbip-city-lite-*.mmdb.gz
```

That is about 60 MB to download and 125 MB on disk. pewpew-map always looks in `~/.local/share/pewpew/geoip`, so start it as before and check the `geo:` line it prints:

```
geo:     DBIP-City-Lite (/home/you/.local/share/pewpew/geoip/dbip-city-lite-2026-12.mmdb; built 2026-12-01, 6 days ago; sets the place)
```

`geo:     none` means it found nothing.

- **A 404 from curl.** DB-IP publishes one file a month. In the first days of a month, put last month in the name (for example `dbip-city-lite-2026-11.mmdb.gz`).
- **Each month.** Run the two commands again. pewpew-map loads only the newest `dbip-city-lite-*.mmdb`, so you can delete the older ones.
- **In a git clone.** `uv run python scripts/fetch_geoip.py` does the same download and checks the file.
- **Licence.** DB-IP City Lite is CC BY 4.0. If you publish a map or screenshot made with it, credit [IP Geolocation by DB-IP](https://db-ip.com).

MaxMind GeoLite2 (free account) is the database pewpew-map is tested against, and its ASN file adds the network owner. Put `GeoLite2-City.mmdb` and `GeoLite2-ASN.mmdb` in the same folder, or pass a file from anywhere:

```bash
pewpew-map --mmdb /path/to/GeoLite2-City.mmdb --mmdb /path/to/GeoLite2-ASN.mmdb
```

[GeoIP databases](https://github.com/worldwise001/pewpew-map/blob/main/docs/geoip.md) has the other sources, the other folders pewpew-map searches, and how several databases combine.

pewpew-map can also replay a pcap file. See [Running pewpew](https://github.com/worldwise001/pewpew-map/blob/main/docs/usage.md).

## Docs

Guides, to get something done:

- [Running pewpew](https://github.com/worldwise001/pewpew-map/blob/main/docs/usage.md): install, start, pick a traffic source, place hosts on the map
- [The demo](https://github.com/worldwise001/pewpew-map/blob/main/docs/demo.md): what `--demo` shows, and what it never touches
- [GeoIP databases](https://github.com/worldwise001/pewpew-map/blob/main/docs/geoip.md): where to download one, which folder to put it in, how to check it worked
- [MikroTik](https://github.com/worldwise001/pewpew-map/blob/main/docs/mikrotik.md): mirror port and REST topology setup (untested)
- [Grafana](https://github.com/worldwise001/pewpew-map/blob/main/docs/grafana.md): Prometheus metrics and an embeddable view

Reference, to look something up:

- [Configuration](https://github.com/worldwise001/pewpew-map/blob/main/docs/configuration.md): flags, environment variables, keys, home location
- [Keyboard shortcuts](https://github.com/worldwise001/pewpew-map/blob/main/docs/keyboard-shortcuts.md): every key, and the settings page they drive
- [Provider datacenters](https://github.com/worldwise001/pewpew-map/blob/main/docs/providers.md): the provider facility list, `/api/providers`, and the facts and badges shown for an address

Background, to understand what you see:

- [Features](https://github.com/worldwise001/pewpew-map/blob/main/docs/features.md): views, panels and badges, likely app, colour modes, the Trace tool, saved routes and route bundles, homelab inbound mode, the cables and seen-links layers
- [How hosts are placed](https://github.com/worldwise001/pewpew-map/blob/main/docs/locations.md): why a dot is where it is, and the hints file
- [Privacy and security](https://github.com/worldwise001/pewpew-map/blob/main/docs/privacy.md): what is stored and what leaves your machine

Project:

- [To do](https://github.com/worldwise001/pewpew-map/blob/main/docs/roadmap.md)
- [Development](https://github.com/worldwise001/pewpew-map/blob/main/docs/development.md) and [notes for AI agents](https://github.com/worldwise001/pewpew-map/blob/main/AGENTS.md)
- [Frontend files](https://github.com/worldwise001/pewpew-map/blob/main/docs/static-files.md): what each script under `pewpew/static/` owns, and the load order

## License

[MIT](https://github.com/worldwise001/pewpew-map/blob/main/LICENSE). The package bundles d3, topojson-client and world-atlas (ISC) and Natural Earth lakes (public domain); versions and notices are in [vendor/README.md](https://github.com/worldwise001/pewpew-map/blob/main/pewpew/static/vendor/README.md).

[![ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/K3K41KESS8)
