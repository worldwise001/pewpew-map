# Provider datacenters

pewpew keeps a read-only list of the facilities where big compute, service and CDN providers are known to be present. It is the data side of "which datacenter could this provider's host be in".

It is a list of **candidates**, not a placement. PeeringDB records the facilities where a network chose to peer. Providers also run private campuses that never appear there, and nothing in the list says which facility a given IP is in. Treat it as "this provider is known to be in these places", for example to bound a guess made from round-trip times or to explain a GeoIP hint. Never treat it as a precise location.

## Source and refresh

- PeeringDB `netfac` (network present in a facility) joined to `fac` (name, city, country, coordinates), fetched through the same rate-limited PeeringDB client as everything else (spaced requests, a 429 pauses all of them).
- About four requests per refresh. The raw rows are cached in the SQLite DB, refreshed after 7 days and rebuilt at startup. The shared refresh scheduler (see [Development](development.md#reference-data-sources)) does the fetching: serial, with backoff after an error.
- Off with `--offline` and `--demo`. `PEERINGDB_API_KEY` raises PeeringDB's limits but is not needed.

## Providers

The curated list is `PROVIDERS` in `pewpew/providers.py` (ASN to display name): AWS (16509, 14618), Google (15169, 396982), Microsoft (8075, 8068), Oracle (31898), Cloudflare (13335), Fastly (54113), Akamai (20940, 16625), Linode (63949), DigitalOcean (14061), OVHcloud (16276) and Hetzner (24940). An ASN with no facilities in PeeringDB is simply absent from the answer. Add an ASN to the dict to cover another provider.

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

