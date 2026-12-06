# Privacy and security

In short:

- Your traffic history stays in a local SQLite file.
- The web UI listens on `127.0.0.1` only, unless you pass `--bind`.
- By default pewpew looks up the hosts you talk to (reverse DNS, whois, RDAP, PeeringDB, RIPEstat, traceroute) and downloads public lists. `--offline` turns all of that off.
- Shodan lookups and active pings are off until you opt in.

The rest of this page gives the detail: what is sent, to whom and how often.

## Data on disk

pewpew sees your traffic. History stays in a local SQLite file (`~/.local/share/pewpew/pewpew.sqlite` by default).

## Network access

The server listens on `127.0.0.1` only unless you pass `--bind`, and warns if you bind wider without `--auth`.

## Outbound lookups

`--offline` switches all of these off.

About the hosts you talk to:

- reverse DNS through your resolver
- Team Cymru whois (ASNs)
- rdap.org (owners)
- PeeringDB and RIPEstat (peering)
- traceroute (see [Traceroutes](#traceroutes))
- Shodan InternetDB or API (only with `--shodan`, on a click; with `--shodan-auto` also in the background, see [Shodan](#shodan))

On a timer:

| What | Sent to | How often |
|---|---|---|
| your nearest PoP | Cloudflare, Fastly and CloudFront | once an hour |
| cloud IP ranges | AWS, Google Cloud, Oracle, DigitalOcean and Linode published lists | once a day, cached in the SQLite DB |
| cable routes and landing points | TeleGeography's Submarine Cable Map (`cable-geo.json` and `landing-point-geo.json`: two requests) | once a year, cached |
| cable details (only with `--cable-details`) | TeleGeography's Submarine Cable Map, `cable/all.json` plus one `cable/{id}.json` per cable (about 715 requests) | once a year; 40 cables per run, 1-2 s apart, runs 30-90 minutes apart (about a day in all), progress saved in the SQLite DB so a restart resumes; stops and backs off on any error, 429 and 5xx included |
| IXPs and facilities | PeeringDB (`fac`, `ix`, `ixfac`) | once a week, cached |
| provider datacenters | PeeringDB API only (`netfac`, `fac`; the request names provider ASNs, nothing about you or your traffic) | when the cached copy is 7 days old |
| exchange peering LANs | PeeringDB API only (`ix`, `ixlan`, `ixpfx`, `netixlan`: whole tables, no query about you) | when the cached copy is 7 days old |
| cloud IP ranges (for "what is this address") | the same AWS, Google Cloud, Oracle, DigitalOcean and Linode lists, fetched once more by the scheduler | when the cached copy is 7 days old |

| Tor exit and relay lists | check.torproject.org (bulk exit list) and onionoo.torproject.org (relay addresses, CC0) | every 3 hours; dropped after 9 hours without a refresh |
| VPN lists | Mullvad's public relay list (api.mullvad.net), and X4BNet/lists_vpn on GitHub (MIT; built from IPLocate data, CC BY-SA 4.0) | every 8 hours (Mullvad) or daily; dropped after 24 hours / 3 days |
| blocklists | FireHOL `firehol_level1`, `level2` and `level3` netsets from github.com/firehol/blocklist-ipsets (each list's own upstream licence applies) | daily; dropped after 3 days |
| ASN types | PeeringDB API only (`net`: asn, name, info_type) | when the cached copy is 7 days old |

**Bulk lists only.** Each of those is one download of a whole published list, matched on your machine. No address pewpew sees is ever sent to a third party: no per-address reputation or VPN-detection API, and no DNS blocklist (DNSBL) query, because a query names the address you are looking at. `--no-anonymizer-lists` skips the Tor, Mullvad and VPN downloads, `--no-reputation-lists` skips FireHOL, and `--offline` skips all of it. Lists are fetched with the generic `pewpew` User-Agent, one request per list per refresh (two for the VPN ranges), and back off after errors. Spamhaus DROP is not used: its terms ask for credit and give no clear grant for this use.

Because Tor and VPN addresses are recycled, each refresh replaces the old list, and a list that fails to refresh for several times its interval is dropped and shown as expired under `sources` in `/api/info`, rather than tagging an address that may belong to someone else by now.

Cables, cable details, IXPs, facilities, provider datacenters, exchange LANs and cloud ranges run on one serial scheduler: one request at a time, a random delay after start-up, and exponential backoff after an error. The raw answers are stored in the SQLite DB with their fetch time, so a restart rebuilds them without asking again. `/api/info` lists each source's age and status (no payloads). None of it runs with `--offline`, and everything except cables, IXPs and facilities is skipped with `--demo` (`--cable-details` never runs with `--demo`).

Two details on the timed lookups:

- Cloudflare's reply also tells pewpew your public IP. It stays on the server and is only used to place home.
- Cable data comes from TeleGeography's public Submarine Cable Map API, which has no documented terms for it. TeleGeography publishes its maps under CC BY-SA 4.0 (credit required) and sells the underlying data under a licence. pewpew therefore fetches it at runtime on your machine, once a year, never bundles or republishes it, shows attribution and links back to the source page, and sends no information about you or your traffic. The `--cable-details` crawl puts about 715 requests on a free service once a year; it is off by default for that reason, and it identifies itself with the generic `pewpew` User-Agent.
- Cable landing points are towns, not stations. Which cables land at one is guessed from route ends unless `--cable-details` is on; the panel says which.

### Shodan

Off unless you pass `--shodan`. A per-address query tells a third party which address you are curious about, so it is opt-in twice:

- `--shodan`: a lookup happens only when you click the Shodan button in a host's panel.
- `--shodan --shodan-auto`: pewpew also looks up, in the background, remote hosts that have no useful name (no reverse DNS, or only a generic one such as `ec2-192-0-2-1.compute-1.amazonaws.com` or a name that just spells out the address).

**What is sent:** only the IP address of the host, in the URL path, to `internetdb.shodan.io` (keyless) or, with `SHODAN_API_KEY` in the environment, `api.shodan.io` (the key goes in the query string and is redacted from error messages). Nothing about you, your traffic, ports seen or your other hosts. Requests carry the generic `pewpew-packet-map` User-Agent.

**Limits of the automatic part:**

- at most `--shodan-auto-rate` lookups per rolling hour (default 30, at most 120; the count is kept in the SQLite DB, so a restart does not reset it)
- busiest hosts first, one at a time, at least 2 seconds apart (this spacing also applies to clicks)
- global addresses only: never LAN, loopback, CGNAT, documentation or other reserved space
- one lookup per address per 7 days, whether it came from a click or the worker; answers, including "nothing known", are cached with their fetch time
- an error or HTTP 429 pauses the whole worker (5 minutes, doubling up to an hour; a 429 honours `Retry-After`); an address that fails three times is left alone for a day
- never with `--offline` or `--demo`, and `--shodan-auto` without `--shodan` is a startup error

What comes back is used as hints: ports, hostnames (reverse DNS and certificate names, as Shodan merges them), tags, CPEs and CVEs become a short "looks like" line and badges marked low confidence. A Shodan hostname names a host only when it has no name or only a generic reverse-DNS one, and a real PTR replaces it later. pewpew does not invent DNS records: a CNAME or A record is shown only if the source returns one, and neither InternetDB nor the host API does. `/api/info` shows the worker's hourly budget, never an address.

### Traceroutes

A traceroute runs when you click a host. pewpew also traces in the background:

- to the hosts you already talk to: ones we can't place first, then the busiest
- 4 at a time by default (`--auto-trace N`), and 8 for the first 10 minutes after start (`--trace-burst SECONDS`)
- one per /24 (IPv6 /48) per day, or one per address for datacenter providers, who sell small blocks to different customers
- with a pause between starts (1.5 s, 0.5 s during the burst)

`--auto-trace 0` turns the background part off. The `↯` button in the header shows the queue.

pewpew's own probes and the replies from hop routers are left out of the map and totals.

### pewpew's own lookups

The lookups above are connections from the watched machine, so they would otherwise appear as shots to PeeringDB, RIPEstat and the rest. pewpew records the addresses its resolver returns (`socket.getaddrinfo`) in a small registry (512 addresses, 20 seconds) and drops TCP packets to and from those addresses on ports 80, 443 and 43. Caveat: a CDN address shared with a site you really visit can hide that traffic for those 20 seconds. Reverse-DNS queries go to your resolver and are not filtered. `--show-own-lookups` turns the filter off; `--demo` never needs it.

### Active ping (opt-in)

Off unless you pass `--ping-hosts`, and never with `--demo` or `--offline`. With it on, the page may ask the server to ping a remote host it has already seen. Rules:

- three ICMP echo requests per host, and only one probe per host per day: the fastest reply (or "no reply") is cached in the SQLite DB for a day
- one probe at a time, at least 3 seconds apart, and never for private addresses
- the server pings only hosts that appeared in your traffic, not arbitrary addresses, and the endpoint needs the `X-Pewpew: 1` header
- the page only asks about busy hosts that plain GeoIP places precisely, and only when you set home yourself
- our own echo requests and their replies are left out of the map and totals

A ping time can only rule a place out (a 20 ms reply is not from 6000 km away); it never says where a host is.

### Where home goes

Home stays in your browser. When you set it yourself, the page adds its rounded coordinates (about 10 km) to `/api/trace` and `/api/routes` requests so the server can reject hops that are too far away for their reply time. The server uses them for that request only and stores nothing. A guessed home (timezone, server guess) is never sent.

## What the browser loads

The browser loads d3, the world map and the lake outlines from jsDelivr: the coarse 110m map at once, the 50m map right after, and the 10m map (about 3.6 MB, 760 KB compressed) only when you zoom in, so small islands and cable landings sit on land. The lakes come from Natural Earth (public domain); drawing them over the land keeps the Great Lakes from showing as land.

## Request safety

Endpoints that trigger lookups need an `X-Pewpew: 1` header, so other websites can't make your pewpew send requests.

## Secrets

Secrets come from environment variables, not from the repo:

| Variable | Used for |
|---|---|
| `PEWPEW_AUTH` | the `user:pass` for the web UI (`--auth` on the command line also works) |
| `PEWPEW_MIKROTIK_PASSWORD` | the RouterOS REST user |
| `SHODAN_API_KEY` | the Shodan API |
| `PEERINGDB_API_KEY` | optional; PeeringDB rate-limits anonymous clients, and pewpew backs off when it does |
