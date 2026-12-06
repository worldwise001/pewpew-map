# Features

An overview of what pewpew shows and how to drive it. The full key list is in [Configuration](configuration.md#keys).

## Views

### Internet

A 3D globe or a flat map.

- Each remote host is a dot. Shots fly from home to it, and follow the traceroute path when pewpew knows one.
- Each traceroute hop is a ◆. Click it for its routers, networks, round-trip times and the hosts routed through it.

### Home

A force-directed graph of LAN devices.

- With MikroTik switches set up, packets hop device → switch → switch → router. See [MikroTik](mikrotik.md) (untested on real hardware).
- Multicast and broadcast packets fan out to every member, not to a group address.
- Labels show hostnames, not MAC vendors. Hostnames come from DHCP leases, mDNS, MNDP/LLDP and reverse DNS.
- Any node can be dragged: devices, switches, ISP routers, the router, `WAN` and the network cloud nodes and `Other`. The node is held while you drag, the layout warms up gently, and the node stays where you drop it, even when the graph is rebuilt. Double-click a dropped node to release it: the router and `WAN` go back to their places, an ISP-side node springs back to its tree spot, and a LAN node floats again. A press without movement is still a click, and dragging empty space still pans.
- Out of the house, the graph continues to the right of the gateway through the routers seen on your saved traceroutes. It appears once saved routes exist (`--auto-trace`), so the demo shows none.
  - **WAN.** A synthetic `WAN` node sits between the gateway and the first ISP hop, so the router has one link out: the router links only to `WAN`, and everything beyond hangs off it (the ISP hop chain, the network cloud nodes and `Other`). It is drawn as a home glyph in a dashed ring, labelled `WAN · <public address>` when the address is known, such as `WAN · 203.0.113.7`. The router and the WAN node are pinned, with WAN a fixed distance beyond the router towards the Internet side, so the pair keeps the layout steady when the graph is rebuilt. The ISP side is laid out as a tree (see Layout below), and the LAN devices and switches float. Dragging the router carries WAN with it unless you placed WAN by hand. Its tooltip gives that address, the ISP's name and ASN, and "from your public IP (a guess behind CGNAT/VPN)", and says it is not a router. Click it to open the Home panel, scrolled to "Where traffic leaves it", with the ISP sections. The address comes from the machine's own host detail (`wan_ip`, from the server's CDN trace) and is shown only in your own browser. It also seeds the ISP guess. The link between the router and `WAN` is a solid sky-blue line at full opacity, so it stands out from the dim hop links; its width follows traffic. The other links on the way out also brighten with traffic. Packets pass through the WAN node, including those for `Other` (device → router → WAN → `Other`).
  - **Your ISP's routers.** Each router is one node, merged by address, linked in TTL order and labelled `network name · IP`. A network with no ASN (unannounced) is kept, dimmed, and tagged `unannounced` in its label and tooltip. Hops that never replied are bridged without placeholder nodes. The graph reads every router that answered, in TTL order, not only the ones with a place (`/api/routes` sends them as each route's `chain`), so your ISP's unannounced and unplaced routers appear in order between `WAN` and the first network beyond it.
  - **Collapsed runs.** A long single-path run of 3 or more routers collapses into one `n routers` node. Click it to expand. A run never collapses across a change of network.
  - **Where your ISP ends.** A hop belongs to your ISP when it has the ISP's ASN, when it is unannounced (no ASN and not on an exchange), or when its network name is in the ISP's family. Your ISP's stretch is the leading such hops. After it the graph draws one cloud node per first network beyond the ISP, labelled by the network alone, such as `Example Transit Ltd (AS64496)`. That network's later hops are not drawn. Hover a node to see where the route entered it (city, router, TTL range), with the destination count on a second line. Which ISP it is follows the same rules as the Home panel.
  - **Other.** `Other` is one more cloud node: the catch-all for every destination that goes through none of the named first-network clouds, plus routes with no usable hop and routes that never left your ISP's own routers. It is a leaf like the other clouds and hangs off `WAN`. Click any cloud, `Other` included, to open the route chooser for the routes through it. The older single `☁` Internet node appears only before the ISP graph exists, when no ISP is known or there are no saved routes. The exchange, transit, peer and cloud / CDN grouping appears only in the "Where traffic leaves your ISP" part of the Home panel.
  - **Packets.** Animated packets travel device → gateway → your ISP's hop nodes in order → the network's cloud node, and each hop flashes as they pass. A destination with no saved path stops at the gateway. With no ISP graph yet, packets go straight to `Other`.
  - **Layout.** The ISP side (hop nodes, cloud nodes and `Other`) is a tree rooted at the pinned `WAN` node, growing to the right.
    - Each node hangs from its busiest incoming link. Siblings run busiest first, then by id. Clouds are the leaves, and collapsed `n routers` nodes stay on the trunk.
    - Hop and cloud nodes are held at their tree spot. LAN devices, switches and the router stay force-directed and keep out of the tree's band, to the left of the `WAN` column.
    - Spacing between levels and siblings shrinks, down to a floor, so a wide tree fits the view. In a crowded graph, small routers (fewer than 5 routes) are named on hover, clouds are named to their right, and hop labels alternate above and below.
    - A link's length follows its recent traffic: from 1.3 times the base length for an idle link down to 0.7 times for the busiest, scaled by log and rounded to five steps. Its strength rises to 1.5 times.
    - The layout is recomputed on each rebuild, but nodes move only when the set of nodes or their order changes, or a link moves to another traffic step.
  - **Using it.** Click a hop or a network cloud node to open the route chooser for the destinations behind it. Hover for a tooltip. You can drag any node (see above). The graph refreshes every 15 seconds and when routes load.
- A device whose MAC has no known vendor shows just the first three octets, such as `a4:83:e7`, under its name, in its tooltip and in the MAC row of its panel. A locally administered MAC (second hex digit of the first octet is 2, 6, a or e: randomised or virtual) gets a lock in front, `🔒 a2:5c:91`, because its prefix does not name a maker. Hover the lock for that explanation. A known vendor shows by name.
- A device's MAC follows what the packets show. For a local device (this machine, the gateway or a host you own) pewpew reads the source MAC of packets it already sees, with no probing or scanning. A different MAC replaces the current one only after 3 sightings in a row from the same IP, so a single odd packet can't flip it, and the router's MAC never counts as another host's. The vendor comes with the new MAC, and a vendor that arrives late for the same MAC is filled in. When the MAC changes, the device panel gets a "MAC changed" row such as `changed · was 🔒 02:11:22, then a4:83:e7 Acme`, listing up to 3 earlier prefixes, newest first, in the same format. Each host keeps its last 4 MACs. pewpew does not link IPv6 or privacy-rotating addresses by hostname.

### Hits page

`/hits` shows what was hit over a window from 15 minutes to 7 days.

- Group by host, ASN, country, device, service or pair.
- Filter by direction.
- pewpew stores the history in SQLite, rolled up per minute.

### Detail panel

Click anything on the map to open its panel. A host's panel shows:

- its names, its place and how pewpew worked the place out
- its network: ASN, owner (RDAP), BGP neighbours and peering (PeeringDB, RIPEstat)
- a live traceroute, tagged with exchanges and AS relationships
- ports, protocols, peers and recent packets, plus Shodan if you enabled it

Every panel has the same header: title, kind, address, coordinates and badges.

In a host's panel, Recent packets is always the last block, below everything else, and sits at the bottom of the panel when the panel is shorter than the window.

Badges are the small chips under the title:

- **Role.** What the node is on your traffic: `destination`, `hop`, `anycast`, `CDN PoP`, `edge`, or the port of a member router at an exchange. A node can have several, such as `destination, hop`.
- **Facts.** Evidence-backed chips about the address: provider, cloud, network type, Tor or VPN, blocklists, how it was placed. Hover for the evidence, click to show it in place. See [Provider datacenters](providers.md).
- **Protocols.** The protocols seen with this host (TLS, QUIC, DNS, …), busiest first, up to six.

A port in the Ports list or the lists below carries a mark for what was seen on it: 🔒 all of it encrypted, ❗ some of it in the clear, ❓ encryption unknown. Hover for the packet count. That holds for hosts, routers, switches, exchanges, facilities, cable landings, seen links and busy routes.

A router on a traceroute opens the same panel as a host, because pewpew looks it up the same way. It has no traffic of its own, so its panel shows the traffic of the hosts routed through it and its routing peers: the routers seen just before and after it on your saved traceroutes.

To move between panels:

- Click a hop row in a traceroute to centre the map on that place and open its panel.
- Click `details ›` next to a router to open the router.
- Press `Backspace` to go back, and `Esc` to close.

## Likely app

Off by default. With `--apps`, pewpew shows, for this machine's own connections, a guess such as "probably Google Chrome (also Slack)":

- on a host's page, as a row of chips directly under the protocol badges
- in the stacked spot list and the "traffic through here" table of a router
- as a "likely app" column in the route chooser and in a hop panel's route list, once any listed destination has a guess

Hover a chip to see each app with its packet count and when it was last seen, plus the caveats below.

pewpew polls the operating system's socket table every 3 seconds (`lsof` on macOS, `ss -tunp` on Linux) and matches each packet on protocol, local port, remote address and remote port. Without `--apps` nothing polls the socket table and no chips or columns appear. At start, pewpew prints an `apps:` line saying whether it is on.

It is a guess:

- Only this machine's connections can be attributed, not other devices on the LAN.
- A connection that lasts under about 3 seconds is missed, and so is unconnected UDP (DNS, mDNS, QUIC listeners), which has no remote end to match.
- An entry lingers 15 seconds after its socket closes, so a new connection on a reused port can be named wrongly.
- On Linux, `ss` may need privileges to show other users' processes.
- Helper processes are merged into their app.
- It runs only with the live `tshark` source, not with `--demo` or a `-r` replay, even with `--apps`.

Process names stay in memory: [Privacy and security](privacy.md#likely-app).

## Colour modes

Press `c` to cycle through these:

- application (TLS, QUIC, HTTP, DNS, SSH, …)
- transport (TCP, UDP, ICMP, …)
- encryption (encrypted, plaintext, control)
- errors (resets, ICMP unreachable, DNS failures, retransmissions)
- direction (out, in, scan, LAN, transit)
- unicast, multicast or broadcast

## Homelab inbound mode

Use this to watch what reaches the services you host.

- Mark your public IPs (or DNAT targets) with `--watch 203.0.113.7=web-vm`.
- Press `i` to show only remote-initiated traffic.
- Unanswered SYNs show as scans.

## Host placement

GeoIP often knows only the country, which puts US addresses on one dot in Kansas. pewpew prefers these sources:

- cloud-region ranges
- CDN PoPs
- naming schemes in reverse DNS
- traceroutes
- a shared [hints.json](https://github.com/worldwise001/pewpath/blob/main/pewpath/hints.json), shipped in pewpath

pewpew hides hosts it can place only by country. A host with no known place at all is never drawn, not even at a parking spot on the map, and nothing that depends on a place (its dot, its saved route, its highlight in the Home panel) is drawn for it. It is listed under `◌ N unknown` instead. Every dot says how pewpew placed it: the label ends with a short tag (`PoP`, `cloud`, `rDNS`, `trace`, `GeoIP`, …) and the tooltip gives the evidence. Details: [How hosts are placed](locations.md).

## Map display

- **Fade idle dots.** Dots that haven't been hit recently fade out. Toggle `◐ Fade idle` / `● Keep bright`, or press `d`.
- **Hub cities.** Faint rings mark the big interconnection and cloud hubs (Ashburn, Frankfurt, Singapore, …), so you can tell at a glance that a dot sits near one.
- **Many hosts, one place.** Hosts at the same spot share one dot labelled `+N`. Click it to open the stacked spot panel (below).
- **Lit city labels.** A city that traffic is passing through now (a host that was hit recently, or a router on a path to one) is labelled brightly with its airport code in front, such as `KORD Chicago`: the ICAO code where there is one, else the IATA code. Lit cities always get a label; quiet ones are labelled only where there is room. This applies to the flat map and the globe.

### Stacked spot panel

The panel for a spot with several nodes is titled with the city, followed by its IATA and ICAO codes as badges when the city has them. Under the title it says how many nodes are there and how they were placed.

- **Hosts.** One row per destination: name, address, ASN and owner, how it was placed, when it was last seen, and its ports with the 🔒 / ❗ / ❓ marks. A ● marks a host with traffic now.
- **Routers.** One row per traceroute hop at the spot: name, address, ASN, hop number and when it was last traced.
- Click a row to open that node. Rows keep their order while the panel is open, and newcomers go last, so rows don't move under the pointer.

## Cables and exchanges overlay

Off by default. Turn it on with `≋ Cables & IXPs` or `n`.

It draws four things:

- **Submarine cables.** Drawn as dashed lines, because the routes are a best guess: the public cable data is approximate, and a path that bounces along a cable is only the closest plausible one. A cable lights up while it carries your traffic.
- **Cable landings.** Small cyan dots, shown once you zoom in.
- **Internet exchanges.** Amber dots, sized by member count.
- **Facilities.** Purple squares for the 2000 busiest interconnection datacenters.

Click an exchange or facility for its details and its PeeringDB page.

Click a landing for the cables that come ashore there, the exchanges and facilities within 50 km, and a link to TeleGeography's page. Click a cable in that list to highlight it alone. Two limits apply:

- A landing is a town, not a station building.
- The cable list is a guess: it holds the cables whose route ends within 5 km. Start pewpew with `--cable-details` to fetch each cable's own page instead, which gives the exact list plus the RFS year, length and owners.

With the overlay on, a shot that crosses an ocean follows the most plausible submarine cable instead of a straight line. This is a guess for fun: pewpew can't see which cable a packet took.

## Seen links

Off by default. Turn it on with `⌁ Seen links` or `b`. pewpew remembers the choice, and `?backbone=1` in the URL forces it on.

It shows where each network carried your traffic between cities, as far as your saved traceroutes can tell.

- **What an edge is.** When two consecutive routers of one network sit in different places on a traceroute, pewpew draws a thin, faint dashed line between those places, coloured by network, as a backdrop under everything else. An edge used by more routes is a little thicker and brighter.
- **What is skipped.** Edges inside one place, private hops, and hops with no known network or place.
- **Edges are inferred, not fibre paths.** A traceroute shows where routers are, not the cable between them, and a router's GeoIP place can be wrong. The line is a great circle between the two places.
- **It needs traceroutes.** They come from background traces (`--auto-trace`), which never run with `--demo`, so the demo map shows no edges.

Click an edge to centre the map on it and open its panel. The panel shows the network and its AS number, the midpoint's coordinates, the two ends and the routes that use the edge. Click an end to open that place. "More detail" lists the routers at each end and the routing peers: the networks and routers seen just before and after the edge. Click a router for the traffic through it.

## Saved routes

A trace that timed out (30 hops with no reply, or no hop with a place) still counts: the host is joined to home directly, so a gap in the trace never leaves a host unconnected. Packets only travel once a host's traceroute is saved: until then nothing animates for it, rather than cutting straight across the map. They follow the traced line leg by leg, through every placed hop, not just one dot per city.

A route is never drawn to a host with no known place: it stops at the last placed hop.

Every saved traceroute stays on the map as a thin, faint line, whether or not its host has traffic now or is selected. Shared stretches are drawn once. Once you zoom in, small arrowheads show who started the connection: away from home for hosts you connected out to, toward home for hosts that connected in (it follows which direction has more packets).

Dots grow with the packets that hit them in a sliding window of about a minute (an exponential decay with a 45 s time constant): a host, and a router on the path to busy hosts, swells while traffic flows and shrinks when it stops. Zoomed out they are points; they open up into circles as you zoom in.

Every saved route is traced again once it is older than "refresh every route" (an hour by default, or 6 hours or a day), busy or not. Paths with live traffic are traced again on a timer (every 10 minutes by default; `--retrace-active` or the settings panel's "re-trace busy paths" sets it: refresh only, 10, 15 or 30 min, hourly, every 2 hours). A busy path is never traced less often than the refresh interval says. "Live" means a packet in the last 10 minutes. Quiet hosts keep the refresh interval, and one trace still stands for a whole /24.

## Picking a route

Saved routes (the `r` key, on by default) can be hovered and clicked on the globe and the flat map. Dots, hop dots and infrastructure win over a line under the pointer.

- **Hover** a line to highlight the whole route. The tooltip shows the host, its network, the hop and router counts, inbound or outbound, and when it was traced.
- **Click** a line that one route uses to open that host's page. Click a line shared by several routes to open the route chooser.
- **Route chooser.** One row per route: destination name and address, network, hops and routers, in or out, and how long ago it was traced and last seen, most recently seen first. The stretch every listed route has in common is drawn bright. A line above the list says where that stretch starts and ends, such as `Home → Johannesburg · Gateway Communications (AS31713)`: each end is Home or a place with up to two networks there. Under it come the hop numbers the stretch covers (`hops 4–9`), the stretch's length (the sum of the great-circle distances of its segments) and the number of distinct public routers the listed routes show at the stretch's own places. An "in stretch" column gives each route's own hop range there (`hop 4–9`, or one number for a single hop). The numbers are the saved hops' TTLs at the stretch's own places, so they can differ between routes. The header also has a `before:` and an `after:` line. `before:` is the nearest answered hop ahead of the stretch (network, address, city and hop number), or `Home (hops 1-N private or unplaced)` when there is none. `after:` is the nearest answered hop past it, or `destination` when the route ends inside the stretch. Unanswered hops are counted from gaps in the hop numbers and shown as `(via N unanswered hops)`. When the routes differ after the stretch, the header shows the most common one plus `+N others` and `k of n routes`, and the list gets an "after the stretch" column with each route's own next hop. Hover a row to draw its whole route. Click a row to open the host and its trace. A hop dot's panel ends with the same list, titled "Routes through here".
- **Hosts with no place** are neither drawn nor listed.

### Your ISP and where traffic leaves it

The Home panel, the panel of your own machine, shows how your routes leave your ISP. It has three parts and needs saved traceroutes (`--auto-trace`), so the demo shows nothing.

- **Your ISP.** Its ASN and name, and how pewpew found it. In order: an ASN you set (`correct…` asks for one, saved in the browser; leave it empty for automatic), then the ASN of this machine's public IP, then the network of the first public router on most saved routes. All of these are guesses, and wrong behind a VPN, CGNAT or hidden hops.
- **Inside it.** A tree, in path order, of your ISP's own routers, grouped by network and city like [route bundles](#route-bundles), with destination and packet counts. Click a branch to light its routes on the map and open the route chooser. The arrow folds a branch.
- **Where traffic leaves it.** The first network after your ISP, grouped as `exchange`, `transit`, `peer`, `cloud / CDN` and `other`. Each group lists every network in it, busiest first, with nothing cut off. A row reads "N dest · N pkts" before the network name, then a grey tag `kind · evidence (n routers)`. Hover the tag, or open the row's arrow, for the full explanation. A network appears under exactly one kind, with its cities merged under it. Click a group or a network to list the destinations behind it, and click a row to open that host.
  - **Evidence, strongest first.** (1) An exchange address: the router sits on an IXP range, so `exchange`. (2) A BGP relationship saved on the hop from RIPEstat: upstream means `transit`, neighbour or downstream means `peer`; "not adjacent" is ignored. (3) The network's type badge: backbone is `transit`, datacenter or content is `cloud / CDN`, ISP or cable is `peer`. (4) A hosting provider's address is `cloud / CDN`. With none of these the kind is `other`, tagged "no evidence".
  - **One kind per network.** Every router seen in the network votes with its own evidence. The strongest evidence present decides, and within that strength the most common kind wins.

Limits:

- The kinds are guesses. `transit` and `peer` are not read from any contract or from full BGP data.
- Packet counts are what this page has seen since it loaded, so they restart on reload.
- Saved routes often hold none of your ISP's routers, because those hops weren't saved. Such a route counts as leaving at the first network seen.
- A route with no usable hop is not listed.

## Route bundles

`☰ Route bundles` (in the settings panel) lists the routers of each network in each city, across every saved traceroute, one row per network and city. A dozen routers of one ISP in one city read as one way out.

- **Your ISP first.** The network of the first public router that most routes cross is taken as yours, and its bundles lead the list, marked "your ISP". The rest follow by how close to home they sit.
- **Columns.** Routers in the bundle, the hop range they appear at, their round-trip range, and how many destinations' routes cross them.
- **Click a row** to fly to the bundle and open its routers.
- **Limits.** Routers with no network, and private addresses, are left out. A router with no place shows as "unplaced". It needs saved traces (`--auto-trace`), so the demo shows nothing.

## Busy routes

Off by default. Turn it on with `▬ Busy routes` or `t`; `?trunks=1` forces it on. `☰ Busy route list` (both buttons are in the settings panel) opens the list.

A busy route (a trunk, in networking terms) is the shared middle of many paths: a pair of places that saved traceroutes to **3 or more different destination networks** cross, away from both ends of the path. Busy routes are drawn over the seen links (which stay as they are), solid, thicker and brighter than any seen link, and the busiest are the thickest. Turn either layer on independently.

- **What counts.** Each saved route counts once per pair. The route's first placed point is never part of a trunk, nor is an edge whose near end is under 4 hops out, nor the edge into the last placed point when only 3 or fewer hops follow it (that is the destination's own site). Several hosts in one network count as one network.
- **Networks.** One pair can carry several networks; the line takes the colour of the busiest one and the list shows up to two.
- **The list.** One row per pair: networks, from → to place, km, saved paths through it (and how many destination networks), and the median hop number where the pair was crossed with its range. Click a row to fly to the pair and open its busiest network's edge panel. "show all edges" lowers the bar from 3 networks to 2.
- **Same limits as the seen links.** Inferred from traceroutes, not fibre; it needs saved traces (`--auto-trace`), so the demo shows nothing.

## Suggestions

`✎ Suggestions` in the header opens a list of what the map saw but could not identify well, so you can tell the project what it is. It is optional, and nothing is sent unless you send it.

- **What is listed.** Networks and hostname patterns whose hosts are unplaced, placed by country only or by GeoIP alone, anycast or edge hosts with no place, and networks of unknown type. One group per ASN and `*.domain` pattern, the group with the most addresses first, at most 50 groups.
- **Each group shows** the network (ASN and name), the pattern, up to 4 public reverse-DNS sample names, how many distinct addresses it covers and the generic reasons it was listed.
- **Make a report.** Tick the groups you want (none are ticked at first) and type what you think each is: city, provider or type. A live preview shows the exact issue text. `Copy` puts it on the clipboard. `Open GitHub issue` opens a prefilled new-issue link on the pewpew-map repository in a new tab, and you submit it yourself. When the text is over 6000 characters the link would be too long, so only `Copy` works: untick some groups.
- **Where fixes belong.** A hostname pattern or an ASN fact is best added to pewpath's hints: see the [hints format](https://github.com/worldwise001/pewpath/blob/main/docs/hints-format.md).

What the list can hold, and what it never does: [Privacy and security](privacy.md#suggestions).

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

pewpew serves Prometheus metrics at `/metrics` and an embeddable view at `?embed=1`. [contrib/grafana](../contrib/grafana) holds a dashboard and a scrape config. Setup: [Grafana](grafana.md).
