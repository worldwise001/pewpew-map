# Features

An overview of what pewpew shows and how to drive it. The full key list is on the [Keyboard shortcuts](keyboard-shortcuts.md) page.

## Views

### Internet

A 3D globe or a flat map.

- Each remote host is a dot. Shots fly from home to it, and follow the traceroute path when pewpew knows one.
- Each traceroute hop is a small dot. Click it for its routers, networks, round-trip times and the hosts routed through it.

### Home

A force-directed graph of LAN devices.

- With MikroTik switches set up, packets hop device → switch → switch → router. See [MikroTik](mikrotik.md) (untested on real hardware).
- Multicast and broadcast packets fan out to every member, not to a group address.
- Labels show hostnames, not MAC vendors. Hostnames come from DHCP leases, mDNS, MNDP/LLDP and reverse DNS.
- LAN devices, switches, the router and `WAN` can be dragged. The node is held while you drag, the layout warms up gently, and the node stays where you drop it, even when the graph is rebuilt. Double-click a dropped node to release it: the router and `WAN` go back to their places, and a LAN node floats again. A press without movement is still a click, and dragging empty space still pans. The ISP-side nodes (below) are not draggable. Dragging `WAN` carries the tree with it.
- Out of the house, the graph continues through the routers seen on your saved traceroutes. It appears once saved routes exist (`--auto-trace`). The demo starts with saved routes for all its destinations, so it shows them at once.
  - **WAN.** A synthetic `WAN` node sits above the router, so the router has one link out. The router links only to `WAN`, and everything beyond hangs off it. It is drawn as a home glyph in a dashed ring, labelled `WAN · <public address>` when the address is known, such as `WAN · 203.0.113.7`. Its tooltip gives that address, the ISP's name and ASN, and "from your public IP (a guess behind CGNAT/VPN)", It is not a router and cannot be clicked: it shows its tooltip only, with no ring or pointer, and a click on it does nothing. The address comes from the machine's own host detail (`wan_ip`, from the server's CDN trace) and is shown only in your own browser. It also seeds the ISP guess. The router and `WAN` are pinned, a fixed distance apart, so the pair keeps the layout steady across rebuilds. Dragging the router carries `WAN` with it unless you placed `WAN` by hand. The link between them is a solid grey line at full opacity; its width follows traffic. Packets pass through `WAN`.
  - **Your ISP's stretch.** The ISP's stretch is drawn in layers, one per step, in TTL order.
    - A step of 2 to 8 routers shows each router as its own small node in a row, centred on the trunk: the name in white when known, the address in grey. Links join the routers each route actually passed, and each cloud hangs off the router where it leaves.
    - A step with more than 8 routers stays one `Example Net · 3 routers` node over the address range until you expand it. Expanded, it shows the busiest 8 plus a `+N more` node. A step of one router is just the name and address.
    - Silent hops (stars) make no nodes and never break the trunk. A trace whose answering hops all end inside the ISP (silent for the rest of the route) is routed through the ISP routers it traversed, in order, and leaves from the last one. Packets and route paths follow the same hops. It is named for the destination's own network when that is known (its ASN from the host facts, such as `Fastly (AS54113)`), so it lands in that named cloud. Only destinations whose own network is unknown go to `Other`. The white title is the network, or the address alone when the network is unnamed. The grey line is the address or range. The graph reads every router that answered, not only the ones with a place (`/api/routes` sends them as each route's `chain`), so your ISP's unannounced and unplaced routers appear in order between `WAN` and the first network beyond it. Click a step node or a router to open its panel: it has an "expand step N" or "collapse step N" link and lists the routers, each by TTL with its name and address, city and destination count. The `+N more` node's panel lists the hidden ones. There is no round-trip time, because saved hops don't carry one.
  - **Where your ISP ends.** A hop belongs to your ISP when it has the ISP's ASN, when it is unannounced (no ASN and not on an exchange), or when its network name is in the ISP's family. Amazon hops (by ASN, by any network or owner name with a word starting `amazo`, such as `AMAZON-02`, by hostname, or by an unannounced tail to an AWS address) are never ISP hops: they merge into one cloud node, `Amazon`. An Amazon destination whose saved trace shows no hop past the ISP also goes to that cloud, when the host is Amazon's by ASN (16509 or 14618), by a published AWS range or by an `amazonaws.com` name. Your ISP's stretch is the leading ISP hops. After it the graph draws one cloud node per first network beyond the ISP, labelled by the network alone, such as `Example Transit Ltd (AS64496)`, with its own subtitle (`AS13335 · 4 destinations`), destinations, rates and edge. That network's later hops are not drawn. Hover a node to see where the routes entered it (city, router, TTL range), with the destination count on a second line. Click a cloud and its panel lists the destinations behind it. Clouds of one organisation (`Akamai`, `Google`, `Amazon`, `Lumen (Level 3)`, `Cloudflare`, `Microsoft`, `Apple`, `Meta`, `Fastly`, or any name two networks share) take consecutive slots in the top row, ordered by the router where they leave the ISP so their edges do not cross.
  - **Which organisation.** In order: a provider fact for the address when one is supplied (the client's host data does not carry it yet); Amazon's ASNs and `AMAZON`-style names; a small table of well-known ASNs, and the first word of the network's name for the few big names above; otherwise the network's name with legal suffixes (`Inc`, `Ltd`, `GmbH`...), the country code and trailing numbers removed, so two ASNs with the same registered name (Hetzner's, say) belong to one organisation. The organisation only decides which clouds sit together; each network keeps its own cloud. Which ISP it is follows the same rules as the Home panel.
  - **Other.** `Other` is one more cloud node: the catch-all for every destination that goes through none of the named first-network clouds, plus routes with no usable hop and routes that never left your ISP's own routers, when the destination's own network is unknown. It is a leaf like the other clouds. It hangs off the last ISP router the routes passed, and off `WAN` only when no ISP router was seen. Click any cloud, `Other` included, to open the route chooser for the routes through it. The older single `☁` Internet node appears only before the ISP graph exists, when no ISP is known or there are no saved routes. The exchange, transit, peer and cloud / CDN grouping appears only in the "Where traffic leaves your ISP" part of the Home panel.
  - **Packets.** Animated packets travel device → router → `WAN` → your ISP's hop nodes in order → the network's cloud node. A destination with no saved path stops at the router. With no ISP graph yet, packets go straight to `Other`.
  - **Layout.** The ISP side is a static tree growing upward from `WAN`: `WAN` above the router, the LAN below.
    - The trunk is a straight vertical column of steps, deeper steps higher.
    - Each cloud has a single edge, from the step where most of its destinations left the ISP. The clouds of every level fan out to either side. All clouds sit on one top row, with their names slanting up and to the right at 40 degrees: the title, then the subtitle (`AS13335 · 4 destinations`). The clouds are spaced so slanted names never overlap.
    - Tree nodes are not force-directed. They glide to a new spot when the tree changes. LAN devices, switches, the router and `WAN` stay force-directed.
    - The layout is balanced and symmetric. In each row, and in the cloud row, the heaviest node (by traffic, else by destinations) sits on the centre line, lighter ones alternate either side, and the lightest are at the edges. A `+N more` node stays last. Weights are bucketed by powers of two, with first TTL then id as ties, so a node moves only when its traffic doubles or something is added.
    - Rows never get closer than a readable minimum, and the layout leaves room for text that does not shrink with the zoom.
    - The view zooms out to fit the whole tree, down to 0.4 for the widest trees, and then you pan and zoom yourself. It keeps fitting until you zoom or pan. Zoomed out, router names in rows are left to hover.
    - A link's width and brightness follow its recent traffic.
  - **Current rates.** Hover tooltips show the current data and packet rate, such as `⚡ 94 Kb/s · 36 pkt/s`, for `WAN`, hop steps, clouds, host-to-host links and the links on the way out (which also show the destinations behind them). Click a hop step or a cloud to see `now: …` above its destinations. The route chooser has a "now" column per destination, and the "Where traffic leaves your ISP" rows show a rate per group, per network and per trunk step. Rates are smoothed over about 5 seconds, and an idle node shows nothing. A panel shows the rate as of when it was drawn and does not refresh. The `WAN` click opens the Home host panel, which has no rate line.
  - **Using it.** Click a cloud node, `Other` included, to open the route chooser for the destinations behind it. Above the destinations, a "Through your ISP" section shows, for each group of them, the trunk step they last passed, such as `last through Example Net · 17 routers · 192.0.2.1 – 192.0.2.17, step 4 → Other · 11 destinations`, or "no ISP router seen" when none was saved. Hover for a tooltip. The graph refreshes every 15 seconds and when routes load.
- A device whose MAC has no known vendor shows just the first three octets, such as `a4:83:e7`, under its name, in its tooltip and in the MAC row of its panel. A locally administered MAC (second hex digit of the first octet is 2, 6, a or e: randomised or virtual) gets a lock in front, `🔒 a2:5c:91`, because its prefix does not name a maker. Hover the lock for that explanation. A known vendor shows by name.
- A device's MAC follows what the packets show. For a local device (this machine, the gateway or a host you own) pewpew reads the source MAC of packets it already sees, with no probing or scanning. A different MAC replaces the current one only after 3 sightings in a row from the same IP, so a single odd packet can't flip it, and the router's MAC never counts as another host's. The vendor comes with the new MAC, and a vendor that arrives late for the same MAC is filled in. When the MAC changes, the device panel gets a "MAC changed" row such as `changed · was 🔒 02:11:22, then a4:83:e7 Acme`, listing up to 3 earlier prefixes, newest first, in the same format. Each host keeps its last 4 MACs. pewpew does not link IPv6 or privacy-rotating addresses by hostname.

### Hits page

`/hits` shows what was hit over a window from 15 minutes to 7 days. Open it from the Hits page link in the settings page (Data).

- Group by host, ASN, country, device, service or pair.
- Filter by direction.
- pewpew stores the history in SQLite, rolled up per minute.

### Detail panel

Click anything on the map to open its panel. A host's panel shows:

- its names, its place and how pewpew worked the place out
- its network: ASN, owner (RDAP), BGP neighbours and peering (PeeringDB, RIPEstat)
- a live traceroute, tagged with exchanges and AS relationships
- ports, protocols, peers and recent packets, plus Shodan if you enabled it

Every panel has the same pinned header: a back button, the title, a close button, and under the title the kind chips (`host`, `hop`, `route` ...) and one short identifying line such as an address or coordinates. The title and that line stay on one row and end in `…` when too long (hover the title for all of it), and the chips never wrap. Explanations and counts belong in the body, not the header.

In a host's panel, Recent packets is always the last block, below everything else, and sits at the bottom of the panel when the panel is shorter than the window.

Badges are the small chips under the title:

- **Role.** What the node is on your traffic: `destination`, `hop`, `anycast`, `CDN PoP`, `edge`, or the port of a member router at an exchange. A node can have several, such as `destination, hop`.
- **Facts.** Evidence-backed chips about the address: provider, cloud, network type, Tor or VPN, blocklists, how it was placed. Hover for the evidence, click to show it in place. See [Provider datacenters](providers.md).
- **Protocols.** The protocols seen with this host (TLS, QUIC, DNS, …), busiest first, up to six.

A port in the Ports list or the lists below carries a mark for what was seen on it: 🔒 all of it encrypted, ❗ some of it in the clear, ❓ encryption unknown. Hover for the packet count. That holds for hosts, routers, switches, exchanges, facilities, cable landings, seen links and busy routes.

A router on a traceroute opens the same panel as a host, because pewpew looks it up the same way. It has no traffic of its own, so its panel shows the traffic of the hosts routed through it (with `↓ in · ↑ out since start`), then `← Previous hop` and `Next hop →`: the routers just before and after it on your saved traceroutes, each with its city, network and how many routes, `⇄ handoff` where the network changes and `via missing hops` where something between did not answer. A row opens that router.

To move between panels:

- Click a hop row in a traceroute to centre the map on that place and open its panel.
- Click `details ›` next to a router to open the router.
- Press `Backspace` to go back, and `Esc` to close.

### This machine

The laptop icon in the view toggle, or the `m` key, opens a view with no map: numbers and charts for this computer alone. Its blocks are:

- **Numbers.** The current packets per second, in, out, flows over 5 minutes and hosts talking.
- **Charts.** A "Last 15 minutes" card with two charts on one fixed time axis: the right edge is now and the line scrolls left. Throughput is drawn in 10-second buckets and starts when the page opened. Packets per second is also in 10-second buckets, and the part from before the page opened is filled in from the server's per-minute counts. The page keeps a small ring of samples, one every 10 seconds, and no per-packet storage.
- **Health.** The same section as in this machine's panel ([Packet health](#packet-health)).
- **Top talkers.** The remote hosts with the most bytes with this machine. Click one for its panel.
- **Top applications.** The local processes behind the busiest peers. It needs `--apps` ([Likely app](#likely-app)).
- **Protocol split** (DNS, QUIC, TLS, HTTP, SSH and the rest), **Encrypted vs plain** (the share of bytes), and **Capture source** (where the packets come from and how long they are kept).

Each block can be hidden under Settings, in the This machine section, and the choice is remembered. It reads the data the page already has: this machine's host detail, the Health counters and, with `--apps`, the programs behind the busiest peers.

### Trace tool

The magnifying-glass button in the top bar, the `e` key, or the Trace a host or IP action in the settings page (View) opens a view of its own on a fresh globe (it never uses the flat map). The globe shows land, the home marker and the custom trace only: no hosts, links, packets, selected route or cable layer. The panel sits to the left of the globe, above it under 760 px, and the globe is centred in the free area. The magnifier shows its own pressed state while the tool is open, and the globe button is not lit.

- **Run one.** Type a host name or an IP address and press Run. A pasted URL or `host:port` is cut down to its host. A name is resolved on the server, and the first address is used and shown.
- **Three kinds of probe at once.** UDP, TCP SYN (port 443) and ICMP echo traceroutes run side by side, and the table fills hop by hop as answers arrive. TCP goes first: where the three differ, the row and the map show the TCP answer (it takes the row over if it comes later), and UDP, then ICMP, fill the hops TCP got nothing from. A tag on each hop says which answered (`udp tcp icmp`). When another router answers at the same hop (load balancing), it is listed under it as `also`. The list ends where the target answered; a shorter way found by UDP or ICMP does not cut off a longer TCP path. If none has when the port 443 run ends, TCP port 80 is tried. Nothing runs with sudo: a kind your system's traceroute refuses without root is left out, and the summary says so. macOS sends UDP, TCP and ICMP for IPv4, and UDP and ICMP for IPv6. Traces behind the map's routes are not changed: UDP, with a TCP retry.
- **What you see.** The traceroute is drawn hop by hop in the style of saved routes: a node per hop with its TTL, fog where hops did not answer, hollow dots for GeoIP guesses. A left panel holds the live hop list (as in the [hop list](#the-hop-list), with pings) and a summary: hops answered of the total, the last reply's round trip, whether the target replied, the countries and networks crossed in order, and where the trace went blind. A trace ends at the destination: if a probe finds it at an earlier hop than the rows already listed, those rows go.
- **Camera and path.** Each Run starts clean. The camera eases (about 0.8 seconds, the shortest way round) to keep home through the last hop in view as hops arrive, at zoom 1 to 3, and your own drag or zoom simply continues from where the globe is. The path is drawn in light green.
- **Your live view.** Opening the tool saves the live view (view mode, rotation, zoom, layers, spin, pause and selection), and closing restores it exactly. Live data keeps arriving while the tool is open but is not drawn, and packets queued meanwhile are dropped on exit.
- **Pacing.** The server looks each hop up (name, network, owner, a fresh GeoIP fix) as it answers, and the page reveals it only after that: one hop every 0.7 seconds, and never more than 4 seconds after it was found. A hop therefore never appears unplaced and then moves. The run reads as running until every hop is shown and pinged.
- **Pings.** After a hop is revealed, its address is pinged 4 times, 1 second apart. Each reply is listed under the hop, then the minimum, average and loss, or `no reply`, and the hop pulses on the globe on each reply. Hops with a private or non-global address, and silent hops, are never pinged. Hops with no place are listed but not drawn or pulsed.
- **Controls.** Cancel stops the run and its pings, and Run again repeats it. A Recent list keeps up to 8 targets, one per target, in memory only, and it is gone on reload.
- **Hops.** Click a hop's dot or its row for the ordinary hop panel on the right. `Esc` once that panel is closed, or the close button, returns to the view you came from.
- **Limits.** Only public addresses are traced. A private, loopback, link-local, multicast, CGNAT, reserved or documentation target is refused with a message that says which. Two traces run at once, one starts per 2 seconds, and 30 an hour. Pings are capped at 6 echo requests at once across all custom traces and 160 per trace.
- **Where the data lives.** A custom trace is kept in memory only (the last 16 finished runs). It is never written to the traces table, so it cannot reach the map's routes, the automatic trace queue, the hosts list or the statistics. Hops are placed like saved routes, with the same pewpath placement and per-hop GeoIP lookups.

`POST /api/trace` with `{"target": "..."}` starts one, and `{"cancel": "<ip>"}` stops a run. It needs the `X-Pewpew` header and a same-origin `Origin`. `GET /api/trace/custom?ip=` reads a run, and the page polls it twice a second.

## Settings page and top bar

**The top bar** is one row at every width, and holds, left to right:

- the brand and a three-part view toggle: This machine (a laptop icon), Home (LAN) and Internet (globe). Tooltips show the keys;
- the search box ([Search](#search));
- the stats: packets per second, bits per second and hosts;
- the live status, the Trace button (a magnifying glass), the pause button and the gear.

When the window narrows, the search box shrinks first. The hosts stat, then the other stats, then the button labels, then the brand drop out in turn, and below 880 px the bar wraps with the search on its own row. Pause stays on the bar because it is an action for while you watch, not a display option.

**The settings page** opens with the gear or the `,` key, and closes with the same or `Esc`. It has four tabs:

- **Settings.** Sections View, Layers, Motion, Filters, This machine and Data. Each setting shows its description and its key. A key press updates the open page in place. `Reset to defaults` puts every setting back. The browser remembers the settings, including spin and route lines. Data also holds the re-trace and refresh intervals, the Hits page link, the traceroute queue and `pewpew's own traffic`: off by default, it adds the lookups and downloads pewpew makes itself to the map and statistics. Unlike the other settings the server keeps this one, so it applies to every open page ([what counts](privacy.md#pewpews-own-traffic)). The unplaced-hosts list and the other panels that used to have their own header buttons are actions here too. View also holds `Centre on home`, which flies to home on the map and opens this computer's panel (it was the laptop button; it has no key).
- **Shortcuts.** Every key, from the same table ([Keyboard shortcuts](keyboard-shortcuts.md)).
- **Map key.** What the marks on screen mean, one short line each, for the view you are in; the other views, the optional layers and `Timing` (what is assumed about speed, where it is used and what is ignored: one medium, light in fibre) are folded below. Rules of the picture: light green is selected (a rotating ring around a node), hollow is a guessed place, dashed is a guessed path, fog is a stretch with no replies, red is an error. Everything else is in the hover text and the panes. The content is in `pewpew/static/mapkey-data.js`.
  - **Colour blindness.** The colours that carry meaning are in `pewpew/static/lib-colors.js` and are measured by `tests/js/colors.test.js`: colours drawn together stay apart under protanopia, deuteranopia and tritanopia. Where colour is not enough there is a second cue: a selected line is wider and solid and a selected node has the rotating ring, an error bursts as a ring, saved routes, seen links and fog differ in weight and dash, and a switch is square. Networks have no colour of their own: an AS number that opens something is in the link colour.
- **About.** The pewpew-map version, with the git commit and a "modified" flag for a source checkout; the pewpath version and whether it is the published package or a local checkout; the capture source and interface; the history window; whether `--apps` is on; uptime; the GeoIP files by build date; whether the IPinfo API is on, with its monthly usage counts; the reference data and when it was refreshed; licences and notices; links to both GitHub repositories, the docs and a "Have a suggestion or idea?" link that opens a new GitHub issue; a Support on Ko-fi link; and the line that pewpew is experimental and written almost entirely by an AI (Claude) under human direction. A `Copy diagnostics` button puts a block of text on the clipboard for a bug report. It holds no address, token, path or home place.

The About tab reads `GET /api/about` (`pewpew/api/about.py`): the versions, git state, capture source, GeoIP files, IPinfo usage counts, flags and uptime. Facts that never change are read once at start. A server that is older than the page still shows the tab, without the version, source and uptime parts.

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

## Search

The box in the top bar searches what the page already knows: hosts, saved routes and their hops. Press `/` to focus it and `Esc` to clear it. Matching is live and not case-sensitive.

- **DNS name.** A substring of a reverse-DNS or known name.
- **IP address.** An exact address, a prefix such as `203.0.`, or a CIDR range, for IPv4 and IPv6.
- **ASN.** `AS6939`, `6939`, or part of an organisation or network name such as `hurricane`.
- **Route.** A destination, or a hop address or ASN that appears on saved routes.
- **City.** The whole name or its start, accents aside, of at least three letters: `toronto`. Or its airport's whole IATA or ICAO code: `YYZ`, `CYYZ`.

Matching cities are always listed first, three at most, so `Enter` opens the top one: an airport code's city (shown as `YYZ · Toronto, ON, CA`), then an exact name, then the busiest. A city where nothing has been seen opens too, with what is known about it.

Results are grouped as Cities, Hosts, Networks / ASNs and Routes, 8 to a group, with a clickable `+N more`. Each row shows the label, address, ASN and network, and when it was last seen or its traffic.

Choosing a result:

- A city centres the globe or flat map on it and opens its spot panel, as a [place name](#place-names) does.
- A host opens its host panel and centres the map on it. In the Home view it centres the matching node instead.
- A network opens a routes panel with its hosts and routes.
- A hop address opens "Routes through …".
- A route destination opens its page and trace.
- Hosts with no place are listed but never drawn on the globe.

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

pewpew hides hosts it can place only by country. A host with no known place at all is never drawn, not even at a parking spot on the map, and nothing that depends on a place (its dot, its saved route, its highlight in the Home panel) is drawn for it. It is listed under unknown locations instead (press `u`). A dot's tooltip and pane say how pewpew placed it and give the evidence. Details: [How hosts are placed](locations.md).

## Map display

- **Fade idle dots.** Dots that haven't been hit recently fade out, and a host idle for 10 minutes is taken off the map. Toggle it with the Fade idle setting, or press `d`.
- **Many hosts, one place.** Hosts at the same spot share one dot labelled `+N`. Click it to open the stacked spot panel (below).
- **Lit city labels.** A city that traffic is passing through now (a host that was hit recently, or a router on a path to one) is labelled brightly with its airport code in front, such as `KORD Chicago`: the ICAO code where there is one, else the IATA code. Lit cities always get a label; quiet ones are labelled only where there is room. This applies to the flat map and the globe.
- **The open city.** While a city's or spot's pane is open, its name sits in a dark box drawn over everything else, with the selection ring on the spot. It goes when the pane does (close, Back, `Esc`), and is not drawn when the city is on the far side of the globe. Meanwhile no host names or `+N` counts are drawn anywhere on the map: hover a dot, or read the pane.

### Stacked spot panel

The panel for a spot with several nodes, or for a city, is titled with the city. Under the title it says how many nodes are there and how they were placed (hover for the whole list). Then:

- **lat, lon** of the spot, to two decimals, and the city's **airport** codes (IATA and ICAO), or "none known". One airport per city.
- **hops** and **latency**, typical of the hosts there, each a median with how many hosts it rests on, or "no measurement". Hops are estimated from the TTL their packets arrived with. Latency comes only from [active pings](privacy.md#active-ping-opt-in) already on file, so it needs `--ping-hosts`, and only busy hosts that plain GeoIP places get one. Traceroute reply times are not used, and opening the panel probes nothing.
- **Top routes** (a city only): the saved routes that end in the city or have a hop there, one line each (`⇢` marks one that only passes through), with its bit rate now or its packet count since the server started, and when it was last heard from. A destination listed here is not listed again under its network. Routes with traffic now come first (fastest first), then those heard from in the last 5 minutes, then the rest (both by packets), so a route used lately outranks a big stale one. 8 show until you press "show all" (50 at most). They are lit on the map; a click opens the route and draws it in light green. The order holds while the pointer is on a row.
- **Networks observed here.** One group per ASN, the one with the most nodes first: the ASN link, its name, how many hosts and routers it has here, and how many of those were placed by guess. A host or router row shows how its place was determined as a symbol (hover for what it means). A node with no known ASN is in a last "No ASN" group, counted apart in the heading, a router there with its address block's name where known. A group shows 4 rows until you press "show all".
  - A host row is its name (a long one cut in the middle, whole on hover), its address unless the name spells it, and when it was last seen; then the location symbol, its ports with the 🔒 / ❗ / ❓ marks and its likely app. What all the hosts of a group share is said once under the group's name instead. A ● marks a host with traffic now.
  - A router row is tagged `router` and has its name, address, hop number and when it was last traced, and the location symbol.
- **Adjacent cities.** The cities one step away on saved routes, in either direction, most routes first. Under each, the networks on that step as `this city's → that city's`, tagged `backbone` when they are one network and `handoff` when the traffic changes network, with how many routes use it. `via missing hops` marks a step over hops that never answered or have no place, and `guess` one with a hop placed by guess. 4 cities show until you press "show all".
- **Internet exchanges** in the city, from PeeringDB, most member networks first. An exchange name, here and in every pane, links to its PeeringDB page (`↗`, new tab); one without a PeeringDB record is plain text. None of this looks anything up when you click.

Click a row to open that node. Within a group rows keep their order while the panel is open, and newcomers go last; a group moves only when it outgrows another. A spot that is not a city has no airport, routes, adjacent cities or exchanges.

### Place names

A city named in a side pane or in the Trace table is a link, styled like an ASN link: a node's location and its GeoIP table, trace hops, hop, segment and spot headings, shared stretches, route segments, bundles and busy routes, the network pane, your ISP's trees, and exchange and facility cities. A click centres the globe or flat map on the city (leaving the Home or This machine view) and opens the spot panel for the whole city: its airport, top routes, networks and exchanges. It is one step in the pane history, so Back returns to where you were. A click on the link does only that; the rest of its row or chip still does what it did.

A place reads `City, ON, CA`: the state or province code in the United States, Canada, Australia and Brazil, the country code everywhere, and the full names on hover. The state is whatever a GeoIP answer for that city said (MaxMind, IPinfo), so it is left out when none did. Short cells and map labels show the city alone.

Hosts and routers belong to a city by its name (and country, when both give one), within 200 km of the place clicked. Words that qualify a guess, such as `probably ... area` or a `guess` tag, stay beside the link. A country alone, an anycast or edge host, an unplaced host and bare coordinates are plain text. So are tooltips, the chips that open a segment, and the Hits page.

## Cables and exchanges overlay

Off by default. Turn it on with the Cables & IXPs setting (Layers) or `n`.

It draws four things:

- **Submarine cables.** Drawn as dashed lines, because the routes are a best guess: the public cable data is approximate, and a path that bounces along a cable is only the closest plausible one. A cable lights up while it carries your traffic.
- **Cable landings.** Small dots, shown once you zoom in.
- **Internet exchanges.** Dots, sized by member count.
- **Facilities.** Squares for the 2000 busiest interconnection datacenters.

Landings, exchanges and facilities share one sand colour, so shape and size tell them apart.

Click a facility for its details and its PeeringDB page. Click an exchange to open its city, which lists the exchanges there with links to PeeringDB.

Click a landing for the cables that come ashore there, the exchanges and facilities within 50 km, and a link to TeleGeography's page. Click a cable in that list to highlight it alone. Two limits apply:

- A landing is a town, not a station building.
- The cable list is a guess: it holds the cables whose route ends within 5 km. Start pewpew with `--cable-details` to fetch each cable's own page instead, which gives the exact list plus the RFS year, length and owners.

With the overlay on, a shot that crosses an ocean follows the most plausible submarine cable instead of a straight line. This is a guess for fun: pewpew can't see which cable a packet took.

## Seen links

Off by default. Turn it on with the Seen links setting or `b`. pewpew remembers the choice, and `?backbone=1` in the URL forces it on.

It shows where each network carried your traffic between cities, as far as your saved traceroutes can tell.

- **What an edge is.** When two consecutive routers of one network sit in different places on a traceroute, pewpew draws a faint grey dashed line between those places, as a backdrop under everything else. Nothing is coloured by network. The more routes use an edge, the wider and brighter it is.
- **What is skipped.** Edges inside one place, private hops, and hops with no known network or place.
- **Edges are inferred, not fibre paths.** A traceroute shows where routers are, not the cable between them, and a router's GeoIP place can be wrong. The line is a great circle between the two places.
- **It needs traceroutes.** They come from background traces (`--auto-trace`). The demo has saved routes from the start, and its tracer runs against the made-up world, so the demo map shows edges.

Click an edge to centre the map on it and open its panel. The panel shows the network and its AS number, the midpoint's coordinates, the two ends and the routes that use the edge. Click an end to open that place. "More detail" lists the routers at each end and the routing peers: the networks and routers seen just before and after the edge. Click a router for the traffic through it.

## Saved routes

A trace that timed out (30 hops with no reply, or no hop with a place) still counts: the host is joined to home directly, so a gap in the trace never leaves a host unconnected. Packets follow the traced line leg by leg, through every placed hop, not just one dot per city.

On the globe:

- **Route.** Packets try to reach a placed destination: along the route's placed hops, with gaps bridged by straight great-circle segments, ending at the destination. With no route, or no placed hop, they go straight from home.
- **No place.** A host with no place of its own gets no dot and no end. Its packets go as far as the route is known and fade out there (they fade in for inbound traffic). With no placed hop at all, nothing is drawn.
- **Nothing in the ocean.** A point at or within 0.5 degrees of 0,0 (what a missing coordinate becomes) is never drawn, like the parking spot for unplaced hosts. Such hop points are dropped from route lines and packet paths, and a packet's endpoints come from its own path. A packet that stops short, for a host with no place of its own, is cut back to its last point on land (on the 110m land map) before it fades. If none of its points is on land, it is not drawn.
- **Fog.** The route line becomes a soft grey band where hops are missing, and packets dim while crossing it. The fog is thickest in the middle of its stretch and fades at both ends: the line fades out into the fog and back in over about 22% of the stretch on each side, with smooth easing, and packets dim into it and brighten out of it the same way. The first segment from home is never fog. How much is fog depends on what is missing:
  - **A gap between two placed hops** is fog over the whole segment. Hover it to see `N hops did not reply here` (`some hops` when the count is not known). N counts the hop numbers no saved hop has.
  - **A missing tail up to the destination** needs an estimate, because many traces never finish. First choice is the hop count estimated from the TTL of the destination's packets: when it is past the last hop that answered, that share of the line is fog (`about N hops unseen: ...`). Otherwise latency sizes it: pewpew takes the destination's directly measured round trip (a ping, else its own hop in the trace) minus the round trip at the last placed hop. That bounds how far the unseen part can reach: light in fibre covers about 100 km per millisecond of round trip. Only that share of the line, counted from the last placed hop, is fog. The rest is a faint dashed bridge. The tooltip reads `latency suggests ~X% of the path is unseen (a ms to the destination, b ms at the last hop that answered)`.
  - **No direct round trip.** pewpew falls back to the hop count. The tooltip reads `~N hops missing; no direct latency to go by, so this is a rough guess`.

A route is never drawn to a host with no known place: it stops at the last placed hop.

Every saved traceroute stays on the map as a thin, faint line, whether or not its host has traffic now or is selected. Shared stretches are drawn once. Packets show the direction of the traffic.

Dots grow with the packets that hit them in a sliding window of about a minute (an exponential decay with a 45 s time constant): a host, and a router on the path to busy hosts, swells while traffic flows and shrinks when it stops. Zoomed out they are points; they open up into circles as you zoom in.

Background traces follow traffic.

- **Busy hosts.** A host is busy when it moved at least 1 MB in the last 10 minutes. It is traced again once its saved route is "re-trace busy paths" old (`--retrace-active`, 15 minutes by default; settings choices are refresh only, 10, 15 or 30 min, hourly, every 2 hours). With "refresh only" (0), busy hosts use the refresh interval too.
- **Other hosts.** A host is traced again only when it shows traffic again and its saved route is older than "refresh every route" (`--trace-refresh`: an hour by default, or 6 hours or a day). An idle host with a saved route is left alone.
- **New hosts.** A host that was never traced is traced regardless, unplaced hosts first.
- **Silent hosts.** A host whose last trace got no answer waits at least a day.
- One trace still stands for a whole /24.

Right after you open the page, with many traces queued, a dismissible note at the top of the map says "Loading route data… N traces queued; packets will appear as routes resolve". It shows only while the page is under 5 minutes old, no packet has been drawn for 10 seconds and the queue is more than twice the number of workers.

## Picking a route

Saved routes (the `r` key, on by default) can be hovered and clicked on the globe and the flat map. Dots, hop dots and infrastructure win over a line under the pointer.

A node you can click (a host or cluster dot, a hop dot, home, a Trace hop, a Home-graph node) shows a white ring with a soft halo while the pointer is on it and the cursor becomes a pointer. A city name on the map can be clicked too (it opens the city pane); under the pointer it is white and underlined instead of ringed. A point or city name under the pointer always wins over the lines there, for hover and click, and its hit area is a little larger than a line's. Lines and cables get the pointer and a tooltip but no ring.

Map, Home and Trace tooltips are about three short lines: what or where, the address and network, then compact facts. The reasoning behind a place is in the panes. A line says `click: segment`, `click: list` or `click: details` where a click does something that is not obvious. The location marks (also in the Map key, with the source beside them in a tooltip) and the other symbols:

| symbol | meaning |
|---|---|
| `📍` | location confirmed by a hostname, exchange, cloud range or site rule |
| `🌐` | location from a GeoIP database only |
| `≈` | probable area (an unannounced address) |
| `◎` | anycast or CDN edge: no fixed place |
| `⚠` | doubtful: a guess, uncorroborated, country only or ruled out by ping |
| `?` | unplaced |
| `~` | a guess (the ISP read from your public IP) or an approximate count |
| `↗` `↙` | outbound, inbound |
| `⚡` | current rate |
| `⏱` | how long ago it was traced |
| `▒` | fog: hops that did not reply |
| `⇄` `→` | traffic between two hosts, a link on the way out |
| `↳` | where routes enter a network |
| `+N` | N more of the same |

The **selected** node (host, hop, spot, home, Home-graph node or switch) has a turning dashed ring in the light green of the selected route, on the globe, the flat map and the Home graph. It stays still when the system asks for reduced motion.

- **Hover** a line to highlight the whole route. The tooltip shows the host, its network, the hop count, `↗ out` or `↙ in`, and when it was traced.
- **Click** a stretch of a line to open its [segment pane](#segment-and-route-panes), which lists the destinations routed over it.
- **Route chooser.** One row per route: destination name and address, network, hops and routers, in or out, and how long ago it was traced and last seen. Every route list sorts the same way: most recently seen first, ties to the destination with more traffic (packets in and out), then by name, and a destination never heard from goes last. That covers this chooser, the destination lists the Home view opens from the ISP panel, and a hop's "Routes through here". The listed routes are drawn in light green, and the stretch every one of them has in common brighter. A line above the list says where that stretch starts and ends, such as `Home → Johannesburg · Gateway Communications (AS31713)`: each end is Home or a place with up to two networks there. Under it come the hop numbers the stretch covers (`hops 4–9`), the stretch's length (the sum of the great-circle distances of its segments) and the number of distinct public routers the listed routes show at the stretch's own places. Under each route's hop count is its own hop range there (`shared: hop 4–9`, or one number for a single hop). The numbers are the saved hops' TTLs at the stretch's own places, so they can differ between routes. The header also has a `before:` and an `after:` line. `before:` is the nearest answered hop ahead of the stretch (network, address, city and hop number), or `Home (hops 1-N private or unplaced)` when there is none. `after:` is the nearest answered hop past it, or `destination` when the route ends inside the stretch. Unanswered hops are counted from gaps in the hop numbers and shown as `(via N unanswered hops)`. When the routes differ after the stretch, the header shows the most common one plus `+N others` and `k of n routes`, and each row says its own next hop (`after the stretch: ...`). A "now" column gives each destination's current rate. Hover a row to draw its whole route. Click a row to open the host and its trace. A hop dot's panel ends with the same list, titled "Routes through here".
- **Hosts with no place** are neither drawn nor listed.
- **Open a destination** (its dot, a city holding it, a row or search result) to highlight the route it took in light green and dim the others, for as long as its pane is open. A city with several hosts highlights all of their routes, at most 40. A host that was never traced gets no highlight. The highlighted route shows even with saved routes switched off.

### Your ISP and where traffic leaves it

The Home panel, the panel of your own machine, shows how your routes leave your ISP. It has three parts and needs saved traceroutes (`--auto-trace`). The demo has them from the start.

- **Your ISP.** Its ASN and name, and how pewpew found it. In order: an ASN you set (`correct…` asks for one, saved in the browser; leave it empty for automatic), then the ASN of this machine's public IP, then the network of the first public router on most saved routes. All of these are guesses, and wrong behind a VPN, CGNAT or hidden hops.
- **Inside ISP.** A tree, in path order, of your ISP's own routers, grouped by network and city like [route bundles](#route-bundles), with destination and packet counts. Click a branch to light its routes on the map and open the route chooser. The arrow folds a branch.
- **Egress.** The first network after your ISP, grouped as `exchange`, `transit`, `peer`, `cloud / CDN` and `other`. Each group lists every network in it, busiest first, with nothing cut off. A row reads "N dest · N pkts" (no packet count when none) before the network name, then a grey tag `evidence (n routers)`. Hover the tag, or open the row's arrow, for the full explanation. A network appears under exactly one kind, with its cities merged under it. Networks of one organisation are listed under an organisation header that sums their destinations, packets and rate; a row there names its city (and its AS number when the group has more than one), with the full network name in its tooltip. Click a group or a network to list the destinations behind it, and click a row to open that host.
  - **Evidence, strongest first.** (1) An exchange address: the router sits on an IXP range, so `exchange`. (2) A BGP relationship saved on the hop from RIPEstat: upstream means `transit`, neighbour or downstream means `peer`; "not adjacent" is ignored. (3) The network's type badge: backbone is `transit`, datacenter or content is `cloud / CDN`, ISP or cable is `peer`. (4) A hosting provider's address is `cloud / CDN`. With none of these the kind is `other`, tagged "no evidence".
  - **One kind per network.** Every router seen in the network votes with its own evidence. The strongest evidence present decides, and within that strength the most common kind wins.

Limits:

- The kinds are guesses. `transit` and `peer` are not read from any contract or from full BGP data.
- Packet counts are what this page has seen since it loaded, so they restart on reload.
- Saved routes often hold none of your ISP's routers, because those hops weren't saved. Such a route counts as leaving at the first network seen.
- A route with no usable hop is not listed.
- A destination with a known network counts as handed off to it, even when its saved trace ends inside your ISP. "Never leaves it" holds only for destinations whose network is unknown.

## The hop list

The Path of a host, the route pane, a hop's `Routers here` and the Trace panel list hops the same way. A network is named once, above its run of hops (full name in the tooltip), with `unannounced` for an address block no network announces, and `⇄` with how BGP links it to the network before (`upstream`, `customer`, `linked`, `no direct link`). Each hop has its TTL, name and address on the left, its place and reply time on the right. The mark before a place says how it was determined (see the location marks), with the reasoning in the tooltip; `≈ Toronto area` is a probable area only. A run of silent hops is one row, such as `3–4 * no reply`.

## Segment and route panes

Two side panes show one stretch of a route, and one whole route, in detail. Back and `Esc` step through them like any panel. Both read `GET /api/runs`, which returns the stored runs of one route, read-only, newest first, at most ten runs with `ttl`, `ip`, round-trip time, method and ASN per hop (no names or places). It is served from a small ten-second cache of at most 200 routes. A bad address is a 400, and an address with no saved trace has no runs.

### Segment pane

Click a stretch of a route line on the globe or the flat map (the tooltip says "click: segment"), or a chip titled "open this segment" on a "shared stretch" row in a host's panel. The header reads `A → B`, with a line such as `N km · ...` (worded as probable when a place is). The chosen segment is drawn in light green and the other routes dim. The sections are:

- **Destination routes**, newest first. Each opens its route pane. Eight are listed; `show all N` lists the rest, up to 50.
- **Endpoints.** Each end opens its hop. The routers named are those of the routes on this segment, not everything seen in that city, with the location mark for how they were placed.
- **RTT & distance.** The reply-time difference across the segment, with the minimum, median and maximum over the stored runs, and the distance against the speed-of-light floor.
- **Networks.** The two ASNs the link joins, one row per pair, with how many routes: `backbone` when both ends are one network, `⇄ handoff` when they differ, and `hops missing` when hops between them did not answer.
- **Traffic.** How many destinations go via the segment, with their rate now, or how long ago the last packet was, and their packet totals since page load.

Chips mark `N routes`, the age of the newest trace among them (`traced 5m ago`, or `never traced`), `hops missing` and `faster than light allows`. The last one comes with a note that the time difference is below fibre propagation for the distance.

### Route pane

A route line, a "routes through here" list, or a search hit for a destination opens it, in place of the host panel. The header is the destination's name or address, tagged `route`, with a Re-trace button. The sections are:

- **Summary.** Hops, total reply time, networks, countries, `probes: N by udp/tcp`, where replies stop and about how many hops.
- **Hops.** The same table as the host panel. A trace ends at the destination: nothing is listed past the hop where it answered, whichever probe found it.
- **Segments.** Each opens a segment pane.
- **Trace history.** Up to 10, newest first, each marked `changed from the run before`, `same hops` or `oldest stored`.
- **Destination traffic**, with a link to the host panel.

There is no new shortcut or setting for either pane.

## Route bundles

The Route bundles action (settings page, Layers) lists the routers of each network in each city, across every saved traceroute, one row per network and city. A dozen routers of one ISP in one city read as one way out.

- **Your ISP first.** The network of the first public router that most routes cross is taken as yours, and its bundles lead the list, marked "your ISP". The rest follow by how close to home they sit.
- **Columns.** Routers in the bundle, the hop range they appear at, their round-trip range, and how many destinations' routes cross them.
- **Click a row** to fly to the bundle and open its routers.
- **Limits.** Routers with no network, and private addresses, are left out. A router with no place shows as "unplaced". It needs saved traces (`--auto-trace`), which the demo has from the start.

## Busy routes

The Busy route list action (settings page, Layers) lists the shared middle of many paths. A busy route (a trunk, in networking terms) is a pair of places that saved traceroutes to **3 or more different destination networks** cross, away from both ends of the path. On the map, use the [seen links](#seen-links), where width is use.

- **What counts.** Each saved route counts once per pair. The route's first placed point is never part of a trunk, nor is an edge whose near end is under 4 hops out, nor the edge into the last placed point when only 3 or fewer hops follow it (that is the destination's own site). Several hosts in one network count as one network.
- **Networks.** One pair can carry several networks; the list shows up to two.
- **The list.** One row per pair: networks, from → to place, km, saved paths through it (and how many destination networks), and the median hop number where the pair was crossed with its range. Click a row to fly to the pair and open its busiest network's edge panel, with that link drawn in light green. "show all edges" lowers the bar from 3 networks to 2.
- **Same limits as the seen links.** Inferred from traceroutes, not fibre; it needs saved traces (`--auto-trace`), which the demo has from the start.

## Suggestions

The Suggestions pane lists what the map saw but could not identify well, so you can tell the project what it is. **It is not reachable from the UI at the moment**: the header button was removed, and the pane, `GET /api/suggestions` and `pewpew/lookup/suggest.py` are still in place. It is optional, and nothing is sent unless you send it.

- **Names.** A reverse-DNS name from a saved route with a token that looks like a place or site, which no pewpath rule or hint places: a code like `fra1` that pewpath doesn't know, a city glued to a role (`ashburnxx`), `site-12`, or a CLLI-like `usnyc3`. Ranked by the traffic of the routes through it, at most 30. Ordinary names, codes pewpath already knows, role and interface words (`ae1`, `xe-0-1`, `core`, `gw`), local names and residential names with the peer's address spelled in them are not listed.
- **Networks.** A network (ASN) with at least 2% of remote bytes or at least 10 hosts, for which pewpath has no provider, cloud, exchange, edge, anycast, mobile, place or network-type fact. At most 20, biggest first. Each shows how long it has been seen (`seen 3 days` or `today`, from live host records only). That is not put in the issue.
- **Make a report.** Tick the items you want (none are ticked at first) and type what you think each is: city, provider or type. A live preview shows the exact issue text, which is two small tables: hostname, token, network, your guess and a traffic bucket; and network, your guess, traffic bucket and host count. Traffic appears only as a bucket: 10%+, 5-10%, 2-5%, 1-2% or 0.1-1%. `Copy` puts it on the clipboard. `Open GitHub issue` opens a prefilled new-issue link on the pewpew-map repository in a new tab, and you submit it yourself. When the text is over 6000 characters the link would be too long, so only `Copy` works: untick some items.
- **Where fixes belong.** A hostname pattern or an ASN fact is best added to pewpath's hints: see the [hints format](https://github.com/worldwise001/pewpath/blob/main/docs/hints-format.md).

What the list can hold, and what it never does: [Privacy and security](privacy.md#suggestions).

## Packet health

This machine's panel has a Health section: what share of the packets this machine sent and received are errors or warnings. Its header chip reads like `0.8% errors · 2.1% warnings`, or `no packets yet`. Only this machine's packets count, once each, and every share is of those packets.

- **Connections.** A `connections affected` row gives, for each window, the share of connections first seen in it whose first error or warning came in it, so a few chatty connections cannot hide how many were hit.
- **Windows.** A table gives the share for the last 5 minutes, the last hour and since start. Hover a cell for the packet counts. A share under 0.1% reads `<0.1%`, and `–` means no packets yet. The tone is red when errors are above 1% of the hour's packets, amber when warnings are above 5%, strictly above in both cases. A sparkline shows the error and warning share per minute over the last 15 minutes (errors red, warnings amber), on the same time axis as the This machine charts.
- **Errors.** TCP reset, ICMP unreachable or parameter problem, DNS failure (SERVFAIL, REFUSED or another error code), malformed packet, TLS fatal alert. A reset counts only when it ends a connection that was still carrying data (seen within the last 30 seconds) or answers a SYN (a refused connection). A reset after a FIN, on an idle connection or on one first seen mid-stream is routine and is not an error.
- **Warnings.** TCP retransmission, zero window, DNS name not found (NXDOMAIN, which is normal in part), TTL exceeded, IP fragment, TLS warning alert. The routine TLS `close_notify` is not counted. pewpew's own traceroute packets and their replies are dropped before counting, and its own lookups are not counted unless you [include them](privacy.md#pewpews-own-traffic), so neither is in any share.
- **Notes, not counted.** Things that say as much about the capture or about normal behaviour as about the network are shown as their own lines tagged `not counted above` and are not part of the error or warning share: capture gaps (duplicate ACKs, reordering, "previous segment not captured": a mirror port or tap drops and reorders packets), TCP window full (ordinary flow control) and resets after close or when idle.
- **The table of classes.** It lists the classes seen, most in the last hour first. Classes never seen are named on one line (`none seen: ...`), not shown as 0%.
- **Not measurable.** A class the current feed cannot see is named under `not measurable from this feed` and never shown as 0%. Today that is a bad checksum (tshark's checksum check is off, and network-card offloading makes local packets look wrong) and a slow TCP handshake (the capture fields carry no timing). A flow feed (NetFlow, IPFIX or sFlow) could count TCP resets only; this repository has no such collector yet.
- **Worst hosts.** The five remote hosts with the most error packets since they were first seen, as chips: click one to jump to it. A host with no errors is not listed.
- **Demo.** In `--demo` the section says the packets are made up.

Counting keeps one small counter per minute for the last hour, plus totals since start. To judge resets and to count connections it also remembers, for up to 30,000 connections, a few numbers (when data last flowed, whether a FIN or SYN was seen), and up to 50,000 connection ids so each connection is counted once. No packet, payload, sequence number or address is stored for it. The classes, the feeds that can see them and the counters are in `pewpew/packets/health.py`.

`GET /api/health` returns `feed`, `synthetic`, `feed_note`, `classes` (every class with `id`, `label`, `level`, `note` and whether it is `measurable`), `self` (`started`, `windows` for `5m`, `1h` and `all` with `total`, `errors`, `warnings` and per-class counts, and a 60-minute `series` of `[minute, packets, errors, warnings]`) and `top`. Each window also has `flows`, the connections first seen in it, and `flows_bad`, those whose first error or warning came in it, so a few chatty connections cannot hide how many were affected. A class's `level` is `error`, `warning` or `info` (a note). The page computes the percentages and tones.

## Where the context comes from

Everything in this table is optional. `--offline` turns off everything that goes out to the network.

| What | From |
|---|---|
| city, country, ASN | `.mmdb` files read locally (MaxMind GeoLite2, DB-IP City Lite, IPinfo Lite), and the IPinfo API when a token is set ([GeoIP databases](geoip.md)) |
| names | reverse DNS, DHCP leases, mDNS, MikroTik neighbours |
| network owner, peering | Team Cymru, RDAP, PeeringDB, RIPEstat |
| cloud regions | AWS, Google Cloud, Oracle, DigitalOcean and Linode published IP ranges |
| your CDN PoP | Cloudflare, Fastly and CloudFront response headers |
| cables, IXPs, facilities | TeleGeography Submarine Cable Map, PeeringDB |
| Tor, VPN and blocklist badges | the Tor exit list, Mullvad and VPN address lists and FireHOL blocklists, downloaded whole and matched locally ([privacy](privacy.md)) |
| open ports, names, what a host looks like (opt-in) | Shodan InternetDB or API, on click or with `--shodan-auto` |

What each lookup sends, and how often: [Privacy and security](privacy.md).

## Grafana

pewpew serves Prometheus metrics at `/metrics` and an embeddable view at `?embed=1`. [contrib/grafana](../contrib/grafana) holds a dashboard and a scrape config. Setup: [Grafana](grafana.md).
