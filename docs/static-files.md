# Frontend files

`pewpew/static/index.html` loads everything as classic `<script>` tags: no bundler and no modules, so top-level `const`, `let` and `function` are shared globals. It loads d3 and topojson first, from the copies in `vendor/` (from jsDelivr only with `--cdn`), then the files below **in this order**. Order matters: a top-level `const` used at load time must come from an earlier file. Each file starts with `'use strict'`.

The `lib-*.js` files hold the pure helpers: no DOM and no d3. `lib.js` is not loaded by the page. It is the Node loader that reads the script tags of `index.html`, evaluates the `lib-*.js` files in one scope and exports their helpers to `tests/js`.

| File | Owns |
|---|---|
| `lib-colors.js` | every colour that carries meaning (`PAL`); CSS reads the same values as `--c-<name>` variables. `tests/js/colors.test.js` measures them |
| `lib-format.js` | sizes, rates and short texts: marker sizes by zoom, packet and bit rates, ages, percentages |
| `lib-time.js` | time windows and chart axes: the fixed chart window, buckets, sparklines |
| `lib-geo.js` | places: what may be drawn where, distances, location marks, GeoIP sources and votes, landings and exchanges near a point |
| `lib-routes.js` | saved routes: paths to draw, route chooser rows, shared stretches, bundles, seen-link and busy-route edges, segments and runs |
| `lib-fog.js` | fog: the hidden-hop gaps of a route and how wide to draw them |
| `lib-home.js` | the Home view: device names and makers, the ISP's routers as a graph and a tree, organisations, layout |
| `lib-machine.js` | the This machine view and packet health: classes, sparkline, shares, top talkers, the loading banner |
| `lib-trace.js` | the Trace tool: reading the target, rows and summary of a run, ping text, fitting the globe to a path |
| `lib-search.js` | the search box: matching and ranking addresses, networks, names and places |
| `lib-panes.js` | the side panes: pane history, the shared header, summary rows, badges and chips, the ASN and Suggestions panes |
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
| `js/zoom.js` | wheel and drag zoom of the map canvas, one saved transform per scene |
| `js/hit.js` | what is under the pointer: node dots, saved routes, cables |
| `js/interaction.js` | click and hover on the map |
| `js/controls.js` | the view buttons, toggles and Settings controls of the top bar, the legend and the hint |
| `js/panel.js` | detail panel core |
| `js/panel-sections.js` | the blocks pane renderers share: bars, packet table, badges, network, ASN, Shodan and path sections |
| `js/panel-host.js` | host panel |
| `js/panel-hop.js` | hop / router panel |
| `js/panel-chooser.js` | spot ports, route chooser |
| `js/panel-isp.js` | Home / ISP panel, handoffs |
| `js/panel-health.js` | packet Health section of this machine's panel (fetch, sparkline; markup is `healthHtml` in `lib-machine.js`) |
| `js/panel-spot.js` | routes-out, stretch, spot (stacked) panel |
| `js/panel-queue.js` | trace queue, loading banner, switch, topology, `selectIp` |
| `js/panel-suggest.js` | Suggestions pane |
| `js/panel-asn.js` | the network (ASN) pane: hosts, routes, routers, cities and PeeringDB facts for one ASN, or for an unannounced address block by owner name; `asnTarget`, `asnLinkHtml`, `asnGather` are in `lib.js` |
| `js/place.js` | place names as links, and the city view they open |
| `js/panel-segment.js` | the segment pane: one stretch of a saved route |
| `js/panel-route.js` | the route pane: one saved route, its hops, segments and trace history |
| `js/panel-head.js` | the one header every side pane shares (back, name with type chips and subtitle, close), pinned while the body scrolls; it lifts the pane's own leading `<h2>` and `.sub` into it; `paneHeaderHtml` is in `lib.js` |
| `js/search.js` | top-bar search box (DNS name, IP/prefix/CIDR, ASN, route); matching helpers are in `lib-search.js` |
| `js/keys.js` | the keyboard handler and the settings page's buttons, driven by `shortcuts.js` |
| `js/about.js` | the About tab of the settings page (`/api/about`, licences, links, copy diagnostics) |
| `js/mapkey.js` | the Map key tab of the settings page, drawn from `mapkey-data.js` |
| `js/view-machine.js` | the "This machine" view: metrics-only dashboard (numbers, charts, health, talkers, applications, protocol and encryption split, capture source); sums are in `lib.js` |
| `js/view-trace.js` | the Trace tool: its own globe, the hop table and summary beside it |
| `js/tips.js` | the text tooltip for the icon buttons in the top bar |
| `js/routes.js` | observed backbone routes |
| `js/boot.js` | startup and timers |

The styles are split the same way: `css/base.css` (the page, the map canvas, buttons), `css/bar.css` (the top bar and what floats over the map), `css/panes.css` (the side pane), `css/settings.css` (the settings page), `css/machine.css` (the This machine view) and `view-trace.css` (the Trace tool).

`hits.html`, `hits.js` and `hits.css` are the separate Hits page. Packaging: `pyproject.toml` package-data includes `static/*`, `static/js/*`, `static/css/*` and the vendor files.
