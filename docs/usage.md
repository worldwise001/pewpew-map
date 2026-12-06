# Running pewpew

This page covers the ways to install and start pewpew, and what each traffic source and lookup needs. Flags, keys and GeoIP setup are in [Configuration](configuration.md).

## Requirements

- Python 3.10 or later.
- [pewpath](https://github.com/worldwise001/pewpath), the only dependency.
- `tshark` (part of Wireshark), for the sources that read packets: live capture, pcap replay and TZSP. The `flow` and `demo` sources don't need it.

## Install

As a `pewpew-map` command:

```bash
uv tool install pewpew-map    # with uv
pipx install pewpew-map       # or with pipx
pip install pewpew-map        # or into the current environment
```

From a checkout, with uv (it sets up the environment, pewpath included, on first use):

```bash
git clone https://github.com/worldwise001/pewpew-map && cd pewpew-map
uv run pewpew-map --demo     # runs the command without installing it
```

Or with pip:

```bash
git clone https://github.com/worldwise001/pewpew-map && cd pewpew-map
python3 -m venv .venv && . .venv/bin/activate
pip install .
```

In a checkout, `python3 server.py` and `python3 -m pewpew` are the same thing as the `pewpew-map` command once the package is installed. To edit the code, use `pip install -e .` or `uv sync`.

## Start it

```bash
pewpew-map --demo
open http://127.0.0.1:8765
```

`--demo` uses made-up traffic. Stop it with **Ctrl-C**. `pewpew-map --help` lists every flag.

## Traffic sources

Pick one with `--source`. With no `--source`, pewpew captures live with tshark, or replays the file if you pass `-r`.

The sources are `tshark`, `pcap`, `flow`, `tzsp` and `demo`; [Configuration](configuration.md) has a table of what each reads and needs.

One example per source:

```bash
pewpew-map -i en0                                 # live capture
pewpew-map --source pcap -r trace.pcapng --speed 4  # replay a capture file at 4x
pewpew-map --source flow --listen-port 2055 --allow-exporter 192.0.2.1   # NetFlow v5/v9 or IPFIX
pewpew-map --source tzsp                          # MikroTik /tool sniffer stream (untested)
```

Without `-i`, live capture uses the interface that holds the default route.

Router-side setup for `flow` and `tzsp` is in [MikroTik](mikrotik.md). None of the MikroTik options have been tested on real hardware.

## Placing hosts on the map

Remote hosts are placed using MaxMind GeoLite2 files, read locally:

```bash
pewpew-map --mmdb GeoLite2-City.mmdb --mmdb GeoLite2-ASN.mmdb
```

Where to get the files and the other ways to point pewpew at them: [Configuration](configuration.md#geoip). How pewpew improves on plain GeoIP: [How hosts are placed](locations.md).

## Context lookups

Everything in this table is optional. `--offline` turns off everything that goes out to the network.

| What | From |
|---|---|
| city, country, ASN | MaxMind GeoLite2 `.mmdb` files, read locally |
| names | reverse DNS, DHCP leases, mDNS, MikroTik neighbours |
| network owner, peering | Team Cymru, RDAP, PeeringDB, RIPEstat |
| cloud regions | AWS, Google Cloud, Oracle, DigitalOcean and Linode published IP ranges |
| your CDN PoP | Cloudflare, Fastly and CloudFront response headers |
| cables, IXPs, facilities | TeleGeography Submarine Cable Map, PeeringDB |
| open ports, names, what a host looks like (opt-in) | Shodan InternetDB or API, on click or with `--shodan-auto` |

What each lookup sends, and how often: [Privacy and security](privacy.md).
