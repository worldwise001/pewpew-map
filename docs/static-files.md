# Frontend files

`pewpew/static/index.html` loads, as classic `<script>` tags (no bundler, no modules; top-level `const`/`let`/`function` are shared globals), d3 and topojson from a CDN, then `lib.js`, then the files below **in this order**. Order matters: a top-level `const` used at load time must come from an earlier file. Each file starts with `'use strict'`.

| File | Owns |
|---|---|
| `lib.js` | pure helpers, tested by `tests/js` |
| `shortcuts.js` | the one table of settings and keyboard shortcuts (pure; read by `js/keys.js` and `js/settings.js`) |
| `diagnostics.js` | the plain-text summary behind the About page's "Copy diagnostics" button (pure; named fields only) |
| `mapkey-data.js` | the content and swatches of the Map key settings tab (pure; `tests/js/mapkey.test.js` checks its colours against the renderer) |
| `js/modes.js` | colour modes, palettes, `KIND_COLOR`, constants |
| `js/state.js` | shared state `S` |
| `js/settings.js` | the settings page behind the gear: built from `shortcuts.js`; keeps the older control ids |
| `js/canvas.js` | canvas, resize, projections |
| `js/hosts.js` | host records, placement |
| `js/home.js` | Home view devices (LAN graph) |
| `js/events.js` | event batches from the server |
| `js/paths.js` | traceroute-following paths |
| `js/geometry.js` | geometry helpers |
| `js/infra.js` | infrastructure overlay (exchanges, cables) |
| `js/render-core.js` | frame loop, fade, globe base layer, `drawGlobe`/`drawFlat` |
| `js/render-hosts.js` | clusters, links, dots, name labels |
| `js/render-home.js` | Home view drawing, projectiles |
| `js/render-routes.js` | saved traceroute lines |
| `js/trace.js` | traceroute overlay |
| `js/interaction.js` | hit testing, click, hover, controls |
| `js/panel.js` | detail panel core, shared sections |
| `js/panel-host.js` | host panel |
| `js/panel-hop.js` | hop / router panel |
| `js/panel-chooser.js` | spot ports, route chooser |
| `js/place.js` | place names as links, and the city view they open |
| `js/panel-isp.js` | Home / ISP panel, handoffs |
| `js/panel-health.js` | packet Health section of this machine's panel (fetch, sparkline; markup is `healthHtml` in `lib.js`) |
| `js/panel-spot.js` | routes-out, stretch, spot (stacked) panel |
| `js/panel-queue.js` | trace queue, loading banner, switch, topology, `selectIp` |
| `js/panel-suggest.js` | Suggestions pane |
| `js/search.js` | top-bar search box (DNS name, IP/prefix/CIDR, ASN, route); matching helpers are in `lib.js` |
| `js/keys.js` | the keyboard handler and the settings page's buttons, driven by `shortcuts.js` |
| `js/about.js` | the About tab of the settings page (`/api/about`, licences, links, copy diagnostics) |
| `js/mapkey.js` | the Map key tab of the settings page, drawn from `mapkey-data.js` |
| `js/view-machine.js` | the "This machine" view: metrics-only dashboard (numbers, charts, health, talkers, applications, protocol and encryption split, capture source); sums are in `lib.js` |
| `js/panel-asn.js` | the network (ASN) pane: hosts, routes, routers, cities and PeeringDB facts for one ASN, or for an unannounced address block by owner name; `asnTarget`, `asnLinkHtml`, `asnGather` are in `lib.js` |
| `js/panel-head.js` | the one header every side pane shares (back, name with type chips and subtitle, close), pinned while the body scrolls; it lifts the pane's own leading `<h2>` and `.sub` into it; `paneHeaderHtml` is in `lib.js` |
| `js/tips.js` | the text tooltip for the icon buttons in the top bar |
| `js/routes.js` | observed backbone routes |
| `js/boot.js` | startup and timers |

`hits.js` belongs to the separate hits page. Packaging: `pyproject.toml` package-data includes `static/js/*`. `static_rev()` in `server.py` walks subdirectories.
