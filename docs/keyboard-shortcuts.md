# Keyboard shortcuts

Every key works on the map page when no text box has focus. The same list is under the **Shortcuts** tab of the settings page (the gear, or the `,` key), The bottom of the page no longer carries a key line; the Shortcuts tab has every key.

| Key | What it does |
|---|---|
| `1` or `h` | Home view: the LAN as a graph |
| `m` | This machine view: numbers and charts for this computer, no map |
| `2` or `g` | Internet view: where the traffic goes |
| `3` or `f` | Globe or flat map. In the Home view it first switches to the Internet view |
| `c` | Colour packets by the next mode ([colour modes](features.md#colour-modes)) |
| `i` | Inbound only: show only remote-initiated traffic |
| `a` | Spin the globe while nobody is touching it |
| `d` | Fade idle dots, or keep them all bright |
| `n` | Cables and IXPs overlay |
| `b` | Seen links overlay |
| `t` | Busy routes overlay |
| `e` | Open the Trace tool: trace a host or IP you type |
| `u` | List the hosts with no known place |
| `l` | Locate me: ask the browser where this computer is and use it as home |
| `r` | Route lines: draw saved traceroutes and send packets along them |
| `Space` | Pause drawing new packets (the data keeps arriving) |
| `,` | Open or close the settings page |
| `Esc` | Close the settings page, else the detail panel. In the search box it clears the search |
| `Backspace` | Back one step in the detail panel |
| `0` | Reset zoom and position |
| `/` | Focus the search box |

A key press updates the settings page in place when it is open. Some settings have no key: the re-trace and refresh intervals, the list of busy routes, route bundles, hidden legend classes, the Hits page and the traceroute queue. Open them from the settings page.

The table is one file, `pewpew/static/shortcuts.js`. The settings page, the key handler and the Shortcuts tab all read it, so they cannot disagree. This page is written from it. To add a key, add an entry there ([frontend files](static-files.md)).

For the settings those keys change, see [Settings page](features.md#settings-page-and-top-bar).
