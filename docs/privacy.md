# Privacy and security

In short:

- Your traffic history stays in a local SQLite file.
- The web UI listens on `127.0.0.1` only, unless you pass `--bind`.
- By default pewpew looks up the hosts you talk to (reverse DNS, whois, RDAP, PeeringDB, RIPEstat, traceroute) and downloads public lists. `--offline` turns all of that off.
- Shodan lookups and active pings are off until you opt in. The IPinfo API is off until you set a token.

The rest of this page gives the detail: what is sent, to whom and how often.

## Data on disk

pewpew sees your traffic. It keeps the history in a local SQLite file, `~/.local/share/pewpew/pewpew.sqlite` by default. `--db` moves it, and `--retention` sets how long history is kept (7 days by default).

## Likely app

This is off by default. With `--apps`, pewpew reads this machine's own socket table every 3 seconds (`lsof` or `ss`) to guess which program made a connection, and only with live capture, not `--demo` or a `-r` replay. It reads local state only and sends nothing over the network. Without `--apps` nothing is read, and no API response carries `apps`.

Process names are kept in memory and lost on restart. They are never written to the SQLite file, and they are not in `/api/snapshot`, the hits page or any export. A page sees them only when it asks `/api/host` or `/api/through` for a host (the `apps` field).

## Packet health

The Health section of this machine's panel ([features](features.md#packet-health)) keeps one small counter per minute for the last hour, plus totals since start, in memory. It stores no packet, payload or address, and nothing is written to disk. `GET /api/health` returns those counts and the five remote hosts with the most error packets, whose addresses the page already holds.

## MAC history

pewpew follows a local device's MAC address from the source MAC of packets it already sees. It sends no probes. Each host keeps its last 4 MACs (address, vendor, first and last seen) in memory only. They are lost on restart, never written to the SQLite file, and shown only in the device panel, through `/api/host` (the `macs` field).

## Suggestions

The Suggestions pane (`GET /api/suggestions`; no button in the header opens it at the moment) lists networks and names the map could not identify well. Nothing is sent automatically, and the page never posts anything. The text in the preview is exactly what the GitHub issue would contain. `Open GitHub issue` opens a prefilled link in a new tab (with `noopener`) for you to submit, and `Copy` puts the text on the clipboard. Both are your own action. Edit the text in the issue before you submit it.

The list holds only:

- a reverse-DNS name from a saved route, and the location-like token in it
- a network (ASN and name)
- a traffic bucket (10%+, 5-10%, 2-5%, 1-2% or 0.1-1% of remote bytes), never an exact count
- a count of paths or hosts

It never holds IP addresses, exact byte or packet counts, ports, MACs, process names, LAN, own or local names, this machine's addresses (its public IP included), or names read from traffic (SNI, DNS). The pane shows how long a network has been seen, but that is not put in the issue. It cannot show which services you use. Names come only from saved traceroute hops and the reverse-DNS cache. An address spelled out in its own name is masked, and a residential name with the peer's address in it is left out.

## Network access

The server listens on `127.0.0.1` only. `--bind` widens that, and pewpew warns when you do so without `--auth`.

## Outbound lookups

`--offline` turns all of these off.

### About the hosts you talk to

Each of these sends the address or AS number of a host you talk to, or of a router on the way to one:

- reverse DNS through your resolver
- Team Cymru whois (ASNs)
- rdap.org (owners)
- PeeringDB and RIPEstat (peering)
- traceroute (see [Traceroutes](#traceroutes))
- Shodan InternetDB or API, only with `--shodan` (see [Shodan](#shodan))

### On a timer

None of these requests is about a host you talk to.

| What | Sent to | How often |
|---|---|---|
| your nearest PoP | Cloudflare, Fastly and CloudFront | once an hour |
| cloud IP ranges | AWS, Google Cloud, Oracle, DigitalOcean and Linode published lists | once a day, cached in the SQLite DB |
| cable routes and landing points | TeleGeography's Submarine Cable Map (`cable-geo.json` and `landing-point-geo.json`: two requests) | once a year, cached |
| cable details (only with `--cable-details`) | TeleGeography's Submarine Cable Map, `cable/all.json` plus one `cable/{id}.json` per cable (about 715 requests) | once a year, spread over about a day (see [Cable data](#cable-data)) |
| IXPs and facilities | PeeringDB (`fac`, `ix`, `ixfac`) | once a week, cached |
| provider datacenters | PeeringDB API (`netfac`, `fac`; the request names provider ASNs) | when the cached copy is 7 days old |
| exchange peering LANs | PeeringDB API (`ix`, `ixlan`, `ixpfx`, `netixlan`: whole tables) | when the cached copy is 7 days old |
| cloud IP ranges (for "what is this address") | the same AWS, Google Cloud, Oracle, DigitalOcean and Linode lists, fetched once more by the scheduler | when the cached copy is 7 days old |
| Tor exit and relay lists | check.torproject.org (bulk exit list) and onionoo.torproject.org (relay addresses, CC0) | every 3 hours; dropped after 9 hours without a refresh |
| VPN lists | Mullvad's public relay list (api.mullvad.net), and X4BNet/lists_vpn on GitHub (MIT; built from IPLocate data, CC BY-SA 4.0) | every 8 hours (Mullvad) or daily; dropped after 24 hours / 3 days |
| blocklists | FireHOL `firehol_level1`, `level2` and `level3` netsets from github.com/firehol/blocklist-ipsets (each list's own upstream licence applies) | daily; dropped after 3 days |
| ASN types | PeeringDB API (`net`: asn, name, info_type) | when the cached copy is 7 days old |

One detail: Cloudflare's reply also tells pewpew your public IP. The server uses it to place home, and shows it in the home panel ("internet IP") to whoever can open the page. It is not in any other response. If you serve the page beyond this machine with `--bind`, set `--auth`.

### Tor, VPN and blocklists: bulk lists only

pewpew downloads each whole published list and matches addresses on your machine. It never sends an address to a per-address reputation API, a VPN-detection API or a DNS blocklist (DNSBL), because such a query names the address you are looking at.

- `--no-anonymizer-lists` skips the Tor, Mullvad and VPN downloads. `--no-reputation-lists` skips FireHOL. `--offline` skips all of them.
- Each refresh is one request per list (two for the VPN ranges), sent with the generic `pewpew` User-Agent. pewpew backs off after errors.
- Each refresh replaces the old list, because Tor and VPN addresses are recycled.
- A list that fails to refresh for several times its interval is dropped and shown as expired under `sources` in `/api/info`. A stale list could tag an address that belongs to someone else by now.
- pewpew does not use Spamhaus DROP: its terms ask for credit and give no clear grant for this use.

### How the timed downloads behave

Cables, cable details, IXPs, facilities, provider datacenters, exchange LANs and cloud ranges share one scheduler:

- It sends one request at a time, after a random delay at start-up, and backs off exponentially after an error.
- It stores the raw answers in the SQLite DB with their fetch time, so a restart rebuilds them without asking again.
- `/api/info` lists each source's age and status, never a payload.
- Nothing runs with `--offline`. With `--demo`, only reference data that says nothing about the demo's traffic is fetched (cables, IXPs, cloud ranges), and `--cable-details` never runs. Demo addresses are never looked up anywhere: the demo's own world answers (see [the demo](demo.md)).

### Cable data

Cable data comes from TeleGeography's public Submarine Cable Map API, which has no documented terms. TeleGeography publishes its maps under CC BY-SA 4.0 (credit required) and sells the underlying data under a licence. So pewpew:

- fetches the data at runtime on your machine, once a year
- never bundles or republishes it
- shows attribution and links back to the source page
- sends nothing about you or your traffic

The `--cable-details` crawl puts about 715 requests on a free service, so it is off by default. When on, it fetches 40 cables per run, 1-2 s apart, with runs 30-90 minutes apart: about a day in all. It saves its progress in the SQLite DB, so a restart resumes. It stops and backs off on any error, 429 and 5xx included, and identifies itself with the generic `pewpew` User-Agent.

Cable landing points are towns, not stations. Without `--cable-details`, pewpew guesses which cables land at one from where their routes end. The panel says which kind of list it shows.

### IPinfo API (on with a token)

On whenever an IPinfo token is in the environment, off otherwise. `--no-ipinfo` turns it off even with a token, and it never runs with `--demo` or `--offline`. This sends the addresses of the hosts you talk to, and of the routers on your paths, to a third party, `ipinfo.io`. Setting the token is the opt-in.

**What is sent:** only the public IP address, in the URL path (`https://ipinfo.io/IP/json`), for every host and hop router pewpew places or describes. The token goes in an `Authorization` header, comes only from the environment (`$IPINFO_TOKEN`, or the name given with `--ipinfo-token-env`), and is never logged, stored or shown.

- Never private, loopback, link-local, multicast or CGNAT addresses, this machine, the gateway or the WAN address.
- Answers live in their own file, `ipinfo-cache.sqlite`, beside the main database. History pruning and the sanity check never touch it. Each whole response is stored, "no location" answers too, for 30 days by default (`--ipinfo-ttl`).
- `--ipinfo-monthly-limit N` (default 150000) bounds the requests a month. pewpew stops at 95% and spreads the rest over the month. A 429 pauses all requests until the next UTC month.

A background backfill also sends every public address pewpew has already seen in the last 30 days (your traffic history, host list, saved traceroutes and lookup caches), within its own share of the budget (`--ipinfo-backfill-share`, 30% by default). `--no-ipinfo-backfill` leaves it out, so only new addresses are sent.

Details and the untested parts: [GeoIP databases](geoip.md#ipinfo-api-on-with-a-token).

### Shodan

Off unless you pass `--shodan`. A per-address query tells a third party which address you are curious about, so you opt in twice:

- `--shodan`: a lookup happens only when you click the Shodan button in a host's panel.
- `--shodan --shodan-auto`: pewpew also looks up, in the background, remote hosts that have no useful name. That means no reverse DNS, or only a generic name such as `ec2-192-0-2-1.compute-1.amazonaws.com` or one that spells out the address.

**What is sent:** only the host's IP address, in the URL path. Nothing about you, your traffic, the ports seen or your other hosts.

- Without a key, the request goes to `internetdb.shodan.io`.
- With `SHODAN_API_KEY` in the environment, it goes to `api.shodan.io`. The key travels in the query string, and pewpew redacts it from error messages.
- Requests carry the generic `pewpew-packet-map` User-Agent.

**Limits of the automatic part:**

- at most `--shodan-auto-rate` lookups per rolling hour (default 30, at most 120; the count is kept in the SQLite DB, so a restart does not reset it)
- busiest hosts first, one at a time, at least 2 seconds apart (this spacing also applies to clicks)
- global addresses only: never LAN, loopback, CGNAT, documentation or other reserved space
- one lookup per address per 7 days, whether it came from a click or the worker; answers, including "nothing known", are cached with their fetch time
- an error or HTTP 429 pauses the whole worker (5 minutes, doubling up to an hour; a 429 honours `Retry-After`); an address that fails three times is left alone for a day
- never with `--offline` or `--demo`, and `--shodan-auto` without `--shodan` is a startup error

**What pewpew does with the answer:** it treats it as a hint.

- Ports, hostnames, tags, CPEs and CVEs become a short "looks like" line and badges marked low confidence. Shodan merges reverse DNS and certificate names into its hostnames.
- A Shodan hostname names a host only when the host has no name or only a generic reverse-DNS one. A real PTR replaces it later.
- pewpew does not invent DNS records. It shows a CNAME or A record only if the source returns one, and neither InternetDB nor the host API does.
- `/api/info` shows the worker's hourly budget, never an address.

### Traceroutes

pewpew runs a traceroute when you click a host. It also traces in the background:

- only to hosts you already talk to: first the ones it can't place, then the ones whose GeoIP databases disagree, then the busiest
- 12 at a time by default (`--auto-trace N`, at most 32), and 4 more for the first 10 minutes after start (`--trace-burst SECONDS`)
- one per /24 (IPv6 /48) per refresh interval (`--trace-refresh`, an hour by default), or one per address for datacenter providers, who sell small blocks to different customers
- with a pause between starts (1.5 s, 0.5 s during the burst)

The Trace tool ([features](features.md#trace-tool)) runs a traceroute to an address or name that you type, which can be any public host, not only one you already talk to. A name is resolved by the server. Only public addresses are accepted, at most 2 run at once, one starts per 2 seconds and 30 an hour. It sends three kinds of probe at once, each as its own run of the system traceroute: UDP, TCP SYN at port 443 and ICMP echo, one probe per hop each and up to 30 hops. If nothing has reached the target when the port 443 run ends, a TCP run at port 80 follows, so one trace has at most three processes and four runs, at most 120 probes. A run stops early once it is as far as the hop where another reached the target. Background traces stay as they are: UDP, with a TCP retry when that stops short. No probe is sent with sudo; a kind your system refuses without root is named once in the log and left out. After each hop is revealed, the server pings that hop's address 4 times, 1 second apart, but only for hops of the trace you started, and without `--ping-hosts`, because you started them. Private and non-global hops and silent hops are not pinged. At most 6 echo requests run at once across all custom traces, and 160 per trace. The run and its hops stay in memory (the last 16) and never reach the SQLite file, the automatic queue or the statistics.

`--auto-trace 0` turns the background part off. The Traceroute queue action in the settings page (Data) shows the queue.

pewpew leaves its own probes (UDP, ICMP echo, TCP SYNs and the Trace tool's hop pings), and the replies to them, out of the map and totals.

#### Saved-trace check

A background thread goes over the saved traceroutes in the SQLite file 30 seconds after start, then daily. It reads and edits local data only and sends nothing. Its result is counts: one `sanity:` line in the log, and `sanity` in `/api/info`.

- **Silent hosts.** A host whose newest trace got no answer is marked with the note `no response`, and its older silent traces are deleted.
- **Odd traces.** Each other trace is placed again with the current pewpath. Ones that place nothing, or look impossible, get a note: `unplaced`, `at 0,0`, `at placeholder` or `backtrack` (the path flies far out and back). The stored hops are never rewritten, because `/api/routes` places them afresh when it reads them.
- **Deleted.** Traces to addresses that are not globally routable, traces whose hop data can't be read, and traces older than `--sanity-keep` (30 days by default).

`--sanity-dry-run` counts and logs without changing anything, and `--no-sanity` turns the check off. The `traces` table has a nullable `note` column for the marks; an older database gets it added on start.

### pewpew's own traffic

The lookups and downloads above are connections from the watched machine, so the map would show them as shots to ipinfo.io, PeeringDB, Linode and the rest. By default pewpew leaves them out of the map, the totals, the This machine and Home views, health, metrics, the hits page and the automatic traceroute queue. The switch **Settings > Data > pewpew's own traffic** (or `--show-own-lookups`) includes them.

**How it knows.** Every connection the pewpew process opens goes through Python's `socket.connect`, which pewpew wraps. It records the protocol, local address and port, and remote address and port in memory (at most 4096, forgotten after 2 idle minutes), and a packet counts as pewpew's only when all of those match. Your browser or another program talking to the same service uses a different local port, so it is shown. This covers HTTP(S) lookups and downloads, whois, CDN PoP probes and the MikroTik poller. Traceroute and ping run as separate programs: their probes and replies are matched by the target being traced, and stay hidden whatever the switch says.

**What it cannot tell apart**, so it stays on the map:

- **Name lookups, reverse DNS included.** The system resolver sends them, from the C library or a separate service (`mDNSResponder` on macOS, often `systemd-resolved` on Linux), not on a connection pewpew can name. They show as ordinary DNS traffic to your resolver.
- Traffic captured **after address translation** (for example a router's WAN side) or **inside a VPN tunnel**: the capture does not show the address and port pewpew's connection used. A mirror of the LAN side does show them.
- Connections from **other processes**, including a second pewpew on the same machine.

**History.** Hidden traffic is not thrown away: it is rolled up into its own table (`own_hits`, same retention), so the switch also changes what the hits page shows for the past. That reaches back only to the version that added it. The live map counts it from the moment you switch it on. Switching it off removes the hosts and connections that were only pewpew's; a host you also talked to yourself keeps the totals it has until it ages out. While it is included, such hosts are treated like any other: they can be saved and traced, and those saved routes remain afterwards. The choice is kept in the database.

### Active ping (opt-in)

Off unless you pass `--ping-hosts`, and never with `--demo` or `--offline`. With it on, the page may ask the server to ping a remote host that pewpew has already seen. The rules:

- one probe per host per day, of three ICMP echo requests. pewpew caches the fastest reply (or "no reply") in the SQLite DB for a day
- one probe at a time, at least 3 seconds apart, and never for private addresses
- the server pings only hosts that appeared in your traffic, not arbitrary addresses, and the endpoint needs the `X-Pewpew: 1` header
- the page only asks about busy hosts that plain GeoIP places precisely, and only when you set home yourself
- pewpew leaves its own echo requests and their replies out of the map and totals

A ping time can only rule a place out: a 20 ms reply is not from 6000 km away. It never says where a host is.

### Where home goes

Home stays in your browser. When you set it yourself, the page adds its coordinates, rounded to about 10 km, to `/api/trace`, `/api/routes` and `/api/placement` requests. The server needs them to reject hops and host places that are too far away for their reply time. It uses them for that request only and stores nothing. The page never sends a guessed home (timezone or server guess).

## What the browser loads

By default the page loads nothing from a third party. d3, topojson-client, the world map (110m, 50m and 10m) and the lake outlines are bundled in the package and served from `/vendor/`, so pewpew works offline. [vendor/README.md](../pewpew/static/vendor/README.md) lists the versions, sources and checksums.

- The 110m map loads at once, the 50m map right after, and the 10m map (about 3.6 MB, 760 KB compressed) only when you zoom in. The fine map puts small islands and cable landings on land.
- Lake outlines come from Natural Earth (public domain). pewpew draws them over the land, so the Great Lakes don't show as land.

With `--cdn` the page loads the same pinned versions from jsDelivr (`cdn.jsdelivr.net`) instead. The scripts carry SRI integrity hashes, and so do the map fetches. There is no silent fallback: with the bundled files present, nothing falls back to the CDN.

This is about the page only. The server's own lookups (cable data, RDAP, PeeringDB and the rest, above) are separate and stay as described.

## Request safety

Endpoints that trigger lookups need an `X-Pewpew: 1` header, so another website open in your browser can't make pewpew send requests. `POST /api/trace` also needs a same-origin `Origin`.

## Secrets

Secrets come from environment variables, not from the repo:

| Variable | Used for |
|---|---|
| `PEWPEW_AUTH` | the `user:pass` for the web UI (`--auth` on the command line also works) |
| `PEWPEW_MIKROTIK_PASSWORD` | the RouterOS REST user |
| `IPINFO_TOKEN` | the IPinfo API; with it set, the API is on |
| `SHODAN_API_KEY` | the Shodan API |
| `PEERINGDB_API_KEY` | optional; PeeringDB rate-limits anonymous clients, and pewpew backs off when it does |
