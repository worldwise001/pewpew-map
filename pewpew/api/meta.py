"""Routes that look things up or describe the program: the About page's facts, the on-demand lookups (address, ASN, Shodan),
the provider list, and the suggestions to send back. A mixin of server.Handler."""
from ..lookup import probable, suggest
from ..reference import providers
from .places import place_evidence


class MetaRoutes:
    def get_about(self, q):   # versions, data sources and flags for the About page: no addresses, tokens, paths or places
        return self._json(self.about.payload(self.ipinfo.status() if self.ipinfo else None) if self.about else {})

    def get_suggestions(self, q):   # unidentified networks and names to send back by hand: read-only, see suggest.py
        st, lk = self.state, self.lookups
        own = set(st.self_ips) | {st.gateway, self.pops.wan_ip() if self.pops else None}
        return self._json(suggest.build(suggest.gather(st, lk, place_evidence), st.hints, probable.bundle(self.refresher), own))

    def get_providers(self, q):
        return self._json(providers.payload(self.refresher))

    def get_ipinfo(self, q):
        st, lk = self.state, self.lookups
        if not self._action_ok():
            return
        d = lk.ip_info(q.get("ip", ""))
        if d.get("asn") or d.get("rdns"):
            st.set_names(d["ip"], (), d.get("asn"), ptr=d.get("rdns"))
        return self._json(d)

    def get_asn(self, q):
        lk = self.lookups
        if not self._action_ok():
            return
        try:
            asn = int(q.get("asn", "").upper().removeprefix("AS"))
        except ValueError:
            return self._json({"error": "bad asn"}, 400)
        if not 0 < asn < 2**32:   # each distinct number costs upstream requests and a cache row
            return self._json({"error": "bad asn"}, 400)
        return self._json(lk.asn_details(asn))

    def get_shodan(self, q):
        lk = self.lookups
        if not self._action_ok():
            return
        return self._json(lk.shodan(q.get("ip", "")))
