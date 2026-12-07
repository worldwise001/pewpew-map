# The demo

`pewpew-map --demo` runs the whole map on made-up traffic. It needs no capture permission, no tshark and no network for its own data, and it reveals nothing about the machine or network it runs on. Use it to try the page, and for every screenshot in the repo.

## What is made up

Everything the demo shows comes from one fictional world, built the same way on every run:

- **Remote addresses** are all from the documentation ranges: `192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24` and `2001:db8::/32`. Destinations are in `203.0.113.0/24` and `2001:db8:d::/64`, routers in `198.51.100.0/24` and `2001:db8:f::/64`.
- **Names** are under `example.com`, `example.net` and `example.org`, and operators' routers under `example-<operator>.net` (such as `example-telecom.net`).
- **Operators** are called Example Telecom, Example Transit, Example Cloud, Example CDN and so on, with AS numbers from the private-use block reserved for documentation (64496 to 64511).
- **Cities** are real public ones, so the map looks like a map: Toronto, Montreal, Halifax, New York, Ashburn, Chicago, Dallas, Seattle, San Jose, Miami, London, Cork, Dublin, Frankfurt, Amsterdam, Paris, Tokyo, Singapore, Sydney and Sao Paulo.
- **Home** is always downtown Toronto, never where the machine is. A `?lat=...&lon=...` in the URL or a shift-click still moves it, as it does with real traffic.
- **The LAN** is `192.168.1.0/24` with generic `demo-*` device names, and this machine shows as `demo-laptop`.

No GeoIP database, CDN PoP probe, reverse-DNS, RDAP, PeeringDB or traceroute is used for a demo address. The world answers every lookup itself.

## Traffic

The traffic follows a live capture in aggregate, not any real host:

- TCP and TLS dominate. QUIC, DNS, mDNS, ARP, SSH, STUN, NTP and WireGuard are small shares.
- Nearly all bytes are encrypted, about one TCP packet in a hundred is a retransmission, a few DNS answers fail, and an ICMP unreachable is rare.
- A few destinations carry most of the bytes and a long tail of small ones appears now and then. Every 45 seconds or so the mix shifts a little, so who is busiest changes slowly. The feed never ends.
- Inbound packets carry the TTL a real sender would have started with, less the hops to it, so the passive hop estimate works.
- It averages 60 packets a second.

`--demo-seed N` makes a run repeatable: the same number gives the same packets in the same order. Only the timestamps differ, because the clock sets them.

## Routes and the Trace tool

The world has 64 destinations. Each starts with one to three saved traceroutes, so the segment and route panes, the Home graph and the route history have something to show from the first second.

- **The way out of home** is the same for every route: two access routers in the metro whose address blocks are not announced (no AS number, and a registry record that points to the ISP's head office in Ottawa), then a named border router, then transit, then the destination's network.
- **Half of the destinations** trace through to the end with UDP probes. **A quarter** answer only to the TCP fallback, and the hops it fills in say which probe method found them. **A quarter** stay foggy: silent hops run to the 30-hop limit.
- Some transit routers are named for one city and recorded at another, as real infrastructure often is, so the placement rules have disagreements to settle. One fictional path runs Toronto, Montreal, Halifax, Cork, London.
- Round-trip time is about 0.01 ms per kilometre times a route inflation of 1.3 to 2, plus a last-mile allowance and an occasional slow ICMP reply.

The Trace tool and the background tracer work in the demo against that world. They send no probes and run no `traceroute`: the answers are generated, one hop at a time, as the real tool prints them. The Trace tool resolves only demo names (such as the ones in the host list), never the real DNS, and a name the world does not know finds nothing.

## What the demo leaves off

- It keeps no history: the database is in memory unless you pass `--db`.
- It never runs `--apps`, the saved-trace check, the IPinfo API, `--shodan-auto`, `--ping-hosts` or provider facilities. See [privacy](privacy.md).
- Reference data that is not about your traffic is still fetched when the server is online: submarine cables, IXPs and the cloud IP ranges. Add `--offline` to stop that too.

## Screenshots

Make every screenshot and demo from `--demo`, then look at the image before you commit it: nothing on screen should name a real host, LAN address or location. The built-in home is already Toronto. To show another city, pin it in the URL, for example `?lat=37.77&lon=-122.42` for San Francisco.
