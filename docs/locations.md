# How hosts are placed on the map

GeoIP often knows only the country, which puts US addresses on one dot in Kansas. pewpew tries better sources first.

## Sources, best first

1. **Your hints**: prefixes you pinned with `--hints` (see [Hints file](#hints-file)).
2. **Cloud regions**, from the IP ranges that AWS, Google Cloud, Oracle, DigitalOcean and Linode publish. An EC2 address in `us-east-2` goes to Columbus, not to Amazon's head office or the middle of the US.
3. **The PoP that serves you**, for CDN and anycast addresses: CloudFront ranges, Cloudflare, Fastly, public resolvers and big edge networks. pewpew asks Cloudflare, Fastly and CloudFront which PoP that is.
4. **Names.** First the naming schemes in [hints.json](https://github.com/worldwise001/pewpath/blob/main/pewpath/hints.json), such as Tailscale DERP relays, Apple edge names and EC2 DNS names. Then airport, CLLI or city codes in the reverse-DNS name (`yto20`, `sttlwa01`, `frankfurt`).
5. **Your own traceroute**: the last hop pewpew could place.
6. **The registrant's postal address** from RDAP. It is rough, so pewpew draws a hollow dot.

GeoIP databases and the IPinfo API are weighed against each other separately. When several of them know an address, pewpew weights each by its age, and the freshest source with a fix sets the place: [GeoIP databases](geoip.md#which-source-sets-the-place).

## Who decides what

[pewpath](https://github.com/worldwise001/pewpath) decides where a host goes. pewpew-map collects the evidence and draws the answer.

- **pewpath** has one function for this, `place`, used for hosts and for traceroute hops alike. It takes the GeoIP or hint record, the ASN, the name, the exchange, the CDN PoPs that serve you, the best-placed hop of a traceroute before it, a round-trip time and your home. It returns the place, how sure it is and why. `place_path` does the same for every hop of a trace and then applies the checks that need the whole path.
- **The pewpew-map server** holds the host records and calls `place` through `/api/placement`, and `place_path` when it reads a saved trace.
- **The page** sends the three facts only it knows (the ping time, the route's last placed hop and your home), draws what comes back and stacks dots that share a spot.

Three cases follow from pewpath's rules:

- **Provider networks.** AWS, Google, Microsoft, Meta, Cloudflare and a few others answer from inside their own datacenters, so a traceroute ends at the best hop before them. When GeoIP knows only the country, pewpew draws the host at that hop, tagged `trace`, at low confidence.
- **Edge networks.** The hints list some networks as edge networks by ASN. These hosts have no place of their own, so pewpew does not draw them: they are listed under unknown locations (press `u`). The badge reads `edge?` until a ping confirms it. A reply slower than 40 ms is too slow for a nearby PoP, so the host then loses the `edge` tag.

- **Kansas guesses.** GeoIP databases drop a block they cannot place on Kansas City or the middle of the US. pewpew never draws a big provider's host or router there on GeoIP alone. The host is unplaced, or goes to its traceroute's last placed hop.

When pewpew has no ping for a host, it uses the round trip its traceroute measured to that host.

## Hosts known only by country

When no source places a host better than its country, pewpew does not draw it, because a dot at the country's centre would claim a place nobody knows.

- Press `u`, or use the Unplaced hosts action in the settings page (View), for the list of hosts with an unknown place: unplaced hosts, and edge or anycast boxes with no PoP known. They are never drawn and never pinged.

## Seeing how a dot was placed

Each map label ends with a short tag, and the tooltip spells it out:

| Tag | Meaning |
|---|---|
| `PoP` | anycast/CDN address, drawn at the provider PoP that serves you |
| `anycast` | anycast address with no known PoP: not drawn, listed under unknown |
| `edge` | CDN edge network: not drawn, listed under unknown |
| `cloud` | cloud region from the provider's published ranges |
| `hint` | a hints file rule or prefix |
| `rDNS` | an airport, CLLI or city code in the reverse-DNS name |
| `trace` | the last located hop of a traceroute |
| `RDAP` | the registrant's postal address (rough; hollow dot) |
| `ASN` | the network has a single known site (from a hints file) |
| `GeoIP` | the MaxMind database, with its accuracy radius in the tooltip |
| `≈country` | country only: not drawn; listed under unknown locations (press `u`) |
| `≈ping` | the GeoIP place is ruled out by a ping time from home, so the host is unplaced |

A traceroute hop (a small dot) says in its tooltip how pewpew placed it.

The host and hop panels also have a `GeoIP` section that names the database or IPinfo answer that gave the place, with its age, and lists how every source voted: [Which source sets the place](geoip.md#which-source-sets-the-place).

### GeoIP of a router is a hint

For a router, GeoIP often returns the owner's registered address (a backbone router named `tor2` "in Florida") or stale data, so pewpew treats it as a weak hint. [pewpath](https://github.com/worldwise001/pewpath) gives every placed hop a confidence:

- **high**: a router name (airport, CLLI or city code), an exchange, a cloud range or a hints rule chose the place, or the name agrees with GeoIP. pewpew draws a filled dot.
- **medium**: plain GeoIP that something supports. Either several GeoIP databases agree within 300 km, or a better-placed hop of the same network (ASN) is nearby. pewpew draws it solid and notes that no router name confirms it.
- **low**: plain GeoIP of a router address that nothing confirms. Databases that disagree count as low, and so does a hop whose ASN differs from the one the database implies for the block. pewpew draws a hollow dot and a dim, sparse path segment. The tooltip, hop panel and trace table say "GeoIP guess". A spot is hollow only when every router there is low.

A name that clearly says where the router is beats a GeoIP fix more than 150 km away. Round-trip times can still unplace a hop at any confidence, because two hops cannot be further apart than light in fibre allows for their replies.

pewpew never infers one address's place from a neighbour or from its covering prefix. IPv4 space has been split up and resold, so a registered or GeoIP location often belongs to a previous owner, and neighbours in one /24 can be different networks in different places. Expect places that come from registry data (GeoIP, RDAP) to be stale for transferred space.

#### Round-trip times

A reply cannot beat light in fibre, so round-trip times reject places and never create them. pewpew applies three checks:

- Always: two hops cannot be further apart than their replies allow.
- When you set home yourself: each hop's own reply time bounds its distance from home. A 5 ms reply is not from London.
- With `--ping-hosts`: a host's ping time bounds its GeoIP place the same way ([privacy](privacy.md#active-ping-opt-in)).

pewpew uses only that physical bound. Real paths come within about 70% of it, so a stricter factor would drop correct hops.

When several GeoIP databases place an address more than 300 km apart, pewpew treats the place as country-level and does not draw the host; it is listed under unknown locations (press `u`). The tooltip says how many databases agreed.

## Where a place came from, in the API

Every place the server sends carries the source that gave it. This holds for the `geo` of a host (in the feed, in `/api/host`) and of a traceroute hop (in `/api/trace` and `/api/routes`). The panels' `GeoIP` section reads these fields.

| Field | Meaning |
|---|---|
| `geo_src_name` | the source that gave the place: `IPinfo API`, `IPinfo database`, or a database's type such as `GeoLite2-City`. When a rule decided instead of a database: `hints file`, `cloud provider range`, `CDN range`, `anycast range`, `country centre`, `hostname rule`, `network's one site`, `registry address`. For a hop that pewpath moved, pewpath's own words, such as `hint: Hurricane Electric site code` |
| `geo_src_kind` | `live` (an IPinfo answer fetched within the last hour), `cached-live` (an older cached IPinfo answer), `file` (a database) or `rule` (not from a source, so it has no age) |
| `geo_src_age` | seconds since the API fetch, or since the file's build date. `null` for a rule or an unknown age |
| `geo_fix` | the same source as a label, such as `IPinfo (live, 2 days)` or `GeoLite2-City (built 14 months ago)` |
| `geo_votes` | one entry per source that knew the address: `source`, `kind`, `age` (seconds), `lat`, `lon`, `city`, `radius`, `cc`, `label`, `weight`, `db` (the file name), `radius_assumed` and `chosen` (true for the vote that set the place) |

`radius_assumed` is true on a vote, and on the host record when that vote set the place, when IPinfo gave no radius and pewpew's default stands in for it. The votes table shows such a radius as "assumed".

`geo_disagree_km` is the largest distance in km between any two sources' fixes, present whenever they are more than 300 km apart. No vote is `chosen` when a rule overrode the databases, and a host placed by a rule normally has no votes. The fields hold only values derived from the databases and API answers already used: no raw responses and no token. How the sources are ranked: [Which source sets the place](geoip.md#which-source-sets-the-place). A saved trace keeps the `geo` it was saved with, but it is not shown that way: every time `/api/trace` or `/api/routes` serves a trace, saved or still running, each public hop's `geo` is refreshed from the current lookup before pewpath places the path, so the path table, the map and the hop's own panel agree. Nothing saved is rewritten. A hop whose lookup finds nothing keeps its saved `geo`, and an address whose IPinfo answer arrives later is picked up on the next read.

A served trace also follows where pewpath placed each hop, not its GeoIP record. When the two disagree, for example a hop placed "at best prior hop" because every listed site of its network is out of ping range, the hop takes the placed point, and the previous hop's city, and the path is drawn again from that. A hop judged unplaced keeps its record only as `geo_rejected` and is not drawn. The `full` path in `/api/routes` and the city in the Home graph's `chain` follow the placement too (a hop with no city if unplaced). Reading rewrites nothing.

## Hints file

[hints.json](https://github.com/worldwise001/pewpath/blob/main/pewpath/hints.json) holds general, public facts:

- which ASNs are CDN edges
- naming schemes like `derpN.tailscale.com` = region N
- networks that live in one place

It ships in the [pewpath](https://github.com/worldwise001/pewpath) library, so send improvements there as pull requests.

### Your own hints

To correct something specific to your setup, write your own file in the [same format](https://github.com/worldwise001/pewpath/blob/main/docs/hints-format.md) and pass it with `--hints my-hints.json`. This one pins a VPS to Toronto:

```json
{"prefix": {"203.0.113.7/32": {"city": "Toronto", "cc": "CA", "label": "my vps"}}}
```
