"""Lookups that ask a registry or a service about an address or a network: IP to ASN, BGP neighbours and exchange
prefixes, RDAP ownership, Shodan, and an ASN's PeeringDB and RIPEstat details. A mixin of lookups.Lookups."""
import ipaddress
import threading
import time
import urllib.error
import urllib.parse

import pewpath

from ..packets import netaddr
from . import shodan as shodan_mod
from .net import DAY, LookupError_, PeeringDB, ShodanGate, _http_json, cymru_bulk, rdns, valid_ip


class RegistryMixin:
    # ------------------------------------------------------------ IP -> ASN
    def asn_for(self, ips):
        """{ip: {asn, name, prefix, cc}} from the offline DB, the cache, then Cymru."""
        res, missing = {}, []
        for ip in dict.fromkeys(ips):
            a = valid_ip(ip)
            if a is None or not netaddr.is_public(a):
                continue
            g = self.geo.lookup(ip)
            if g.get("asn"):
                res[ip] = {"asn": g["asn"], "name": g.get("as_name", ""), "prefix": "", "cc": g.get("cc", "")}
                continue
            hit = self.store.get("ipasn", ip, 7 * DAY)
            if hit:
                res[ip] = hit
            else:
                missing.append(ip)
        if missing and not self.offline:
            try:
                for cols in cymru_bulk(missing):  # AS | IP | Prefix | CC | Registry | Allocated | Name
                    if len(cols) >= 7:
                        v = {"asn": int(cols[0]), "prefix": cols[2], "cc": cols[3], "registry": cols[4], "name": cols[6]}
                        res[cols[1]] = v
                        self.store.put("ipasn", cols[1], v)
            except OSError:
                pass
        for v in res.values():
            if v.get("name"):
                self.as_names.setdefault(v["asn"], v["name"])
        return res

    # ------------------------------------------------------------ BGP / peering informed path
    def _annotate_bgp(self, t):
        """Tag hops sitting on an IXP peering LAN, and label each AS boundary with the
        BGP relationship RIPEstat sees between the two networks."""
        ixs = self.ix_prefixes()
        for h in t["hops"]:
            a = valid_ip(h["ip"]) if h["ip"] else None
            if a is None:
                continue
            for net, info in ixs.get(a.version, ()):
                if a in net:
                    h["ix"] = info
                    break
        prev = None
        for h in t["hops"]:
            asn = h.get("asn")
            if not asn:
                continue
            if prev and asn != prev:
                h["rel"] = self.relationship(prev, asn)
            prev = asn

    def _ix_names(self, asn):
        pdb = (self.asn_details(asn) or {}).get("peeringdb") or {}
        return set(pdb.get("ix_names") or [x["name"] for x in pdb.get("ixs") or []])

    def relationship(self, a, b):
        """How BGP sees AS b from AS a: upstream | downstream | neighbour | not adjacent."""
        info = self.asn_details(a)
        adj = (info.get("neighbours") or {}).get("all") or {}
        typ = adj.get(str(b))
        return {"left": "upstream", "right": "downstream", "uncertain": "neighbour"}.get(typ, typ or "not adjacent")

    def ix_prefixes(self):
        """{4: [(ip_network, {name, city, country})], 6: [...]} for every IXP peering LAN (PeeringDB)."""
        if getattr(self, "_ix", None) is not None and time.time() - self._ix_at < DAY:
            return self._ix
        raw = self.store.get("ixdb", "all", DAY)
        if raw is None and not self.offline:
            try:
                ix = {x["id"]: x for x in (PeeringDB.get("ix?fields=id,name,city,country") or {}).get("data", [])}
                lans = {x["id"]: x["ix_id"] for x in (PeeringDB.get("ixlan?fields=id,ix_id") or {}).get("data", [])}
                pfx = (PeeringDB.get("ixpfx?fields=prefix,ixlan_id") or {}).get("data", [])
                raw = []
                for p in pfx:
                    x = ix.get(lans.get(p.get("ixlan_id")))
                    if x and p.get("prefix"):
                        raw.append([p["prefix"], x.get("name", ""), x.get("city", ""), x.get("country", "")])
                self.store.put("ixdb", "all", raw)
            except LookupError_:
                raw = None
        out = {4: [], 6: []}
        for prefix, name, city, country in raw or []:
            try:
                n = ipaddress.ip_network(prefix, strict=False)
            except ValueError:
                continue
            out[n.version].append((n, {"name": name, "city": city, "country": country}))
        self._ix, self._ix_at = out, time.time()
        return out

    def _owner(self, ip):
        try:
            r = self._cached("rdap", ip, 7 * DAY, lambda: self._rdap(ip)) or {}
        except LookupError_:
            return ""
        return r.get("name") or (r.get("orgs") or [""])[0] if r.get("found") else ""

    def rdns_cached(self, ip):
        if self.offline:
            return ""
        hit = self.store.get("rdns", ip, DAY)
        if hit is not None:
            return hit.get("name", "")
        name = rdns(ip)
        self.store.put("rdns", ip, {"name": name})
        return name

    # ------------------------------------------------------------ IP -> owner (RDAP) + rDNS
    def ip_info(self, ip):
        a = valid_ip(ip)
        if a is None:
            return {"error": "bad ip"}
        out = {"ip": ip, "geo": self.geo.lookup(ip), "global": netaddr.is_public(a)}
        if not netaddr.is_public(a):
            out["note"] = "private / non-routable address"
            return out
        out["asn"] = self.asn_for([ip]).get(ip)
        if self.offline:
            return out
        out["rdns"] = self.rdns_cached(ip)
        try:
            out["rdap"] = self._cached("rdap2", ip, 7 * DAY, lambda: self._rdap(ip))
        except LookupError_ as e:
            out["rdap_error"] = str(e)
        return out

    def registry_place(self, ip, cc=None):
        """Registrant postal address (ARIN/RIPE/...) -> gazetteer city. Weak: it's where the
        org that holds the block is, not necessarily where the server is."""
        if self.offline:
            return None
        try:
            rd = self._cached("rdap2", ip, 30 * DAY, lambda: self._rdap(ip))
        except LookupError_:
            return None
        adr = rd.get("address") or ""
        for line in adr.replace(",", "\n").splitlines():
            place = pewpath.city_lookup(line.strip(), cc or rd.get("country"))
            if place:
                return place
        return None

    def _rdap(self, ip):
        d = _http_json(f"https://rdap.org/ip/{urllib.parse.quote(ip)}", timeout=10)
        if not d:
            return {"found": False}
        out = {"found": True, "handle": d.get("handle"), "name": d.get("name"), "type": d.get("type"),
               "country": d.get("country"), "parent": d.get("parentHandle"),
               "range": f"{d.get('startAddress', '')} – {d.get('endAddress', '')}",
               "cidr": [f"{c.get('v4prefix') or c.get('v6prefix')}/{c.get('length')}"
                        for c in d.get("cidr0_cidrs") or []],
               "orgs": [], "abuse": [], "port43": d.get("port43")}
        for ev in d.get("events") or []:
            if ev.get("eventAction") in ("registration", "last changed"):
                out[ev["eventAction"].replace(" ", "_")] = (ev.get("eventDate") or "")[:10]
        for ent in self._entities(d):
            roles, card = ent.get("roles") or [], self._vcard(ent)
            if "abuse" in roles and card.get("email"):
                out["abuse"].append(card["email"])
            if {"registrant", "administrative"} & set(roles) and card.get("fn"):
                out["orgs"].append(card["fn"])
            if "registrant" in roles and card.get("adr") and not out.get("address"):
                out["address"] = card["adr"]
        out["orgs"] = list(dict.fromkeys(out["orgs"]))[:4]
        out["abuse"] = list(dict.fromkeys(out["abuse"]))[:3]
        return out

    def _entities(self, d, depth=0):
        for ent in d.get("entities") or []:
            yield ent
            if depth < 2:
                yield from self._entities(ent, depth + 1)

    @staticmethod
    def _vcard(ent):
        out = {}
        arr = ent.get("vcardArray")
        if isinstance(arr, list) and len(arr) > 1:
            for item in arr[1]:
                if isinstance(item, list) and len(item) >= 4 and item[0] in ("fn", "email"):
                    out.setdefault(item[0], item[3])
                elif isinstance(item, list) and len(item) >= 4 and item[0] == "adr":
                    # ARIN puts the postal address in the "label" parameter; others fill the value array
                    label = (item[1] or {}).get("label", "") if isinstance(item[1], dict) else ""
                    val = item[3] if isinstance(item[3], list) else [item[3]]
                    parts = [x for x in val if isinstance(x, str)] + [label]
                    out.setdefault("adr", "\n".join(x for x in parts if x))
        return out

    # ------------------------------------------------------------ Shodan (optional)
    def shodan(self, ip):
        """Click-to-look-up: cached for a day (an automatic lookup within the last day is reused)."""
        if not self.shodan_enabled:
            return {"error": "Shodan is disabled (start with --shodan)"}
        try:
            return shodan_mod.enrich(self.shodan_lookup(ip, DAY, origin="click"), ip)
        except LookupError_ as e:
            return {"error": f"Shodan: {e}"}

    def _shodan_mode(self):
        return "api" if self.shodan_key else "internetdb"

    def shodan_peek(self, ip, max_age):
        """The cached answer if it is younger than max_age, else None. Never touches the network."""
        if not self.shodan_enabled:
            return None
        return self.store.get(f"shodan-{self._shodan_mode()}", ip, max_age)

    def shodan_lookup(self, ip, max_age, origin="click"):
        """Cached Shodan answer for a global address, fetched if older than max_age. Only the IP is sent."""
        a = valid_ip(ip)
        if a is None or not netaddr.is_public(a):
            return {"error": "Shodan only covers public IPs"}
        mode = self._shodan_mode()
        return self._cached(f"shodan-{mode}", ip, max_age, lambda: self._shodan_fetch(ip, mode, origin))

    def _shodan_fetch(self, ip, mode, origin="click"):
        ShodanGate.wait()
        if mode == "internetdb":
            d = _http_json(f"https://internetdb.shodan.io/{urllib.parse.quote(ip)}", on_http_error=ShodanGate.on_error)
            if not d:
                return {"found": False, "mode": mode, "origin": origin}
            return {"found": True, "mode": mode, "origin": origin, "ports": d.get("ports") or [],
                    "hostnames": d.get("hostnames") or [], "tags": d.get("tags") or [], "cpes": d.get("cpes") or [],
                    "vulns": d.get("vulns") or []}
        q = urllib.parse.urlencode({"key": self.shodan_key, "minify": "true"})
        d = _http_json(f"https://api.shodan.io/shodan/host/{urllib.parse.quote(ip)}?{q}", redact=self.shodan_key,
                       on_http_error=ShodanGate.on_error)
        if not d:
            return {"found": False, "mode": mode, "origin": origin}
        return {"found": True, "mode": mode, "origin": origin, "ports": d.get("ports") or [],
                "hostnames": d.get("hostnames") or [], "tags": d.get("tags") or [],
                "vulns": sorted(d.get("vulns") or [])[:50], "org": d.get("org"),
                "isp": d.get("isp"), "os": d.get("os"), "asn": d.get("asn"),
                "last_update": (d.get("last_update") or "")[:10], "country": d.get("country_name"),
                "city": d.get("city")}

    # ------------------------------------------------------------ ASN -> peering
    def asn_details(self, asn):
        if self.offline:
            return {"error": "network lookups disabled (--offline)"}
        hit = self.store.get("asn", asn, DAY)
        if hit:
            return hit
        info = {"asn": asn, "name": self.as_names.get(asn, ""), "peeringdb": None, "neighbours": None, "errors": []}
        threads = [threading.Thread(target=self._pdb, args=(asn, info)),
                   threading.Thread(target=self._ripe, args=(asn, info))]
        for th in threads:
            th.start()
        for th in threads:
            th.join(15)
        if not info["errors"]:
            self.store.put("asn", asn, info)
        return info

    def _pdb(self, asn, info):
        try:
            d = PeeringDB.get(f"net?asn={int(asn)}&depth=2", timeout=8)
        except LookupError_ as e:
            info["errors"].append(f"PeeringDB: {e}")
            return
        nets = (d or {}).get("data") or []
        if not nets:
            info["peeringdb"] = {"found": False}
            return
        n = nets[0]
        ixs = {}
        for x in n.get("netixlan_set") or []:
            name = x.get("name") or f"IX {x.get('ix_id')}"
            e = ixs.setdefault(name, {"name": name, "speed": 0, "ports": 0})
            e["speed"] += x.get("speed") or 0
            e["ports"] += 1
        info["peeringdb"] = {
            "found": True, "id": n.get("id"), "name": n.get("name"), "aka": n.get("aka"),
            "website": n.get("website"), "type": n.get("info_type"), "scope": n.get("info_scope"),
            "traffic": n.get("info_traffic"), "ratio": n.get("info_ratio"), "policy": n.get("policy_general"),
            "prefixes4": n.get("info_prefixes4"), "prefixes6": n.get("info_prefixes6"),
            "irr_as_set": n.get("irr_as_set"),
            "ixs": sorted(ixs.values(), key=lambda e: -e["speed"])[:40],
            "ix_names": sorted(ixs),   # every exchange, for matching two networks' shared ones
            "facilities": sorted({f.get("name") for f in n.get("netfac_set") or [] if f.get("name")})[:40],
        }
        info["name"] = info["name"] or n.get("name", "")

    def _ripe(self, asn, info):
        q = urllib.parse.urlencode({"resource": f"AS{int(asn)}", "sourceapp": "pewpew"})
        try:
            d = _http_json(f"https://stat.ripe.net/data/asn-neighbours/data.json?{q}", timeout=12)
        except LookupError_ as e:
            info["errors"].append(f"RIPEstat: {e}")
            return
        ns = ((d or {}).get("data") or {}).get("neighbours") or []
        ns.sort(key=lambda n: -(n.get("power") or 0))
        top = ns[:30]
        want = [n["asn"] for n in top if n["asn"] not in self.as_names] + ([asn] if asn not in self.as_names else [])
        if want:
            try:
                for cols in cymru_bulk([f"AS{a}" for a in want]):  # AS | CC | Registry | Allocated | Name
                    if len(cols) >= 5:
                        self.as_names[int(cols[0])] = cols[4]
            except OSError:
                pass
        info["name"] = info["name"] or self.as_names.get(asn, "")
        info["neighbours"] = {
            "all": {str(n["asn"]): n.get("type") for n in ns},
            "total": len(ns),
            "left": sum(1 for n in ns if n.get("type") == "left"),
            "right": sum(1 for n in ns if n.get("type") == "right"),
            "top": [{"asn": n["asn"], "type": n.get("type"), "power": n.get("power"),
                     "name": self.as_names.get(n["asn"], "")} for n in top],
        }
