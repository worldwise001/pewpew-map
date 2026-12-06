# Running pewpew

This page covers the ways to install and start pewpew, and what each traffic source and lookup needs. Flags, keys and GeoIP setup are in [Configuration](configuration.md).

## Requirements

- Python 3.10 or later.
- [pewpath](https://github.com/worldwise001/pewpath), the only dependency. It is standard library only, and pip installs it for you.
- `tshark` (part of Wireshark), for the sources that read packets: live capture, pcap replay and TZSP. The `flow` and `demo` sources don't need it.

## Install

As a `pewpew` command:

```bash
pipx install pewpew-map
```

From a checkout:

```bash
git clone https://github.com/worldwise001/pewpew-map && cd pewpew-map
pip install .
```

In a checkout, `python3 server.py` and `python3 -m pewpew` are the same thing as the `pewpew` command.

## Start it

Start with made-up traffic to look around:

```bash
pewpew --demo
open http://127.0.0.1:8765
```

Stop it with **Ctrl-C**. `pewpew --help` lists every flag.

## Traffic sources

Pick one with `--source`. With no `--source`, pewpew captures live with tshark, or replays the file if you pass `-r`.

The sources are `tshark`, `pcap`, `flow`, `tzsp` and `demo`; [Configuration](configuration.md) has a table of what each reads and needs.

One example per source:

```bash
pewpew -i en0                                  # live capture
pewpew --source pcap -r trace.pcapng --speed 4 # replay a capture file at 4x
pewpew --source flow --listen-port 2055 --allow-exporter 192.0.2.1   # NetFlow v5/v9 or IPFIX
pewpew --source tzsp                           # MikroTik /tool sniffer stream (untested)
```

Without `-i`, live capture uses the interface that holds the default route.

Router-side setup for `flow` and `tzsp` is in [MikroTik](mikrotik.md). None of the MikroTik options have been tested on real hardware.

## Placing hosts on the map

Remote hosts are placed using MaxMind GeoLite2 files, read locally:

```bash
pewpew --mmdb GeoLite2-City.mmdb --mmdb GeoLite2-ASN.mmdb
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
| open ports (opt-in) | Shodan InternetDB or API |

What each lookup sends, and how often: [Privacy and security](privacy.md).
