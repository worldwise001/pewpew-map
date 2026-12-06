# How hosts are placed on the map

GeoIP often only knows the country, which puts US addresses on a dot in Kansas. pewpew tries better sources first.

## Sources, best first

1. **Your hints**: prefixes you pinned with `--hints` (see [Hints file](#hints-file)).
2. **Cloud regions**, from the providers' own published IP ranges: AWS, Google Cloud, Oracle, DigitalOcean and Linode. An EC2 address in `us-east-2` goes to Columbus, not to Amazon's HQ or the US centroid.
3. **CDN and anycast addresses** go to the PoP that serves you. This covers CloudFront ranges, Cloudflare, Fastly, public resolvers and big edge networks. pewpew asks Cloudflare, Fastly and CloudFront which PoP that is.
4. **Naming schemes** from [hints.json](https://github.com/worldwise001/pewpath/blob/main/pewpath/hints.json), such as Tailscale DERP relays, Apple edge names and EC2 DNS names. Then airport, CLLI or city codes in reverse-DNS names (`yto20`, `sttlwa01`, `frankfurt`).
5. **Your own traceroute's** last located hop.
6. **The RDAP registrant's address**: rough, so it's drawn as a hollow dot.

## Who decides what

[pewpath](https://github.com/worldwise001/pewpath) owns the placement logic: `place_host` takes one host's GeoIP or hint record, its ASN, the CDN PoPs that serve you, the last placed hop of a traceroute to it, a ping time and your home, and returns where the host sits and how sure that is. pewpew-map holds the host records, passes them to pewpath through `/api/placement`, draws what comes back and stacks dots that share a spot. The page adds the facts only it knows: the ping time, the route's last placed hop and your home.

Two cases come from that logic:

- **Provider networks.** AWS, Google, Microsoft, Meta, Cloudflare and a few others answer from inside their own datacenters, so a traceroute ends at the best hop before them. When GeoIP knows only the country, pewpew draws such a host at that hop, tagged `trace` and at low confidence.
- **Edge networks.** A network that the hints list as an edge network by ASN is drawn near you, but only while no ping argues against it. A reply slower than 40 ms is too slow for a nearby PoP, so the host loses the `edge` tag. Until a ping confirms it, the badge reads `edge?`.

pewpew uses the traceroute's own round trip to the host when it has no ping.

## Hosts known only by country

If none of those sources work and only the country is known, the host is not drawn on a fake centroid.

- The header shows `◌ N unplaced`.
- Click it, or press `u`, to show those hosts as hollow dots at their country's centre.

## Seeing how a dot was placed

Map labels end with a short tag, and the tooltip spells it out:

| Tag | Meaning |
|---|---|
| `PoP` | anycast/CDN address, drawn at the provider PoP that serves you |
| `anycast` | anycast address with no known PoP, drawn near you |
| `edge` | CDN edge network, drawn near you |
| `cloud` | cloud region from the provider's published ranges |
| `hint` | a hints file rule or prefix |
| `rDNS` | an airport, CLLI or city code in the reverse-DNS name |
| `trace` | the last located hop of a traceroute |
| `RDAP` | the registrant's postal address (rough; hollow dot) |
| `ASN` | the network has a single known site (from a hints file) |
| `GeoIP` | the MaxMind database, with its accuracy radius in the tooltip |
| `≈country` | country only: hidden unless you show unplaced hosts |
| `≈ping` | the GeoIP place is ruled out by a ping time from home, so the host is unplaced |

Traceroute hops (◆) say in their tooltip how each hop was located.

### GeoIP of a router is a hint

For a router, GeoIP is often the owner's registered address (a backbone router named `tor2` "in Florida") or out of date, so pewpew treats it as a weak hint. [pewpath](https://github.com/worldwise001/pewpath) gives every placed hop a confidence:

- **high**: a router name (airport, CLLI or city code), an exchange, a cloud range or a hints rule chose the place, or the name agrees with GeoIP. Drawn as a filled dot or diamond.
- **medium**: plain GeoIP, but several GeoIP databases agree (within 300 km), or a better-placed hop of the same network (ASN) is nearby. Drawn solid, with a note that a router name has not confirmed it.
- **low**: plain GeoIP of a router address, with nothing to confirm it, or databases that disagree, or a hop whose ASN differs from the one the database implies for the block. Drawn as a hollow dot or diamond, with a dim, sparse path segment. The tooltip, hop panel and trace table say "GeoIP guess". A spot is hollow only when every router there is low.

A name that clearly says where the router is beats a GeoIP fix more than 150 km away. Round-trip times can still unplace a hop of either kind: two hops cannot be further apart than light in fibre allows for their replies. Hosts you traced to are placed as before.

IPv4 space has been split up and resold, so a registered or GeoIP location often belongs to a previous owner, and neighbouring addresses (even in one /24) can be different networks in different places. Expect registry-derived places (GeoIP, RDAP) to be stale for transferred space. pewpew never infers one address's location from a neighbour or from its covering prefix.

#### Round-trip times

Replies cannot beat light in fibre, so round-trip times reject places and never create them:

- two hops cannot be further apart than their replies allow (always)
- with a home you set yourself, each hop is also bounded by its own reply time from home (a 5 ms reply is not from London)
- with `--ping-hosts`, a host's own ping time bounds its GeoIP place the same way ([privacy](privacy.md#active-ping-opt-in))

Only that physical bound is used. On real traces genuine paths reach about 70% of it, so a stretch factor would drop correct hops.

With several GeoIP databases, a spread of more than 300 km makes the place country-level, so it is hidden unless you show approximate hosts; the tooltip says how many databases agreed.

## Hints file

[hints.json](https://github.com/worldwise001/pewpath/blob/main/pewpath/hints.json) holds general, public facts:

- which ASNs are CDN edges
- naming schemes like `derpN.tailscale.com` = region N
- networks that live in one place

It ships in the [pewpath](https://github.com/worldwise001/pewpath) library, so improvements are welcome as pull requests there.

### Your own hints

To correct something specific to your setup without changing the repo, pass your own file in the same schema with `--hints my-hints.json`. For example, to pin where your VPS really is:

```json
{"prefix": {"203.0.113.7/32": {"city": "Toronto", "cc": "CA", "label": "my vps"}}}
```
