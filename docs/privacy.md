# Privacy and security

**Data on disk.** pewpew sees your traffic. History stays in a local SQLite file (`~/.local/share/pewpew/pewpew.sqlite` by default).

**Network access.** The server listens on `127.0.0.1` only unless you pass `--bind`, and warns if you bind wider without `--auth`.

**Outbound lookups**, all switched off by `--offline`:

- reverse DNS through your resolver
- Team Cymru whois (ASNs)
- rdap.org (owners)
- PeeringDB and RIPEstat (peering)
- Cloudflare, Fastly and CloudFront (once an hour, to learn your nearest PoP; Cloudflare's reply also tells pewpew your public IP, which stays on the server and is only used to place home)
- AWS, Google Cloud, Oracle, DigitalOcean and Linode published IP-range lists (once a day, cached in the SQLite DB)
- TeleGeography's Submarine Cable Map and PeeringDB (once a week, cached; the cable data is CC BY-NC-SA 3.0 and is fetched, never bundled, with attribution in the UI)
- traceroute: when you click a host, and in the background (`--auto-trace`, 2 at a time by default) to the busiest hosts you already talk to, one per /24 (IPv6 /48) per day, with a pause between starts. `--auto-trace 0` turns the background part off. The `↯` button in the header shows the queue; pewpew's own probes and the replies from hop routers are left out of the map and totals.
- Shodan InternetDB or API (only with `--shodan`)

The browser also loads d3 and the world map from jsDelivr.

**Request safety.** Endpoints that trigger lookups need an `X-Pewpew: 1` header, so other websites can't make your pewpew send requests.

**Secrets.** Secrets come from environment variables, never from the command line or the repo: `PEWPEW_AUTH`, `PEWPEW_MIKROTIK_PASSWORD`, `SHODAN_API_KEY`, `PEERINGDB_API_KEY` (optional; PeeringDB rate-limits anonymous clients, and pewpew backs off when it does).
