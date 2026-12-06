# pewpew

[![ci](https://github.com/worldwise001/pewpew/actions/workflows/ci.yml/badge.svg)](https://github.com/worldwise001/pewpew/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A live "pew pew" map of your network: every packet or flow is drawn as a shot flying between your home and where it went, on a 3D globe, a flat world map, or a graph of your LAN.

> [!WARNING]
> **Experimental, and written almost entirely by an AI (Claude) under human direction.** It has unit tests and has been run against real traffic, but it hasn't had a careful human review. Some parts haven't been tried on real hardware yet, notably the MikroTik REST topology poller. Read the code before pointing it at anything you care about, and don't expose it to the internet.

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

**Locations that don't lie (much)**

GeoIP often only knows the country, which puts US addresses on a dot in Kansas. When that happens, pewpew tries these in order:

1. the PoP that actually serves you, asked of Cloudflare, Fastly and CloudFront
2. big CDN networks, which are placed near you
3. your own traceroute's last located hop
4. airport, CLLI or city codes in reverse-DNS names (`yto20`, `sttlwa01`, `frankfurt`)
5. the RDAP registrant's address

Anything still only placed by country is drawn as a **hollow dot**. Anycast addresses are recognised as such.

**Other features**

- **Grafana**: a Prometheus `/metrics` endpoint plus an embeddable view (`?embed=1`); see [contrib/grafana](contrib/grafana).
- **Fade idle dots**: dots that haven't been hit recently fade out. Toggle `◐ Fade idle` / `● Keep bright`, or press `d`.

## Run

Needs Python 3.10+ and nothing else: pewpew uses the stdlib only. Live packet capture also needs `tshark` (Wireshark); flow mode doesn't.

```bash
git clone https://github.com/worldwise001/pewpew && cd pewpew
python3 server.py --demo                  # synthetic traffic, to look around
python3 server.py                         # live capture on the default interface (needs tshark + capture rights)
open http://127.0.0.1:8765
```

Stop it with **Ctrl-C** (or `systemctl stop pewpew` if you installed the [systemd unit](contrib/systemd/pewpew.service)).

### Pick a source

| `--source` | What it reads | Needs |
|---|---|---|
| `tshark` (default) | live capture on `-i IFACE` (a mirror/SPAN port sees the whole LAN) | tshark and capture permission |
| `pcap` | replay `-r file.pcapng --speed 4` | tshark |
| `flow` | NetFlow v5/v9/**IPFIX** on UDP `--listen-port 2055` | nothing |
| `tzsp` | MikroTik `/tool sniffer` stream on UDP 37008, decoded by tshark | tshark |
| `demo` | made-up traffic | nothing |

### GeoIP

Locations come from MaxMind `.mmdb` files, read offline by a built-in reader. Get the free [GeoLite2](https://dev.maxmind.com/geoip/geolite2-free-geolocation-data) City and ASN databases. Then do one of:

- pass `--mmdb path/GeoLite2-City.mmdb --mmdb path/GeoLite2-ASN.mmdb`;
- set `PEWPEW_MMDB` or `PEWPEW_GEOIP_DIR`;
- put the files next to `server.py`.

The usual system GeoIP directories are checked too. Without them, the map still works, but remote hosts aren't placed.

### Useful flags

```
--watch IP[/LEN][=LABEL]   your public IPs / DNAT targets (homelab inbound view)
--bind 0.0.0.0 --auth user:pass   view from other machines (also $PEWPEW_AUTH)
--auto-trace [EVERY]       traceroute the busiest hosts in the background (off by default)
--mikrotik URL             RouterOS REST endpoint for switch topology and hostnames (repeatable)
--retention 7d             history kept for /hits
--offline                  no outbound lookups at all (see Privacy)
--shodan                   enable Shodan (SHODAN_API_KEY from env, else keyless InternetDB)
```

`python3 server.py --help` lists everything.

**Keys:**

| Key | Action |
|---|---|
| `1` / `2` | home / internet view |
| `3` | globe ↔ flat |
| `c` | colour mode |
| `i` | inbound only |
| `d` | fade idle dots |
| `r` | follow traceroute paths |
| `a` | auto-rotate the globe |
| `l` | locate me (browser geolocation) |
| `space` | pause |
| `esc` | close the panel |
| `0` | reset zoom |

**Home location.** pewpew uses, best first:

1. a spot you **shift-click** on the map (saved in the browser)
2. your browser's location (when served from `localhost` or HTTPS), rounded to about 10 km
3. the server's guess: GeoIP of your public IP, else your nearest Cloudflare/Fastly/CloudFront PoP
4. your timezone

Press `l` to ask the browser for your location again. Click legend chips to hide categories.

## MikroTik: run pewpew in a VM

pewpew is meant to run on a small VM. The router and switches send it data; nothing runs on the MikroTik itself.

**1. Flows (IPFIX recommended).** On the router, with `192.0.2.10` standing for your pewpew VM:

```
/ip/traffic-flow/set enabled=yes interfaces=all active-flow-timeout=1m
/ip/traffic-flow/target/add dst-address=192.0.2.10 port=2055 version=ipfix
```

```bash
python3 server.py --source flow --listen-port 2055 --allow-exporter <router-ip> --watch <your-wan-ip>=wan
```

- `active-flow-timeout=1m`: the default of 30m means long connections only show up every half hour.
- IPFIX carries IPv6 plus post-NAT addresses and ports. NAT fields are on by default under `/ip/traffic-flow/ipfix`.
- v9 and v5 also work.
- Traffic Flow only sees packets that reach the router's CPU. Hardware-offloaded bridging between switch-chip ports is invisible, and so are mirrored packets. Use a mirror port with `--source tshark` (or TZSP) on the VM if you want LAN-internal traffic. FastTracked connections may also be under-counted.
- The collector's own port and the other common flow ports (2055, 4739, 6343, 9995, 9996) plus TZSP 37008 are **dropped from the map**, so the feed doesn't draw itself. Add more with `--exclude-port`.

**2. Packets instead of flows (optional).** Stream a sniffer to the VM:

```
/tool/sniffer/set streaming-enabled=yes streaming-server=192.0.2.10:37008 filter-stream=yes
/tool/sniffer/start
```

```bash
python3 server.py --source tzsp
```

**3. Switch hops and hostnames (optional).** Create a read-only REST user on each device:

```
/user/group/add name=pewpew-ro policy=read,api,rest-api
/user/add name=pewpew group=pewpew-ro password=<something-long>
```

```bash
PEWPEW_MIKROTIK_PASSWORD=... python3 server.py --source flow --mikrotik https://pewpew@192.0.2.1 --mikrotik https://pewpew@192.0.2.2
```

pewpew reads identity, interfaces, bridge hosts, neighbours (MNDP/LLDP), ARP and DHCP leases every 60 s. Use `--mikrotik-insecure` for self-signed certificates.

## Grafana

[contrib/grafana](contrib/grafana) has a dashboard and a Prometheus scrape config:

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

## Privacy and security

**Data on disk.** pewpew sees your traffic. History stays in a local SQLite file (`~/.local/share/pewpew/pewpew.sqlite` by default).

**Network access.** The server listens on `127.0.0.1` only unless you pass `--bind`, and warns if you bind wider without `--auth`.

**Outbound lookups**, all switched off by `--offline`:

- reverse DNS through your resolver
- Team Cymru whois (ASNs)
- rdap.org (owners)
- PeeringDB and RIPEstat (peering)
- Cloudflare, Fastly and CloudFront (once an hour, to learn your nearest PoP; Cloudflare's reply also tells pewpew your public IP, which stays on the server and is only used to place home)
- traceroute
- Shodan InternetDB or API (only with `--shodan`)

The browser also loads d3 and the world map from jsDelivr.

**Request safety.** Endpoints that trigger lookups need an `X-Pewpew: 1` header, so other websites can't make your pewpew send requests.

**Secrets.** Secrets come from environment variables, never from the command line or the repo: `PEWPEW_AUTH`, `PEWPEW_MIKROTIK_PASSWORD`, `SHODAN_API_KEY`.

## Development

```bash
python3 -m unittest discover -s tests -t .          # stdlib only, no network needed
pip install coverage ruff
coverage run -m unittest discover -s tests -t . && coverage report
ruff check .
```

CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs:

- ruff
- a syntax check of the frontend JS
- the tests on Python 3.10–3.13 (Linux) and 3.13 (macOS)
- a coverage gate

## License

[MIT](LICENSE)
