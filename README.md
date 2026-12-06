# pewpew

[![ci](https://github.com/worldwise001/pewpew-map/actions/workflows/ci.yml/badge.svg)](https://github.com/worldwise001/pewpew-map/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A live "pew pew" map of your network: every packet or flow is drawn as a shot flying between your home and where it went, on a 3D globe, a flat world map, or a graph of your LAN.

> [!WARNING]
> **Experimental, and written almost entirely by an AI (Claude) under human direction.** It has unit tests and has been run against real traffic (tshark capture), but it hasn't had a careful human review. **The MikroTik options (IPFIX/NetFlow from Traffic Flow, the TZSP stream, the REST topology poller) haven't been tested on real hardware yet.** Read the code before pointing it at anything you care about, and don't expose it to the internet.

![Globe view with demo traffic](docs/img/globe.jpg)

<table><tr>
<td><img src="docs/img/flat.jpg" alt="Flat map with undersea cables"></td>
<td><img src="docs/img/home.jpg" alt="Home LAN graph"></td>
<td><img src="docs/img/hits.png" alt="Hits page"></td>
</tr><tr><td>flat map with undersea cables</td><td>home LAN</td><td>hits page</td></tr></table>

<sub>Screenshots use `--demo` traffic.</sub>

## Quick start

Needs Python 3.10+; the only dependency is [pewpath](https://github.com/worldwise001/pewpath) (stdlib only), which pip installs for you. Live capture also needs `tshark` (Wireshark).

```bash
git clone https://github.com/worldwise001/pewpew-map && cd pewpew-map
python3 server.py --demo                      # made-up traffic, to look around
open http://127.0.0.1:8765
```

Or install it as a `pewpew` command (`pipx install pewpew-map`, or `pip install .` from a checkout) and run `pewpew --demo`. From a checkout, `python3 server.py` and `python3 -m pewpew` are the same thing.

Real traffic:

```bash
python3 server.py -i en0                      # live capture (needs tshark + capture rights)
python3 server.py --source pcap -r trace.pcapng --speed 4
python3 server.py --source flow --listen-port 2055 --allow-exporter 192.0.2.1   # NetFlow v5/v9 or IPFIX
python3 server.py --source tzsp               # MikroTik /tool sniffer stream (untested)
python3 server.py --mmdb GeoLite2-City.mmdb --mmdb GeoLite2-ASN.mmdb            # place hosts on the map
```

Stop it with **Ctrl-C**. `python3 server.py --help` lists every flag; see [docs/configuration.md](docs/configuration.md).

## Sources

**Traffic** (pick one with `--source`):

| Source | Reads | Needs |
|---|---|---|
| `tshark` (default) | live capture on `-i IFACE`; a mirror/SPAN port sees the whole LAN | tshark |
| `pcap` | a capture file, replayed | tshark |
| `flow` | NetFlow v5/v9 and IPFIX over UDP | nothing |
| `tzsp` | MikroTik sniffer stream on UDP 37008 | tshark |
| `demo` | synthetic traffic | nothing |

**Context** (all optional; `--offline` turns off everything that goes out):

| What | From |
|---|---|
| city, country, ASN | MaxMind GeoLite2 `.mmdb` files, read locally |
| names | reverse DNS, DHCP leases, mDNS, MikroTik neighbours |
| network owner, peering | Team Cymru, RDAP, PeeringDB, RIPEstat |
| cloud regions | AWS, Google Cloud, Oracle, DigitalOcean and Linode published IP ranges |
| your CDN PoP | Cloudflare, Fastly and CloudFront response headers |
| cables, IXPs, facilities | TeleGeography Submarine Cable Map, PeeringDB |
| open ports (opt-in) | Shodan InternetDB or API |

Details and what leaves your machine: [docs/privacy.md](docs/privacy.md).

## Features

**Views**

- **Internet**: a 3D globe or flat map.
  - Each remote host is a dot. Shots fly from home to it, following the real **traceroute path** when one is known.
  - Each traceroute hop is a clickable ◆ showing its routers, ASNs, RTTs and the hosts routed through it.
- **Home**: a force-directed graph of LAN devices.
  - With MikroTik switches configured, packets hop **device → switch → switch → router**.
  - Multicast and broadcast **fan out** to every member rather than flying to a group address.
  - Devices are labelled by **hostname** (DHCP leases, mDNS, MNDP/LLDP, reverse DNS), not by MAC vendor.
- **Hits page** (`/hits`): what was hit over a window from 15 minutes to 7 days.
  - Group by host, ASN, country, device, service or pair, and filter by direction.
  - The history is a SQLite rollup per minute.
- **Click anything** for a live detail panel:
  - names, location and how it was worked out
  - ASN, network owner (RDAP) and BGP neighbours/peering (PeeringDB, RIPEstat)
  - a live traceroute with IX and AS-relationship tags
  - optional Shodan, plus ports, protocols, peers and recent packets

**Colour by** (`c` cycles through these)

- application (TLS, QUIC, HTTP, DNS, SSH, …)
- transport (TCP, UDP, ICMP, …)
- encryption (encrypted, plaintext, control)
- errors (resets, ICMP unreachable, DNS failures, retransmissions)
- direction (out, in, **scan**, LAN, transit)
- unicast, multicast or broadcast

**Homelab inbound mode**

- Mark your public IPs (or DNAT targets) with `--watch 203.0.113.7=web-vm`.
- Press `i` to show only remote-initiated traffic.
- Unanswered SYNs show as **scans**.
- With MikroTik IPFIX NAT fields, the panel shows which internal host a DNAT'd flow was forwarded to.

**Locations that don't lie (much)**: GeoIP often only knows the country, which puts US addresses on a dot in Kansas. pewpew prefers cloud-region ranges, CDN PoPs, naming schemes in reverse DNS, traceroutes and a shared [hints.json](https://github.com/worldwise001/pewpath/blob/main/pewpath/hints.json) (shipped in pewpath), and hides hosts it can only place by country. Every dot says how it was placed. See [docs/locations.md](docs/locations.md).

**Other features**

- **Grafana**: a Prometheus `/metrics` endpoint plus an embeddable view (`?embed=1`); see [contrib/grafana](contrib/grafana).
- **Fade idle dots**: dots that haven't been hit recently fade out. Toggle `◐ Fade idle` / `● Keep bright`, or press `d`.
- **Internet infrastructure** (off by default; turn on with `≋ Infra` or `n`):
  - submarine cables, lit up while they carry your traffic
  - internet exchanges (amber rings, sized by member count) and the busiest interconnection facilities (purple squares); click one for details and its PeeringDB page
  - long ocean crossings are routed along the most plausible undersea cable instead of a straight line. This is a guess for fun: pewpew can't see which cable a packet actually took.
- **Hub cities**: major interconnection and cloud hubs (Ashburn, Frankfurt, Singapore, …) are marked with faint diamonds, so a dot near one reads at a glance.
- **Many hosts, one place**: hosts at the same spot share one dot labelled `+N`; click it to list every destination there.
- **Where did this dot come from?** Labels carry a short tag (`PoP`, `cloud`, `rDNS`, `trace`, `GeoIP`, …), and the tooltip says how each host or hop was located.

## To do

- **Which switch port and access point each device is on.** Today this comes only from MikroTik switches over REST, which hasn't been tested on hardware. Possible sources:
  - [ ] MikroTik Wi-Fi client list: device → AP and radio, with signal (fits the existing poller)
  - [ ] LLDP/CDP announcements already in the capture: the switch and port of the capturing machine
  - [ ] SNMP on managed switches: device → port and switch-to-switch links on most vendors
  - [ ] Wi-Fi controller APIs (UniFi, Omada, OpenWrt): device → AP, band and signal

## Docs

- [Configuration](docs/configuration.md): sources, GeoIP, flags, keys, home location
- [How hosts are placed](docs/locations.md) and the hints file
- [MikroTik](docs/mikrotik.md): IPFIX, TZSP and REST setup (untested)
- [Grafana](docs/grafana.md)
- [Privacy and security](docs/privacy.md)
- [Development](docs/development.md) and [notes for AI agents](AGENTS.md)

## License

[MIT](LICENSE)
