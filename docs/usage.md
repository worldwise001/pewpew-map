# Running pewpew

A guide to installing pewpew, starting it, picking a traffic source and placing hosts on the map. Every flag and key is in [Configuration](configuration.md).

## Requirements

- Python 3.10 or later.
- [pewpath](https://github.com/worldwise001/pewpath), the only dependency.
- `tshark` (part of Wireshark), for live capture and pcap replay. The `demo` source doesn't need it. Install commands and the capture-without-root step for macOS and Linux are in the [README](../README.md#install-tshark).

## Install

As a `pewpew-map` command:

```bash
uv tool install pewpew-map    # with uv
pipx install pewpew-map       # or with pipx
pip install pewpew-map        # or into the current environment
```

From a checkout, with uv. It sets up the environment, pewpath included, on first use:

```bash
git clone https://github.com/worldwise001/pewpew-map && cd pewpew-map
uv run python scripts/fetch_vendor.py   # d3 and the maps are not in git
uv run pewpew-map --demo                # runs the command without installing it
```

Or with pip:

```bash
git clone https://github.com/worldwise001/pewpew-map && cd pewpew-map
python3 -m venv .venv && . .venv/bin/activate
python3 scripts/fetch_vendor.py   # before the install, so the package gets d3 and the maps
pip install .
```

Once the package is installed, `python3 server.py` and `python3 -m pewpew` in a checkout do the same as the `pewpew-map` command. To edit the code, use `pip install -e .` or `uv sync`.

At startup pewpew prints `pewpath: <version> (<folder>)`, which says which copy of pewpath is running, useful when you work against a local checkout. If that copy is the published one (in `site-packages`) and a `pewpath` checkout sits next to this one, pewpew also prints a WARNING on stderr, suggesting `PEWPATH_DEV=../pewpath` to test your local changes (the [development notes](development.md) say why `uv run --with-editable` does not do it).

## Start it

```bash
pewpew-map --demo
open http://127.0.0.1:8765
```

`--demo` uses made-up traffic. Stop it with **Ctrl-C**. `pewpew-map --help` lists every flag. What the demo shows, and what it does not touch, is in [The demo](demo.md).

## When something fails

pewpew keeps serving through a bad record, and logs what happened without naming addresses.

- **A trace pewpath cannot place.** That trace is served with the placement it was saved with, with no new placement. `/api/routes` leaves out a saved trace it cannot read, and the Suggestions list uses the same safeguard. Stderr gets one line a minute for each kind of failure, such as `trace placement failed, serving the stored placement: KeyError`, with a count of the lines skipped since the last one. The line holds only the exception type, never its text or an address.
- **A failing request.** An error in a `GET` handler answers HTTP 500 with `{"error": "internal error"}`. Stderr gets one line a minute, `request failed: <path>: <ExceptionType>`, with no query string. A client that disconnects is not an error.

## Traffic sources

Pick one with `--source`. With no `--source`, pewpew captures live with tshark, or replays the file if you pass `-r`.

The sources are `tshark`, `pcap` and `demo`; [Configuration](configuration.md) has a table of what each reads and needs.

Examples:

```bash
pewpew-map -i en0                                 # live capture
pewpew-map --source pcap -r trace.pcapng --speed 4  # replay a capture file at 4x
```

Without `-i`, live capture uses the interface that holds the default route.

To see a whole network from one machine, capture on a mirror port; see [MikroTik](mikrotik.md). Flow logs (NetFlow/IPFIX) are not supported yet; they are on the [to-do list](roadmap.md).

## Place hosts on the map

Without GeoIP files the map still works, but remote hosts aren't placed.

1. Get the free [GeoLite2](https://dev.maxmind.com/geoip/geolite2-free-geolocation-data) City and ASN databases from MaxMind.
2. Pass both files:

```bash
pewpew-map --mmdb GeoLite2-City.mmdb --mmdb GeoLite2-ASN.mmdb
```

The files are read locally. Other ways to point pewpew at them: [Configuration](configuration.md#geoip-files), and the full walkthrough (sources, folders, troubleshooting) is in [GeoIP databases](geoip.md).

## Next

- [Features](features.md): what the views show and how to drive them.
- [Configuration](configuration.md): every flag and key.
- [Privacy and security](privacy.md): what each lookup sends, and how to turn it off.
- [How hosts are placed](locations.md): how pewpew improves on plain GeoIP.
