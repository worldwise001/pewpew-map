# Features

An overview of what pewpew shows and how to drive it. The full key list is in [Configuration](configuration.md#keys).

## Views

### Internet

A 3D globe or a flat map.

- Each remote host is a dot. Shots fly from home to it, following the real traceroute path when one is known.
- Each traceroute hop is a clickable ◆ showing its routers, ASNs, RTTs and the hosts routed through it.

### Home

A force-directed graph of LAN devices.

- With MikroTik switches configured, packets hop device → switch → switch → router. See [MikroTik](mikrotik.md) (untested on real hardware).
- Multicast and broadcast fan out to every member rather than flying to a group address.
- Devices are labelled by hostname, not by MAC vendor. Hostnames come from DHCP leases, mDNS, MNDP/LLDP and reverse DNS.

### Hits page

`/hits` shows what was hit over a window from 15 minutes to 7 days.

- Group by host, ASN, country, device, service or pair.
- Filter by direction.
- The history is a SQLite rollup per minute.

### Detail panel

Click anything for a live detail panel:

- names, location and how it was worked out
- ASN, network owner (RDAP) and BGP neighbours/peering (PeeringDB, RIPEstat)
- a live traceroute with IX and AS-relationship tags
- optional Shodan, plus ports, protocols, peers and recent packets

Panels for hosts, switches, exchanges, facilities and cable landings share one header: title, kind, address, coordinates and badges. Click a hop row in a traceroute to centre the map on it and open its panel. Press `Backspace` to go back.

## Colour modes

Press `c` to cycle through these:

- application (TLS, QUIC, HTTP, DNS, SSH, …)
- transport (TCP, UDP, ICMP, …)
- encryption (encrypted, plaintext, control)
- errors (resets, ICMP unreachable, DNS failures, retransmissions)
- direction (out, in, scan, LAN, transit)
- unicast, multicast or broadcast

## Homelab inbound mode

For watching what reaches services you host.

- Mark your public IPs (or DNAT targets) with `--watch 203.0.113.7=web-vm`.
- Press `i` to show only remote-initiated traffic.
- Unanswered SYNs show as scans.
- With MikroTik IPFIX NAT fields, the panel shows which internal host a DNAT'd flow was forwarded to.

## Host placement

GeoIP often only knows the country, which puts US addresses on a dot in Kansas. pewpew prefers these sources:

- cloud-region ranges
- CDN PoPs
- naming schemes in reverse DNS
- traceroutes
- a shared [hints.json](https://github.com/worldwise001/pewpath/blob/main/pewpath/hints.json), shipped in pewpath

Hosts it can only place by country are hidden. Every dot says how it was placed: labels carry a short tag (`PoP`, `cloud`, `rDNS`, `trace`, `GeoIP`, …), and the tooltip says how each host or hop was located. Details: [How hosts are placed](locations.md).

## Map display

- **Fade idle dots.** Dots that haven't been hit recently fade out. Toggle `◐ Fade idle` / `● Keep bright`, or press `d`.
- **Hub cities.** Major interconnection and cloud hubs (Ashburn, Frankfurt, Singapore, …) are marked with faint diamonds, so a dot near one reads at a glance.
- **Many hosts, one place.** Hosts at the same spot share one dot labelled `+N`. Click it to list every destination there.

## Internet infrastructure overlay

Off by default. Turn it on with `≋ Infra` or `n`.

- Submarine cables, lit up while they carry your traffic.
- Cable landing areas: small cyan diamonds, shown once you zoom in. Click one for the cables that come ashore there (click a cable to highlight just that one), exchanges and facilities within 50 km, and a link to TeleGeography's page. A landing is a town, not a station building, and which cables land there is approximate (cables whose route ends within 5 km) unless you start pewpew with `--cable-details`, which fetches each cable's own page for the exact list, RFS year, length and owners.
- Internet exchanges, drawn as amber dots sized by member count.
- The 2000 busiest interconnection facilities (datacenters), drawn as purple squares.
- Click an exchange or facility for details and its PeeringDB page.
- Long ocean crossings are routed along the most plausible undersea cable instead of a straight line. This is a guess for fun: pewpew can't see which cable a packet actually took.

## Observed backbone routes

Off by default. Turn it on with `⌁ Backbone` or `b` (the choice is remembered; `?backbone=1` forces it on).

- Thin dashed lines between places that consecutive routers of one network occupied on your saved traceroutes, coloured by network. Busier edges (more routes) are thicker and brighter. Edges inside one place, private hops and hops with no known network or place are skipped.
- These are **inferred**, not fibre paths: a traceroute shows where routers are, not the cable between them, and router places from GeoIP can be wrong. The line is a great circle between the two places.
- Click an edge to centre the map on it and open its panel: network and AS number, the midpoint's coordinates, the two ends (click one to open that location), and the routes using it. "More detail" lists the routers at the ends and the observed routing peers: networks and routers seen just before and after the edge. Click a router for the traffic through it.
- It needs traceroutes: they come from background traces (`--auto-trace`) and are not made with `--demo`, so the demo map shows no edges.

## Where the context comes from

Everything in this table is optional. `--offline` turns off everything that goes out to the network.

| What | From |
|---|---|
| city, country, ASN | MaxMind GeoLite2 `.mmdb` files, read locally |
| names | reverse DNS, DHCP leases, mDNS, MikroTik neighbours |
| network owner, peering | Team Cymru, RDAP, PeeringDB, RIPEstat |
| cloud regions | AWS, Google Cloud, Oracle, DigitalOcean and Linode published IP ranges |
| your CDN PoP | Cloudflare, Fastly and CloudFront response headers |
| cables, IXPs, facilities | TeleGeography Submarine Cable Map, PeeringDB |
| open ports, names, what a host looks like (opt-in) | Shodan InternetDB or API, on click or with `--shodan-auto` |

What each lookup sends, and how often: [Privacy and security](privacy.md).

## Grafana

pewpew has a Prometheus `/metrics` endpoint and an embeddable view (`?embed=1`). A dashboard and scrape config are in [contrib/grafana](../contrib/grafana); setup is in [Grafana](grafana.md).
