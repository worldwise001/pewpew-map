# Configuration

Reference for flags, environment variables, keys and URL parameters. Keys have their own page: [Keyboard shortcuts](keyboard-shortcuts.md). To get pewpew running first, see [Running pewpew](usage.md).

`pewpew-map --help` lists every flag. From a checkout, `python3 server.py` takes the same arguments.

## Sources

Pick where traffic comes from with `--source`.

| `--source` | What it reads | Needs |
|---|---|---|
| `tshark` (default) | live capture on `-i IFACE` (a mirror/SPAN port sees the whole LAN) | tshark and capture permission |
| `pcap` | replay `-r file.pcapng --speed 4` | tshark |
| `demo` | made-up traffic | nothing |

For a mirror port on MikroTik, see [mikrotik.md](mikrotik.md).

## Flags

### Traffic source

| Flag | What it does |
|---|---|
| `--source NAME` | where traffic comes from (table above). Default: `tshark`, or `pcap` with `-r` |
| `--demo` | same as `--source demo` ([what the demo is](demo.md)) |
| `--demo-seed N` | seed for the demo traffic (default 7). The same number gives the same packets in the same order; the clock still decides their timestamps |
| `-i IFACE`, `--iface IFACE` | capture interface for `tshark` (default: the one that holds the default route) |
| `-f FILTER`, `--filter FILTER` | extra BPF capture filter for `tshark`, for example `'not port 22'` |
| `-r FILE`, `--pcap FILE`, `--speed N` | replay a pcap or pcapng file, at N times its speed (default 1) |
| `--exclude-port N` | also drop UDP traffic on this port (repeatable). The NetFlow, IPFIX, sFlow and TZSP export ports (2055, 4739, 6343, 9995, 9996, 37008) are dropped by default |
| `--no-exclude` | keep traffic on those export ports, and the page's own traffic |
| `--watch IP[/LEN][=LABEL]` | your public IPs or DNAT targets, for the [homelab inbound view](features.md#homelab-inbound-mode) (repeatable) |

### Web UI

| Flag | What it does |
|---|---|
| `--port N` | port of the web UI (default 8765) |
| `--bind ADDR` | address of the web UI (default `127.0.0.1`). Use `0.0.0.0` to view from other machines, and set `--auth` |
| `--cdn` | load d3, topojson and the basemaps from jsDelivr instead of the copies bundled in the package. Same pinned versions, with SRI integrity checks. Off by default, so the page works offline and contacts no third party (see [privacy](privacy.md#what-the-browser-loads)) |
| `--auth USER:PASS` | HTTP basic auth, also read from `$PEWPEW_AUTH`. pewpew warns when it listens beyond localhost without it |

### Placing hosts

| Flag | What it does |
|---|---|
| `--mmdb PATH` | a GeoLite2 City or ASN `.mmdb` file (repeatable; see [GeoIP files](#geoip-files)) |
| `--geo-order ORDER` | which location source sets a host's place: `fresh` (default) ranks sources by age, a live IPinfo answer first and City files by build date; `file` keeps the `--mmdb` order and makes the API one more vote; `api` puts the API first (see [Which source sets the place](geoip.md#which-source-sets-the-place)) |
| `--ipinfo-vote-only` | the same as `--geo-order file` |
| `--no-ipinfo` | don't use the IPinfo API even when a token is in the environment. The API is otherwise on whenever there is a token, and sends the public addresses of hosts and hop routers to ipinfo.io (see [IPinfo API](geoip.md#ipinfo-api-on-with-a-token)). Never with `--demo` or `--offline` |
| `--ipinfo-token-env NAME` | the environment variable that holds the IPinfo token (default `IPINFO_TOKEN`). The token is never a flag |
| `--ipinfo-monthly-limit N` | the IPinfo plan's requests a month (default 150000). pewpew stops at 95% and spreads the rest over the month |
| `--ipinfo-ttl DUR` | how long an IPinfo answer is trusted before it is asked again (default `30d`) |
| `--no-ipinfo-backfill` | don't look up the addresses already in the saved traceroutes and host list, only new ones (see [IPinfo API](geoip.md#ipinfo-api-on-with-a-token)) |
| `--ipinfo-backfill-share PERCENT` | the part of the month's IPinfo budget, and of each day's pace, the backfill may use (default 30) |
| `--hints PATH` | extra location hints in the [pewpath hints format](https://github.com/worldwise001/pewpath/blob/main/docs/hints-format.md) (repeatable; see [your own hints](locations.md#your-own-hints)) |
| `--ping-hosts` | opt in to one ping per remote host per day, to rule out places a ping time makes impossible. Never with `--demo` or `--offline` (see [privacy](privacy.md#active-ping-opt-in)) |

### Lookups

| Flag | What it does |
|---|---|
| `--offline` | no outbound lookups at all (see [privacy](privacy.md#outbound-lookups)) |
| `--no-rdns` | don't reverse-resolve remote IPs |
| `--apps` | guess which program made each of this machine's own connections, by reading its socket table every 3 s, and show it as "probably …" (see [likely app](features.md#likely-app)). Off by default, and only with the live `tshark` source |
| `--no-anonymizer-lists` | don't download the Tor, Mullvad and VPN address lists |
| `--no-reputation-lists` | don't download the FireHOL blocklists |
| `--show-own-lookups` | include pewpew's own lookups and downloads in the map and statistics. Hidden by default; also a switch under Settings > Data ([what counts](privacy.md#pewpews-own-traffic)) |
| `--cable-details` | also fetch each undersea cable's page from TeleGeography, for exact landing links, RFS year, length and owners. About 700 requests, 1-2 s apart, spread over about a day, once a year. Off by default (see [privacy](privacy.md#outbound-lookups)) |

### Traceroutes

| Flag | What it does |
|---|---|
| `--auto-trace N` | background traceroutes, N at a time (default 12, at most 32; 0 = off). Off with `--offline`. With `--demo` it traces the made-up world and sends no probes |
| `--trace-refresh MINUTES` | trace a host that shows traffic again once its saved route is this old (default 60, an hour; raise it, for example to 1440 for a day, to trace less). An idle host with a saved route is left alone. The settings panel's "refresh every route" changes it while running (1 hour, 6 hours, a day) |
| `--retrace-active MINUTES` | trace a busy host again once its saved route is this old (default 15; 0 = busy hosts use `--trace-refresh`). A host is busy when it moved 1 MB or more in the last 10 minutes. The settings panel's "re-trace busy paths" changes it while running, and the page remembers the choice |
| `--trace-burst SECONDS` | trace faster for this long after start, while every host is new: 4 more at a time and a start every 0.5 s (default 600; 0 = off) |

A host whose last trace came back with no hops at all (it drops probes) is not traced again for at least a day, even when it is busy and whatever these two settings say.

What is traced and how often: [privacy](privacy.md#traceroutes).

### Shodan

| Flag | What it does |
|---|---|
| `--shodan` | enable Shodan lookups, on click. Uses `$SHODAN_API_KEY`, else the keyless InternetDB |
| `--shodan-auto` | with `--shodan`: also look up remote hosts that have no useful name, in the background. Sends only the IP. Never with `--demo` or `--offline` |
| `--shodan-auto-rate N` | most automatic lookups per hour (default 30, at most 120). Each address is looked up at most once per 7 days |

What is sent, and the limits: [privacy](privacy.md#shodan).

### MikroTik

| Flag | What it does |
|---|---|
| `--mikrotik URL` | RouterOS REST endpoint for switch topology and hostnames (repeatable; also `$PEWPEW_MIKROTIK`, comma-separated) |
| `--mikrotik-insecure` | skip TLS verification, for self-signed certificates |
| `--mikrotik-every DUR` | poll interval (default `60s`) |

Setup: [MikroTik](mikrotik.md).

### Storage

| Flag | What it does |
|---|---|
| `--db PATH` | SQLite file, also read from `$PEWPEW_DB` (default `~/.local/share/pewpew/pewpew.sqlite`). `--demo` keeps nothing unless you pass this |
| `--retention DUR` | history kept for `/hits`, for example `24h` or `7d` (default `7d`) |
| `--no-sanity` | don't run the [saved-trace check](privacy.md#saved-trace-check). It also never runs with `--demo` |
| `--sanity-dry-run` | run that check but only count and log, change nothing |
| `--sanity-keep DUR` | the check deletes saved traceroutes older than this (default `30d`) |
| `--replace-saved` | place every saved traceroute again now, with the current rules. Without it this runs once in the background whenever the rules change (a new pewpath, hints file or placement logic). pewpew copies the database first, and `/api/info` shows the progress |

## Environment variables

| Variable | Used for |
|---|---|
| `PEWPEW_AUTH` | `user:pass` for the web UI, instead of `--auth` |
| `PEWPEW_DB` | SQLite path, instead of `--db` |
| `XDG_DATA_HOME` | when set, the default database is `$XDG_DATA_HOME/pewpew/pewpew.sqlite` |
| `PEWPEW_MMDB`, `PEWPEW_GEOIP_DIR` | GeoIP files, or a directory that holds them, instead of `--mmdb` |
| `PEWPEW_MIKROTIK`, `PEWPEW_MIKROTIK_PASSWORD` | RouterOS REST endpoints and the password of their user |
| `IPINFO_TOKEN` | the IPinfo API token. With it set, the IPinfo API is on (the variable name can be changed with `--ipinfo-token-env`) |
| `SHODAN_API_KEY` | the Shodan API; without it `--shodan` uses the keyless InternetDB |
| `PEERINGDB_API_KEY` | optional; raises PeeringDB's rate limits |

Keep secrets in the environment, not on the command line: [privacy](privacy.md#secrets).

## GeoIP files

pewpew reads MaxMind `.mmdb` files offline with a built-in reader. No database is bundled. Where to get one and what folder to put it in: [GeoIP databases](geoip.md).

It uses every database it finds in these places, in this order:

- the paths given with `--mmdb`
- the paths in `PEWPEW_MMDB`
- the checkout, next to `server.py`
- the directory in `PEWPEW_GEOIP_DIR`
- `~/.local/share/pewpew/geoip`
- the usual system GeoIP directories (`/usr/local/share/GeoIP`, `/opt/homebrew/share/GeoIP`, `/usr/share/GeoIP`, `/var/lib/GeoIP`)

You can give several City databases, for example GeoLite2 and a second provider's file. pewpew looks an address up in each and ranks them by age: [Which source sets the place](geoip.md#which-source-sets-the-place).

## Keys

The full list is on its own page: [Keyboard shortcuts](keyboard-shortcuts.md). Click legend chips to hide categories.

## Home location

pewpew uses, best first:

1. a spot you **shift-click** on the map (saved in the browser)
2. your browser's location (when served from `localhost` or HTTPS), rounded to about 10 km
3. the server's guess: GeoIP of your public IP, else your nearest Cloudflare/Fastly/CloudFront PoP
4. your timezone

Press `l` to ask the browser for your location again.

To pin home from the URL instead, add `?lat=37.77&lon=-122.42`. This suits a Grafana embed or a shared screenshot.
