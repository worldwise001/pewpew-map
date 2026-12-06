# pewpew

Live "pew pew" packet map from a pcap capture. Two views:

- **Home network** (`1`): force-directed graph of LAN devices (router, this machine, other devices, broadcast/multicast) with packets flying along links; internet traffic flows device → router → ☁.
- **Global** (`2`): world map; every packet to or from the internet arcs between home and the remote IP's location.

Click any dot, device or arc for a live detail panel (names from DNS, TLS SNI, DHCP and reverse DNS; MAC vendor; location; bytes in/out; 60 s sparkline; protocols; ports; peers; recent packets). Click a peer to jump to it.

## Run

```bash
python3 server.py            # live capture on the default-route interface
open http://127.0.0.1:8765
```

Options: `-i en0`, `-f 'not port 22'` (BPF filter), `-r file.pcapng --speed 4` (replay), `--mmdb path/GeoLite2-City.mmdb`, `--no-rdns`, `--demo` (synthetic traffic), `--port`, `--bind`.

## How it works

- `server.py` (stdlib only) runs `tshark -T fields` over libpcap, aggregates packets into host and flow state, and pushes 100 ms batches to the browser over Server-Sent Events. `/api/host` and `/api/flow` serve the detail panel.
- Geolocation is offline: Wireshark's `mmdbresolve` with a MaxMind GeoLite2-City DB. Pass `--mmdb`, set `$PEWPEW_MMDB`, or drop `GeoLite2-City.mmdb` next to `server.py`; Homebrew and system GeoIP dirs are checked too. Get the free DB from [MaxMind](https://dev.maxmind.com/geoip/geolite2-free-geolocation-data). IPs with no location park in the South Pacific under "unlocated IPs".
- Reverse DNS for unnamed remote IPs goes through your normal resolver; turn it off with `--no-rdns`.
- The browser loads d3, topojson and the world-atlas map from jsDelivr.

## Notes

- Capture needs read access to `/dev/bpf*`: on macOS, Wireshark's ChmodBPF and the `access_bpf` group.
- On Wi-Fi without monitor mode you only see your own traffic plus broadcast/multicast. Other LAN devices show up through ARP, mDNS, SSDP and DHCP, not their unicast traffic. To see everything, capture on a mirror/SPAN port or on the router.
- Home location starts as a rough guess from your timezone. **Shift-click** the global map to set it (saved in localStorage).
- Keys: `1`/`2` views, `space` pause, `esc` close panel, `0` reset zoom. Click legend chips to hide protocol categories.
