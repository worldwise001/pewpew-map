"""MikroTik RouterOS v7 REST poller: layer-2 topology + device names (stdlib only).

For each configured device it reads (read-only):
  /system/identity          switch name
  /interface                its own MACs (to recognise it in neighbours' tables)
  /interface/bridge/host    which MAC is learned on which port
  /ip/neighbor              MNDP / LLDP / CDP neighbours (switch-to-switch uplinks, device identities)
  /ip/arp                   IP -> MAC (flow mode has no MACs of its own)
  /ip/dhcp-server/lease     hostnames / comments (usually only on the router)

and builds: switches, switch<->switch links, and MAC -> (switch, edge port) attachments.

Configure with --mikrotik URL (repeatable), e.g. https://pewpew@10.0.0.2 — the password is
read from $PEWPEW_MIKROTIK_PASSWORD (or embedded in the URL, not recommended). Use a RouterOS
user in a read-only group.
"""
import base64
import json
import os
import ssl
import threading
import time
import urllib.error
import urllib.parse
import urllib.request


class RouterOS:
    def __init__(self, url, password=None, insecure=False, timeout=8):
        u = urllib.parse.urlsplit(url if "://" in url else "https://" + url)
        self.host = u.hostname
        netloc = f"[{u.hostname}]" if u.hostname and ":" in u.hostname else u.hostname   # urlsplit drops an IPv6 literal's brackets
        self.base = f"{u.scheme}://{netloc}{':' + str(u.port) if u.port else ''}/rest"
        self.user = urllib.parse.unquote(u.username or "admin")
        self.password = urllib.parse.unquote(u.password) if u.password else (password or "")
        self.timeout = timeout
        self.ctx = ssl.create_default_context()
        if insecure:
            self.ctx.check_hostname = False
            self.ctx.verify_mode = ssl.CERT_NONE

    def __repr__(self):  # never print credentials
        return f"RouterOS({self.base})"

    def get(self, path):
        req = urllib.request.Request(self.base + path)
        tok = base64.b64encode(f"{self.user}:{self.password}".encode()).decode()
        req.add_header("Authorization", "Basic " + tok)
        req.add_header("Accept", "application/json")
        try:
            with urllib.request.urlopen(req, timeout=self.timeout, context=self.ctx) as r:
                return json.loads(r.read().decode("utf-8", "replace"))
        except urllib.error.HTTPError as e:
            if e.code in (400, 404):  # menu not present on this device (e.g. no DHCP server on a switch)
                return []
            raise RuntimeError(f"{self.host}{path}: HTTP {e.code}") from None
        except (urllib.error.URLError, OSError, ValueError) as e:
            raise RuntimeError(f"{self.host}{path}: {getattr(e, 'reason', e)}") from None


def _norm(mac):
    return (mac or "").lower()


def _port(iface):
    # neighbour "interface" can be "ether2,bridge" — keep the physical port
    return (iface or "").split(",")[0]


def build_topology(snapshots):
    """snapshots: [{host, identity, ifaces, hosts, neighbors, arp, leases}] -> topology dict."""
    switches, mac_owner = [], {}
    for sn in snapshots:
        sid = sn["identity"] or sn["host"]
        macs = {_norm(i.get("mac-address")) for i in sn["ifaces"] if i.get("mac-address")}
        switches.append({"id": sid, "name": sid, "ip": sn["host"], "macs": sorted(m for m in macs if m),
                         "model": sn.get("model", "")})
        for m in macs:
            mac_owner[m] = sid
    by_id = {s["id"]: s for s in switches}
    links, uplinks, names, ip_mac, extra = {}, {}, {}, {}, {}
    for sn in snapshots:
        sid = sn["identity"] or sn["host"]
        for n in sn["neighbors"]:
            other = mac_owner.get(_norm(n.get("mac-address"))) or (n.get("identity") if n.get("identity") in by_id else None)
            port = _port(n.get("interface"))
            if other and other != sid:
                key = tuple(sorted((sid, other)))
                link = links.setdefault(key, {"a": key[0], "b": key[1], "a_port": "", "b_port": ""})
                link["a_port" if sid == key[0] else "b_port"] = port
                uplinks.setdefault(sid, set()).add(port)
            elif not other and n.get("mac-address"):
                # a neighbour we don't poll (AP, another vendor's switch, a host speaking LLDP)
                mac = _norm(n["mac-address"])
                extra[mac] = (sid, port)
                if n.get("identity"):
                    names[mac] = n["identity"]
                if n.get("address"):
                    ip_mac[n["address"].split("/")[0]] = mac
        for a in sn["arp"]:
            if a.get("address") and a.get("mac-address"):
                ip_mac[a["address"]] = _norm(a["mac-address"])
        for lease in sn["leases"]:
            mac = _norm(lease.get("mac-address") or lease.get("active-mac-address"))
            name = lease.get("comment") or lease.get("host-name")
            if mac and name:
                names[mac] = name
            ip = lease.get("active-address") or lease.get("address")
            if mac and ip:
                ip_mac.setdefault(ip, mac)
    attach = {}
    for sn in snapshots:
        sid = sn["identity"] or sn["host"]
        up = uplinks.get(sid, set())
        for h in sn["hosts"]:
            mac = _norm(h.get("mac-address"))
            if not mac or h.get("local") in (True, "true") or mac in mac_owner:
                continue
            port = _port(h.get("on-interface") or h.get("interface"))
            if port in up:
                continue  # learned via an uplink: the device lives further away
            attach[mac] = {"switch": sid, "port": port}
    for mac, (sid, port) in extra.items():
        attach.setdefault(mac, {"switch": sid, "port": port})
    for s in switches:  # a polled device's own MAC (e.g. the router) is "attached" to itself
        for m in s["macs"]:
            attach.setdefault(m, {"switch": s["id"], "port": "self"})
    return {"switches": switches, "links": list(links.values()), "attach": attach, "names": names, "ip_mac": ip_mac}


class TopologyPoller:
    def __init__(self, urls, password=None, insecure=False, every=60, on_update=None):
        self.devices = [RouterOS(u, password, insecure) for u in urls]
        self.every = every
        self.on_update = on_update or (lambda topo: None)
        self.topo = {"switches": [], "links": [], "attach": {}, "names": {}, "ip_mac": {}, "polled": None, "errors": []}
        self.lock = threading.Lock()

    def snapshot(self, dev):
        ident = dev.get("/system/identity")
        res = dev.get("/system/resource")
        return {"host": dev.host, "identity": (ident or {}).get("name", "") if isinstance(ident, dict) else "",
                "model": (res or {}).get("board-name", "") if isinstance(res, dict) else "",
                "ifaces": dev.get("/interface"), "hosts": dev.get("/interface/bridge/host"),
                "neighbors": dev.get("/ip/neighbor"), "arp": dev.get("/ip/arp"),
                "leases": dev.get("/ip/dhcp-server/lease")}

    def poll_once(self):
        snaps, errors = [], []
        for dev in self.devices:
            try:
                snaps.append(self.snapshot(dev))
            except RuntimeError as e:
                errors.append(str(e))
        topo = build_topology(snaps)
        topo.update(polled=time.time(), errors=errors)
        with self.lock:
            self.topo = topo
        self.on_update(topo)
        return topo

    def run(self):
        while True:
            try:
                self.poll_once()
            except Exception as e:
                with self.lock:
                    self.topo["errors"] = [f"poll failed: {e}"]
            time.sleep(self.every)

    def get(self):
        with self.lock:
            return dict(self.topo)


def from_env_and_args(urls, insecure, every):
    urls = list(urls) + [u for u in os.environ.get("PEWPEW_MIKROTIK", "").split(",") if u.strip()]
    if not urls:
        return None
    return TopologyPoller(urls, os.environ.get("PEWPEW_MIKROTIK_PASSWORD"), insecure, every)
