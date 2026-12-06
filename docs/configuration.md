# Configuration

## Sources

| `--source` | What it reads | Needs |
|---|---|---|
| `tshark` (default) | live capture on `-i IFACE` (a mirror/SPAN port sees the whole LAN) | tshark and capture permission |
| `pcap` | replay `-r file.pcapng --speed 4` | tshark |
| `flow` | NetFlow v5/v9/**IPFIX** on UDP `--listen-port 2055` | nothing |
| `tzsp` | MikroTik `/tool sniffer` stream on UDP 37008, decoded by tshark | tshark |
| `demo` | made-up traffic | nothing |

## GeoIP

Locations come from MaxMind `.mmdb` files, read offline by a built-in reader. Get the free [GeoLite2](https://dev.maxmind.com/geoip/geolite2-free-geolocation-data) City and ASN databases. Then do one of:

- pass `--mmdb path/GeoLite2-City.mmdb --mmdb path/GeoLite2-ASN.mmdb`;
- set `PEWPEW_MMDB` or `PEWPEW_GEOIP_DIR`;
- put the files in the checkout, next to `server.py`.

The usual system GeoIP directories are checked too. Without them, the map still works, but remote hosts aren't placed.

## Flags

```
--watch IP[/LEN][=LABEL]   your public IPs / DNAT targets (homelab inbound view)
--bind 0.0.0.0 --auth user:pass   view from other machines (also $PEWPEW_AUTH)
--auto-trace N             background traceroutes, N at a time (default 2; 0 = off; off with --demo/--offline)
--mikrotik URL             RouterOS REST endpoint for switch topology and hostnames (repeatable)
--retention 7d             history kept for /hits
--offline                  no outbound lookups at all (see Privacy)
--shodan                   enable Shodan (SHODAN_API_KEY from env, else keyless InternetDB)
```

`python3 server.py --help` lists everything.

## Keys

| Key | Action |
|---|---|
| `1` / `2` | home / internet view |
| `3` | globe ↔ flat |
| `c` | colour mode |
| `i` | inbound only |
| `d` | fade idle dots |
| `u` | show unplaced (country-only) hosts |
| `n` | cables, IXPs and facilities overlay |
| `r` | follow traceroute paths |
| `a` | auto-rotate the globe |
| `l` | locate me (browser geolocation) |
| `space` | pause |
| `esc` | close the panel |
| `0` | reset zoom |

## Home location

pewpew uses, best first:

1. a spot you **shift-click** on the map (saved in the browser)
2. your browser's location (when served from `localhost` or HTTPS), rounded to about 10 km
3. the server's guess: GeoIP of your public IP, else your nearest Cloudflare/Fastly/CloudFront PoP
4. your timezone

Press `l` to ask the browser for your location again. Click legend chips to hide categories.

To pin home from the URL instead (handy for a Grafana embed or a shared screenshot), add `?lat=37.77&lon=-122.42`.
