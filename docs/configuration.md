# Configuration

`pewpew-map --help` lists every flag. From a checkout, `python3 server.py` takes the same arguments.

## Sources

Pick where traffic comes from with `--source`.

| `--source` | What it reads | Needs |
|---|---|---|
| `tshark` (default) | live capture on `-i IFACE` (a mirror/SPAN port sees the whole LAN) | tshark and capture permission |
| `pcap` | replay `-r file.pcapng --speed 4` | tshark |
| `flow` | NetFlow v5/v9/**IPFIX** on UDP `--listen-port 2055` | nothing |
| `tzsp` | MikroTik `/tool sniffer` stream on UDP 37008, decoded by tshark | tshark |
| `demo` | made-up traffic | nothing |

For `flow` and `tzsp` on MikroTik, see [mikrotik.md](mikrotik.md).

## GeoIP

Locations come from MaxMind `.mmdb` files, read offline by a built-in reader. Without them the map still works, but remote hosts aren't placed.

1. Get the free [GeoLite2](https://dev.maxmind.com/geoip/geolite2-free-geolocation-data) City and ASN databases.
2. Pass both files: `--mmdb path/GeoLite2-City.mmdb --mmdb path/GeoLite2-ASN.mmdb`.

Instead of `--mmdb`, you can:

- set `PEWPEW_MMDB` or `PEWPEW_GEOIP_DIR`
- put the files in the checkout, next to `server.py`
- leave them in one of the usual system GeoIP directories, which are checked too

You can give several City databases (for example GeoLite2 and a second provider's file, repeating `--mmdb`). pewpew looks an address up in each; where they agree it is more credible, and where they disagree by more than 300 km the place is not drawn as precise. No database is bundled.

How pewpew improves on plain GeoIP: [locations.md](locations.md).

## Flags

| Flag | What it does |
|---|---|
| `--port N`, `--bind ADDR` | where the web UI listens (default `8765` on `127.0.0.1`) |
| `-f FILTER` | extra BPF capture filter for `tshark`, for example `'not port 22'` |
| `--listen ADDR` | UDP address for `flow` and `tzsp` (default `0.0.0.0`) |
| `--allow-exporter IP` | accept `flow` and `tzsp` packets only from this router (repeatable) |
| `--exclude-port N` | also drop UDP traffic on this port (repeatable). Collector feeds are dropped by default |
| `--no-exclude` | keep collector feeds and the UI's own traffic |
| `--hints PATH` | extra location hints in the [pewpath hints format](https://github.com/worldwise001/pewpath/blob/main/docs/hints.md) (repeatable; see [locations.md](locations.md#your-own-hints)) |
| `--db PATH` | SQLite file (default `~/.local/share/pewpew/pewpew.sqlite`, or `$PEWPEW_DB`). `--demo` keeps nothing unless you pass this |
| `--no-rdns` | don't reverse-resolve remote IPs |
| `--no-anonymizer-lists`, `--no-reputation-lists` | skip the Tor, Mullvad and VPN downloads, or the FireHOL blocklists (see [privacy](privacy.md)) |
| `--mikrotik-insecure`, `--mikrotik-every DUR` | skip TLS verification for self-signed certificates; poll interval (default `60s`) |
| `--watch IP[/LEN][=LABEL]` | your public IPs / DNAT targets (homelab inbound view) |
| `--bind 0.0.0.0 --auth user:pass` | view from other machines. `--auth` can also come from `$PEWPEW_AUTH`. Without `--auth`, pewpew warns |
| `--ping-hosts` | opt in to one active ping per remote host per day, to rule out places a ping time makes impossible (off by default; never with `--demo`/`--offline`; see [privacy](privacy.md)) |
| `--show-own-lookups` | draw pewpew's own lookup connections (PeeringDB, RIPEstat, RDAP, Cymru, Shodan, downloads), which are hidden by default |
| `--auto-trace N` | background traceroutes, N at a time (default 4; 0 = off; off with `--demo`/`--offline`) |
| `--trace-burst SECONDS` | trace faster for this long after start, while every host is new: 4 more at a time and a start every 0.5 s (default 600; 0 = off) |
| `--mikrotik URL` | RouterOS REST endpoint for switch topology and hostnames (repeatable) |
| `--retention 7d` | history kept for `/hits` |
| `--cable-details` | also fetch each undersea cable's page from TeleGeography (about 700 requests, 1-2 s apart, spread over about a day, once a year) for exact landing links, RFS year, length and owners. Off by default; see [privacy.md](privacy.md) |
| `--offline` | no outbound lookups at all (see [privacy.md](privacy.md)) |
| `--shodan` | enable Shodan, on click (`SHODAN_API_KEY` from env, else keyless InternetDB) |
| `--shodan-auto` | with `--shodan`: also look up remote hosts that have no useful name, in the background. Sends only the IP, to Shodan. Off by default; never with `--demo`/`--offline` (see [privacy](privacy.md#shodan)) |
| `--shodan-auto-rate N` | most automatic lookups per hour (default 30, at most 120); each address at most once per 7 days |

## Keys

| Key | Action |
|---|---|
| `1` / `2` (or `h` / `g`) | home / internet view |
| `3` (or `f`) | globe ↔ flat |
| `c` | colour mode |
| `i` | inbound only |
| `d` | fade idle dots |
| `u` | show unplaced (country-only) hosts |
| `n` | cables, IXPs and facilities overlay |
| `b` | observed backbone routes overlay |
| `r` | follow traceroute paths |
| `a` | auto-rotate the globe |
| `l` | locate me (browser geolocation) |
| `space` | pause |
| `backspace` | back to the previous panel |
| `esc` | close the panel |
| `0` | reset zoom |

Click legend chips to hide categories.

## Home location

pewpew uses, best first:

1. a spot you **shift-click** on the map (saved in the browser)
2. your browser's location (when served from `localhost` or HTTPS), rounded to about 10 km
3. the server's guess: GeoIP of your public IP, else your nearest Cloudflare/Fastly/CloudFront PoP
4. your timezone

Press `l` to ask the browser for your location again.

To pin home from the URL instead (handy for a Grafana embed or a shared screenshot), add `?lat=37.77&lon=-122.42`.
