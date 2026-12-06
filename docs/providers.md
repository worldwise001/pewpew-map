# Provider datacenters

pewpew keeps a read-only list of the facilities where big compute, service and CDN providers are known to be present. It is the data side of "which datacenter could this provider's host be in".

It is a list of **candidates**, not a placement. PeeringDB records the facilities where a network chose to peer. Providers also run private campuses that never appear there, and nothing in the list says which facility a given IP is in. Treat it as "this provider is known to be in these places", for example to bound a guess made from round-trip times or to explain a GeoIP hint. Never treat it as a precise location.

## Source and refresh

- PeeringDB `netfac` (network present in a facility) joined to `fac` (name, city, country, coordinates), fetched through the same rate-limited PeeringDB client as everything else (spaced requests, a 429 pauses all of them).
- About four requests per refresh. The raw rows are cached in the SQLite DB, refreshed after 7 days and rebuilt at startup. The shared refresh scheduler (see [Development](development.md#reference-data-sources)) does the fetching: serial, with backoff after an error.
- Off with `--offline` and `--demo`. `PEERINGDB_API_KEY` raises PeeringDB's limits but is not needed.

## Providers

The curated list is `PROVIDERS` in `pewpew/providers.py` (ASN to display name): AWS (16509, 14618), Google (15169, 396982), Microsoft (8075, 8068), Oracle (31898), Cloudflare (13335), Fastly (54113), Akamai (20940, 16625), Akamai Connected Cloud, formerly Linode (63949), DigitalOcean (14061), OVHcloud (16276) and Hetzner (24940). An ASN with no facilities in PeeringDB is simply absent from the answer. Add an ASN to the dict to cover another provider.

The same rows are built into a `pewpath.datasets.Facilities` (`by_asn`, `near`) for later inference; `/api/info` reports the source's age and status under `sources`.

## `GET /api/providers`

Same auth and Host checks as the other endpoints.

```json
{"providers": {"16509": {"name": "Amazon (AWS)",
                          "facilities": [{"name": "Equinix DC2", "city": "Ashburn", "cc": "US",
                                          "lat": 39.043, "lon": -77.488,
                                          "url": "https://www.peeringdb.com/fac/1"}]}},
 "attribution": "Provider facilities: PeeringDB."}
```

Keys are ASNs as strings; facilities are sorted by name and coordinates are rounded to 0.001 degrees. While the first fetch is pending or failing, `providers` is empty and `loading` and `errors` are added.

## What an address probably is

`/api/host` adds `probable`, the output of `pewpath.describe_ip` for a remote host, and the host panel shows one short line per fact (the evidence is in the hover text). Hops from `/api/trace` and `/api/routes` get a `provider`, shown under the network in the hop panel.

| Fact | Evidence |
|---|---|
| `provider` | published cloud ranges, then the origin ASN (a public table in pewpath's `hints.json`; AWS 16509 and 14618 are one provider), the registry name, reverse DNS |
| `cloud` | AWS, Google Cloud, Oracle, DigitalOcean and Linode published ranges: provider, service, region |
| `exchange` | the address is inside an exchange's peering LAN (PeeringDB), which is exact |
| `datacenter` | candidate facilities of the provider near the place, never a single claim |

Each fact carries a `confidence` (`high`, `medium`, `low`). GeoIP stays a weak hint: it is often stale and IPv4 space is resold, so a datacenter list built on GeoIP alone is `low`. Facts without evidence are absent. The data comes from three scheduler sources: `peeringdb-providers`, `peeringdb-exchanges` and `cloud-ranges`, all refreshed after 7 days and shown under `sources` in `/api/info`.

### Anonymizers, blocklists and network type

| Fact | Evidence |
|---|---|
| `anonymizer` | the address is on a published Tor exit or relay list (high), or a VPN range list (medium, with the list's name). A hosting provider alone gives "datacenter address" (low): it says nothing about VPN use |
| `reputation` | which FireHOL blocklists list it (`level 1`: fewest false positives; `level 2`: attacks in about the last 48 hours; `level 3`: the last 30 days). Worded "listed", never "malicious": blocklists have false positives, shared addresses (CGNAT, mobile) and stale entries |
| `network_type` | `residential`, `mobile`, `datacenter` or `other` (business, education, backbone in the detail). Strongest first: Tor/VPN lists and cloud ranges, the hosting flag in pewpath's provider table, mobile carrier ASNs and reverse DNS, PeeringDB `info_type`, consumer-style reverse DNS (dynamic, dhcp, dsl, cable...). An access ISP alone is only a low-confidence "residential or business access", and mobile addresses are shared and rotate, so they stay at medium |

Evidence ages are in each fact's `how` ("Tor exit list fetched 2h ago"). A Tor exit in an access ISP is a datacenter address, not a home connection. `100.64.0.0/10` is carrier-grade NAT space, never a public address, so it is not a signal. Public ASN classification datasets (Stanford ASdb, CAIDA) are not used: their licences were not verified for runtime download.

### Badges

`/api/host` also has `badges` (and hops from `/api/trace` and `/api/routes` have a short one): chips under the host or hop title, each `{kind, label, tone, confidence, title, detail?, href?}`. Cautions (Tor, VPN, listed, GeoIP only, `edge?`) come first, then provider, cloud and network, then placement quality. The two placement badges are `GeoIP only` (a low-confidence place that rests on GeoIP alone) and `edge?` (listed as an edge network by ASN, with no ping yet to confirm it). Low-confidence chips are dimmed with a dashed border and say "probable" or "possible". Click a chip for its evidence; at most 8 show, with "+N" for the rest. Colour-by and filter by badge are not implemented.

