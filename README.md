# pewpew

[![ci](https://github.com/worldwise001/pewpew-map/actions/workflows/ci.yml/badge.svg)](https://github.com/worldwise001/pewpew-map/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/worldwise001/pewpew-map/blob/main/LICENSE)

A live "pew pew" map of your network. Every packet or flow is drawn as a shot flying between your home and where it went.

> [!WARNING]
> **Experimental, and written almost entirely by an AI (Claude) under human direction.** It has unit tests and has been run against real traffic (tshark capture), but it hasn't had a careful human review. **The MikroTik options (IPFIX/NetFlow from Traffic Flow, the TZSP stream, the REST topology poller) haven't been tested on real hardware yet.** Read the code before pointing it at anything you care about, and don't expose it to the internet.

![Globe view with demo traffic](https://raw.githubusercontent.com/worldwise001/pewpew-map/main/docs/img/globe.jpg)

It has three views:

- **Internet**: remote hosts on a 3D globe or a flat world map, with shots following the traceroute path when one is known.
- **Home**: a graph of the devices on your LAN.
- **Hits**: what was hit over a window from 15 minutes to 7 days.

<table><tr>
<td><img src="https://raw.githubusercontent.com/worldwise001/pewpew-map/main/docs/img/flat.jpg" alt="Flat map with undersea cables"></td>
<td><img src="https://raw.githubusercontent.com/worldwise001/pewpew-map/main/docs/img/home.jpg" alt="Home LAN graph"></td>
<td><img src="https://raw.githubusercontent.com/worldwise001/pewpew-map/main/docs/img/hits.png" alt="Hits page"></td>
</tr><tr><td>flat map with undersea cables</td><td>home LAN</td><td>hits page</td></tr></table>

<sub>Screenshots use `--demo` traffic.</sub>

## Install

```bash
uv tool install pewpew-map    # with uv
pipx install pewpew-map       # or with pipx
pip install pewpew-map        # or into the current environment
```

Or run it from a clone:

```bash
git clone https://github.com/worldwise001/pewpew-map && cd pewpew-map
uv run pewpew-map --demo                                             # with uv, nothing to install
python3 -m venv .venv && . .venv/bin/activate && pip install . && pewpew-map --demo   # with pip
```

Python 3.10 or later. [uv](https://docs.astral.sh/uv/) fetches one if you don't have it.

## Quick start

Start with made-up traffic to look around:

```bash
pewpew-map --demo
```

Then open <http://127.0.0.1:8765>. Stop it with **Ctrl-C**.

To watch your own traffic, install `tshark` (part of Wireshark) and run:

```bash
pewpew
```

This captures on the interface that holds your default route, and needs capture rights. Pick another interface with `-i`, for example `pewpew-map -i en0`.

To place remote hosts on the map, download the free MaxMind GeoLite2 City and ASN databases and pass them in:

```bash
pewpew-map --mmdb GeoLite2-City.mmdb --mmdb GeoLite2-ASN.mmdb
```

pewpew can also replay a pcap file or receive NetFlow/IPFIX from a router. See [Running pewpew](https://github.com/worldwise001/pewpew-map/blob/main/docs/usage.md).

## Docs

- [Running pewpew](https://github.com/worldwise001/pewpew-map/blob/main/docs/usage.md): install options, traffic sources, optional lookups
- [Features](https://github.com/worldwise001/pewpew-map/blob/main/docs/features.md): views, colour modes, homelab inbound mode, infrastructure overlay
- [Configuration](https://github.com/worldwise001/pewpew-map/blob/main/docs/configuration.md): GeoIP, flags, keys, home location
- [How hosts are placed](https://github.com/worldwise001/pewpew-map/blob/main/docs/locations.md) and the hints file
- [MikroTik](https://github.com/worldwise001/pewpew-map/blob/main/docs/mikrotik.md): IPFIX, TZSP and REST setup (untested)
- [Grafana](https://github.com/worldwise001/pewpew-map/blob/main/docs/grafana.md): Prometheus metrics and an embeddable view
- [Privacy and security](https://github.com/worldwise001/pewpew-map/blob/main/docs/privacy.md): what is stored and what leaves your machine
- [To do](https://github.com/worldwise001/pewpew-map/blob/main/docs/roadmap.md)
- [Development](https://github.com/worldwise001/pewpew-map/blob/main/docs/development.md) and [notes for AI agents](https://github.com/worldwise001/pewpew-map/blob/main/AGENTS.md)

## License

[MIT](https://github.com/worldwise001/pewpew-map/blob/main/LICENSE)
