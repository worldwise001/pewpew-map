"""The command line: every flag with its default and help text, and the small helpers main() uses to read them."""
import argparse
import os
import re
import sys

import pewpath

from .packets.capture import SOURCES
from .store import default_path


def parse_duration(s):
    m = re.fullmatch(r"(\d+)\s*([smhdw]?)", s.strip())
    if not m:
        raise argparse.ArgumentTypeError(f"bad duration {s!r} (e.g. 90m, 24h, 7d)")
    return int(m.group(1)) * {"": 1, "s": 1, "m": 60, "h": 3600, "d": 86400, "w": 604800}[m.group(2)]


def load_hints(paths):
    try:
        return pewpath.load(paths)
    except (AttributeError, TypeError, KeyError, ValueError) as e:   # a file of valid JSON but the wrong shape
        sys.exit(f"pewpew: bad --hints file ({type(e).__name__}: {e}); it must use the same schema as hints.json")


def pewpath_info():
    """Which pewpath this process imported, for /api/info: its hints decide where routers are placed, and a published
    release in place of a checkout silently ignores newer hints."""
    where = os.path.dirname(pewpath.__file__)
    return {"version": getattr(pewpath, "__version__", "?"), "path": where, "published": "site-packages" in where}


def fine_asns(hints):
    """Networks whose addresses are sold in blocks as small as a /32: a path found for one address says little about
    its /24 neighbours. Datacenter providers (own datacenters, or a hosting provider by ASN)."""
    hosting = {a for a, prov in hints.provider_asns.items() if hints.provider_kinds.get(prov) == "hosting"}
    return set(getattr(hints, "own_datacenter_asns", ())) | hosting


def resolve_db(path, source):
    """The SQLite file to use: the one asked for, else the user data dir; demo traffic never lands in real history."""
    return path or (":memory:" if source == "demo" else default_path())


def want_apps(args):
    """--apps, and only for live capture: a replay or demo is not this machine's own sockets."""
    return bool(args.apps) and args.source == "tshark"


def build_parser(description):
    ap = argparse.ArgumentParser(prog="pewpew-map", description=description, formatter_class=argparse.RawDescriptionHelpFormatter)
    src = ap.add_argument_group("source")
    src.add_argument("--source", choices=sorted(SOURCES), help="traffic source (default: tshark, or pcap with -r)")
    src.add_argument("-i", "--iface", help="capture interface for --source tshark (default: default-route iface)")
    src.add_argument("-f", "--filter", default="", help="extra BPF capture filter, e.g. 'not port 22'")
    src.add_argument("-r", "--pcap", help="replay a pcap/pcapng file")
    src.add_argument("--speed", type=float, default=1.0, help="pcap replay speed multiplier")
    src.add_argument("--exclude-port", action="append", type=int, default=[], metavar="PORT",
                     help="also drop UDP traffic on this port (a router's NetFlow, IPFIX, sFlow and TZSP export ports are dropped by default)")
    src.add_argument("--no-exclude", action="store_true", help="don't drop those export ports or this page's own traffic")
    src.add_argument("--watch", action="append", default=[], metavar="IP[/LEN][=LABEL]",
                     help="treat these public (or DNAT target) IPs/prefixes as yours, e.g. 203.0.113.7=web-vm")
    src.add_argument("--demo", action="store_true", help="alias for --source demo")
    src.add_argument("--demo-seed", type=int, default=7, metavar="N",
                     help="seed for the demo traffic: the same number gives the same packets in the same order (default 7)")
    src.add_argument("--hints", action="append", default=[], metavar="PATH",
                     help="extra location hints JSON (same schema as hints.json; repeatable)")
    web = ap.add_argument_group("web")
    web.add_argument("--port", type=int, default=8765, help="port to listen on (default 8765)")
    web.add_argument("--bind", default="127.0.0.1", help="address to listen on (default 127.0.0.1); use 0.0.0.0 for other machines (set --auth!)")
    web.add_argument("--cdn", action="store_true",
                     help="load d3, topojson and the basemaps from jsdelivr (pinned versions, SRI-checked) instead of the "
                          "copies bundled in the package; default is bundled, so the page works offline and contacts no third party")
    web.add_argument("--auth", default=os.environ.get("PEWPEW_AUTH", ""), metavar="USER:PASS",
                     help="HTTP basic auth (or env PEWPEW_AUTH)")
    topo = ap.add_argument_group("MikroTik topology (switch hops + hostnames)")
    topo.add_argument("--mikrotik", action="append", default=[], metavar="URL",
                      help="RouterOS v7 REST endpoint, e.g. https://pewpew@10.0.0.2 (repeatable; password from "
                           "$PEWPEW_MIKROTIK_PASSWORD; also $PEWPEW_MIKROTIK=url,url)")
    topo.add_argument("--mikrotik-insecure", action="store_true", help="skip TLS verification (self-signed certs)")
    topo.add_argument("--mikrotik-every", type=parse_duration, default=60, metavar="DUR", help="poll interval (default 60s)")
    data = ap.add_argument_group("data & lookups")
    data.add_argument("--mmdb", action="append", default=[], metavar="PATH",
                      help="GeoLite2-City / GeoLite2-ASN .mmdb (repeatable; also auto-detected)")
    data.add_argument("--geo-order", choices=("fresh", "file", "api"), default="fresh",
                      help="which location source sets a host's place: fresh (default) ranks them by age, a live IPinfo answer "
                           "first and the City files by build date; file keeps the order of --mmdb and makes the API one more "
                           "vote; api puts the API first")
    data.add_argument("--ipinfo-vote-only", action="store_true", help="the same as --geo-order file")
    data.add_argument("--no-ipinfo", action="store_true",
                      help="don't use the IPinfo API even when the token is in the environment")
    data.add_argument("--ipinfo-token-env", default="IPINFO_TOKEN", metavar="NAME",
                      help="name of the environment variable that holds the IPinfo API token (default IPINFO_TOKEN). With a "
                           "token pewpew asks IPinfo about the public addresses of hosts and hop routers it places; the token "
                           "itself is never taken as an option")
    data.add_argument("--ipinfo-monthly-limit", type=int, default=150000, metavar="N",
                      help="the plan's requests per month (default 150000); pewpew stops at 95%% and spreads the rest over the month")
    data.add_argument("--no-ipinfo-backfill", action="store_true",
                      help="don't look up the addresses already in the saved traceroutes and host list (only new ones)")
    data.add_argument("--ipinfo-backfill-share", type=float, default=30, metavar="PERCENT",
                      help="the part of the monthly IPinfo budget (and of each day's pace) the backfill may use (default 30)")
    data.add_argument("--ipinfo-ttl", type=parse_duration, default=parse_duration("30d"), metavar="DUR",
                      help="how long an IPinfo answer is trusted before it is asked again (default 30d)")
    data.add_argument("--db", default=os.environ.get("PEWPEW_DB"),
                      help="SQLite path (default: the user data dir; --demo keeps nothing unless you pass this)")
    data.add_argument("--retention", type=parse_duration, default=parse_duration("7d"),
                      help="how long to keep hit history (e.g. 24h, 7d; default 7d)")
    data.add_argument("--offline", action="store_true", help="no rDNS, whois, RDAP, PeeringDB, RIPEstat, Shodan or traceroute")
    data.add_argument("--cable-details", action="store_true",
                      help="also fetch each undersea cable's page from TeleGeography (about 700 requests, 1-2 s apart, spread over "
                           "a day, once a year) for exact landing links, RFS year, length and owners")
    data.add_argument("--no-anonymizer-lists", action="store_true",
                      help="don't download the Tor, Mullvad and VPN address lists (see docs/privacy.md)")
    data.add_argument("--no-reputation-lists", action="store_true",
                      help="don't download the FireHOL blocklists (see docs/privacy.md)")
    data.add_argument("--show-own-lookups", action="store_true",
                      help="count pewpew's own lookups and downloads in the map and statistics (hidden by default; also "
                           "a switch under Settings > Data)")
    data.add_argument("--apps", action="store_true",
                      help="read this machine's socket table (lsof / ss) to guess which program made each of its own "
                           "connections and show it as 'probably ...'; off by default (see docs/privacy.md)")
    data.add_argument("--no-sanity", action="store_true",
                      help="don't check the saved traceroutes at start and then daily (prune hosts that never answer, mark "
                           "paths that place nothing or look impossible, drop non-global and old rows)")
    data.add_argument("--replace-saved", action="store_true",
                      help="place every saved traceroute again with the current rules now (otherwise this runs once, in the "
                           "background, whenever the rules change: a new pewpath, hints file or placement logic), writing the "
                           "result to the hop_places table after a dated copy of the database; /api/info shows the progress")
    data.add_argument("--sanity-dry-run", action="store_true", help="run that check but only count and log, change nothing")
    data.add_argument("--sanity-keep", type=parse_duration, default=parse_duration("30d"), metavar="DUR",
                      help="the sanity check deletes traceroutes older than this (default 30d)")
    data.add_argument("--no-rdns", action="store_true", help="don't reverse-resolve remote IPs automatically")
    data.add_argument("--auto-trace", type=int, default=12, metavar="N",
                      help="background traceroutes to map paths: N at a time, busiest hosts first, one per /24 or /48 "
                           "per --trace-refresh (default 12, at most 32; 0 = off; off with --offline; "
                           "with --demo it traces the made-up world and sends no probes)")
    data.add_argument("--retrace-active", type=int, default=15, metavar="MINUTES",
                      help="trace a busy host (1 MB or more in the last 10 minutes) again once its route is this old, so busy "
                           "paths stay fresh; also set in the settings panel (default 15; 0 = busy hosts use --trace-refresh)")
    data.add_argument("--trace-refresh", type=int, default=60, metavar="MINUTES",
                      help="trace any other host again once its saved route is this old and it shows traffic again; idle hosts "
                           "are left alone (default 60 = an hour; hosts that never answer wait at least a day)")
    data.add_argument("--trace-burst", type=int, default=600, metavar="SECONDS",
                      help="after start, trace faster for this long (4 more at a time, a start every 0.5 s) while "
                           "every host is new; 0 = no burst (default 600)")
    data.add_argument("--ping-hosts", action="store_true",
                      help="opt in to active pings: one probe (3 echo requests) per remote host per day, only for hosts "
                           "pewpew has seen, one at a time, to rule out places a ping time makes impossible "
                           "(never with --demo or --offline; see docs/privacy.md)")
    data.add_argument("--shodan", action="store_true",
                      help="enable Shodan lookups (uses SHODAN_API_KEY from env, else keyless InternetDB)")
    data.add_argument("--shodan-auto", action="store_true",
                      help="with --shodan: also look up remote hosts that have no useful name, in the background, "
                           "busiest first, one lookup per address per 7 days (sends only the IP; see docs/privacy.md)")
    data.add_argument("--shodan-auto-rate", type=int, default=30, metavar="N",
                      help="most automatic Shodan lookups per hour (default 30, at most 120)")
    return ap
