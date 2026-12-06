# How hosts are placed on the map

GeoIP often only knows the country, which puts US addresses on a dot in Kansas. pewpew tries better sources first.

## Sources, best first

1. **Your hints**: prefixes you pinned with `--hints` (see [Hints file](#hints-file)).
2. **Cloud regions**, from the providers' own published IP ranges: AWS, Google Cloud, Oracle, DigitalOcean and Linode. An EC2 address in `us-east-2` goes to Columbus, not to Amazon's HQ or the US centroid.
3. **CDN and anycast addresses** go to the PoP that serves you. This covers CloudFront ranges, Cloudflare, Fastly, public resolvers and big edge networks. pewpew asks Cloudflare, Fastly and CloudFront which PoP that is.
4. **Naming schemes** from [hints.json](https://github.com/worldwise001/pewpath/blob/main/pewpath/hints.json), such as Tailscale DERP relays, Apple edge names and EC2 DNS names. Then airport, CLLI or city codes in reverse-DNS names (`yto20`, `sttlwa01`, `frankfurt`).
5. **Your own traceroute's** last located hop.
6. **The RDAP registrant's address**: rough, so it's drawn as a hollow dot.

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
| `ASN` | the network has a single known site |
| `GeoIP` | the MaxMind database, with its accuracy radius in the tooltip |
| `≈country` | country only: hidden unless you show unplaced hosts |

Traceroute hops (◆) say in their tooltip how each hop was located.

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
