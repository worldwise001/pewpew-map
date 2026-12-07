# Provider datacenters, facts and badges

Reference for two things: the list of facilities where big cloud and CDN providers are present, and the facts and badges pewpew shows for an address.

pewpew keeps a read-only list of the facilities where big compute, service and CDN providers are known to be present. Read it as "this provider is in these places", never as where a host is:

- PeeringDB records the facilities where a network chose to peer. Providers also run private campuses that never appear there.
- Nothing in the list says which facility a given IP is in.

For that reason pewpew does not guess a host's datacenter from this list. It serves the list at `/api/providers`.

## Source and refresh

- **Source.** PeeringDB `netfac` (a network is present in a facility) joined to `fac` (name, city, country, coordinates).
- **Fetching.** About four requests per refresh, through pewpew's one rate-limited PeeringDB client: requests are spaced out, and a 429 pauses all of them. The shared scheduler runs it, one source at a time, and backs off after an error ([Development](development.md#reference-data-sources)).
- **Caching.** pewpew stores the raw rows in the SQLite DB, refreshes them after 7 days and rebuilds the list from them at startup.
- **Off** with `--offline` and `--demo`. `PEERINGDB_API_KEY` raises PeeringDB's limits but is not needed.

## Providers

The list is `PROVIDERS` in `pewpew/reference/providers.py`, a dict of ASN to display name:

| Provider | ASNs |
|---|---|
| AWS | 16509, 14618 |
| Google | 15169, 396982 |
| Microsoft | 8075, 8068 |
| Oracle | 31898 |
| Cloudflare | 13335 |
| Fastly | 54113 |
| Akamai | 20940, 16625 |
| Akamai Connected Cloud (formerly Linode) | 63949 |
| DigitalOcean | 14061 |
| OVHcloud | 16276 |
| Hetzner | 24940 |

To cover another provider, add its ASN to the dict. An ASN with no facilities in PeeringDB is absent from the answer.

pewpew also builds the rows into a `pewpath.datasets.Facilities` object (`by_asn`, `near`). `/api/info` reports the source's age and status under `sources`.

## `GET /api/providers`

The endpoint has the same auth and Host checks as the others.

```json
{"providers": {"16509": {"name": "Amazon (AWS)",
                          "facilities": [{"name": "Equinix DC2", "city": "Ashburn", "cc": "US",
                                          "lat": 39.043, "lon": -77.488,
                                          "url": "https://www.peeringdb.com/fac/1"}]}},
 "attribution": "Provider facilities: PeeringDB."}
```

- Keys are ASNs as strings.
- Facilities are sorted by name, and coordinates are rounded to 0.001 degrees.
- While the first fetch is pending or failing, `providers` is empty and the answer gains `loading` and `errors`.

## What an address probably is

`/api/host` answers for any public address: a host you talk to, or a router on a traceroute. Its `probable` key holds the output of `pewpath.describe_ip` for that address. The panel shows one short line per fact, with the evidence in the hover text. Hops from `/api/trace` and `/api/routes` get a `provider`, which the hop panel shows under the network.

| Fact | Evidence |
|---|---|
| `provider` | published cloud ranges, then the origin ASN (a public table in pewpath's `hints.json`; AWS 16509 and 14618 are one provider), the registry name, reverse DNS |
| `cloud` | AWS, Google Cloud, Oracle, DigitalOcean and Linode published ranges: provider, service, region |
| `exchange` | the address is inside an exchange's peering LAN (PeeringDB), which is exact |

Each fact carries a `confidence`: `high`, `medium` or `low`. A fact without evidence is absent. The data comes from three scheduler sources, `peeringdb-providers`, `peeringdb-exchanges` and `cloud-ranges`. Each is refreshed after 7 days and listed under `sources` in `/api/info`.

Every fact, with its evidence and the shape of its value: [Facts from `describe_ip`](https://github.com/worldwise001/pewpath/blob/main/docs/facts.md) in pewpath.

### Anonymizers, blocklists and network type

| Fact | Evidence |
|---|---|
| `anonymizer` | The address is on a published Tor exit or relay list (high), or on a VPN range list (medium, with the list's name). A hosting provider alone gives "datacenter address" (low), which says nothing about VPN use. |
| `reputation` | The FireHOL blocklists that list it. Level 1 has the fewest false positives, level 2 covers attacks in about the last 48 hours, and level 3 the last 30 days. pewpew says "listed", never "malicious", because blocklists have false positives, shared addresses (CGNAT, mobile) and stale entries. |
| `network_type` | `residential`, `mobile`, `datacenter` or `other` (the detail says business, education or backbone). Evidence, strongest first: Tor and VPN lists and cloud ranges, the hosting flag in pewpath's provider table, mobile carrier ASNs and reverse DNS, PeeringDB `info_type`, consumer-style reverse DNS (dynamic, dhcp, dsl, cable). |

Notes on reading these:

- Each fact's `how` gives the age of its evidence ("Tor exit list fetched 2h ago").
- A Tor exit in an access ISP is a datacenter address, not a home connection.
- An access ISP alone gives only a low-confidence "residential or business access".
- Mobile stays at medium, because mobile addresses are shared and rotate.
- `100.64.0.0/10` is carrier-grade NAT space, never a public address, so pewpew does not treat it as a signal.
- pewpew does not use the public ASN classification datasets (Stanford ASdb, CAIDA), because nobody has verified their licences for runtime download.

### Badges

Badges are the chips under a host, router or hop title. `/api/host` returns them as `badges`, and hops from `/api/trace` and `/api/routes` carry a shorter list. Each badge is `{kind, label, tone, confidence, title, detail?, href?}`.

| Badge | Meaning |
|---|---|
| `Tor exit`, `Tor relay`, `VPN: <list>`, `proxy list` | the address is on that published list |
| `listed: level N` | the FireHOL blocklists that list it |
| `datacenter address` | a hosting provider's address; says nothing about VPN use |
| provider name | the provider, prefixed `probably` at low confidence |
| `AWS us-east-1` and the like | cloud provider and region, or the service for an edge address |
| `IXP: <name>`, `probable IXP: <names>` | on an exchange's peering LAN, or a guess from two networks' shared exchanges |
| `residential`, `mobile`, `datacenter`, … | network type, with a `?` at low confidence |
| `GeoIP only` | a low-confidence place that rests on GeoIP alone |
| `edge?` | listed as an edge network by ASN, with no ping yet to confirm it |

How the page shows them:

- Cautions come first (Tor, VPN, proxy, listed), then provider, cloud, network type and exchange, then the placement badges (`GeoIP only`, `edge?`).
- A low-confidence chip is dimmed, with a dashed border.
- Click a chip for its evidence.
- At most 8 show; `+N` stands for the rest.
- You cannot colour or filter the map by badge yet.

