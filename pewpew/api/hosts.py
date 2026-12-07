"""Routes about one host or flow: the host pane's record (also for an address seen only on a traceroute), a flow, the traffic of
the hosts behind a router, and the LAN topology. A mixin of server.Handler."""
from ..lookup import badges, probable, shodan
from ..lookup.lookups import valid_ip
from ..lookup.net import DAY
from ..packets import netaddr


def node_detail(lk, ip):
    """/api/host for an address pewpew has seen no traffic with (a router on a traceroute, a hop): the same record a
    host has, built from the lookups every view shares (GeoIP, ASN, reverse DNS) and with zero traffic. None for
    private or malformed addresses."""
    a = valid_ip(ip)
    if a is None or not netaddr.is_public(a):
        return None
    rd = lk.rdns_cached(ip)
    asn = lk.asn_for([ip]).get(ip)
    return {"ip": ip, "kind": "remote", "mac": "", "vendor": "", "label": "", "hostname": rd or "",
            "names": [rd] if rd else [], "geo": lk.geo.lookup(ip), "asn": asn, "node_only": True,
            "bytes_in": 0, "bytes_out": 0, "pkts": 0, "first": None, "last": None, "protos": [], "protos_gen": [], "ports": [],
            "peers": [], "peers_out": {}, "recent": [], "rate": [], "enc": {}, "errs": [], "dirs": {}}


class HostRoutes:
    def get_through(self, q):   # traffic of the hosts whose paths cross a router: ?ips=a,b,c
        st = self.state
        ips = [x for x in q.get("ips", "").split(",") if x][:200]
        rows = st.host_traffic(ips)
        for ip, row in rows.items():   # a ping already on file (--ping-hosts), never a new probe
            hit = self.lookups.store.get("ping", ip, DAY) if self.lookups else None
            if hit and hit.get("rtt") is not None:
                row["ping"] = hit["rtt"]
        return self._json(rows)

    def get_host(self, q):
        st, lk = self.state, self.lookups
        d = st.host_detail(q.get("ip", "")) or node_detail(lk, q.get("ip", ""))
        if d:
            d["probable"] = probable.describe_host(d, self.refresher, st.hints, lk.origin_from(q))
            d["badges"] = badges.from_facts(d["probable"])
            if d.get("kind") == "self" and self.pops:
                d["wan_ip"] = self.pops.wan_ip()   # the address the internet sees for this network (NAT), from a CDN trace
            ex = ((d["probable"] or {}).get("exchange") or {}).get("value")
            if isinstance(ex, dict) and ex.get("member_asn"):   # the network PeeringDB lists for this exchange port
                ex["member_name"] = lk.as_names.get(ex["member_asn"], "")
            hit = lk.shodan_peek(d["ip"], shodan.TTL) if d.get("kind") == "remote" else None   # cache only, no request
            if hit and hit.get("found"):
                d["shodan"] = shodan.enrich(hit, d["ip"])
                d["badges"] += shodan.badges(hit, d["ip"])
        return self._json(d or {"error": "unknown host"}, 200 if d else 404)

    def get_flow(self, q):
        st = self.state
        d = st.flow_detail(q.get("a", ""), q.get("b", ""))
        return self._json(d or {"error": "unknown flow"}, 200 if d else 404)

    def get_topology(self, q):
        topo = self.topology.get() if self.topology else {"switches": [], "links": [], "attach": {}, "disabled": True}
        return self._json({k: v for k, v in topo.items() if k != "names"})
