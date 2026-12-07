"""Routes about traceroutes: the saved route of a host and its stored runs, all routes for the map, the Trace tool (start,
cancel, watch a run), a ping, and the auto-tracer's intervals. A mixin of server.Handler."""
from ..lookup import probable
from ..lookup.lookups import valid_ip
from ..trace import customtrace


class TraceRoutes:
    def post_trace(self, body):   # the Trace tool: {target} starts one, {cancel: ip} stops one
        lk = self.lookups
        if body.get("cancel"):
            return self._json({"ok": lk.cancel_custom(str(body["cancel"]))})
        res, code = customtrace.start(lk, self.trace_gate, body, resolver=getattr(lk, "resolver", None) or customtrace.resolve)
        return self._json(res, code)

    def get_autotrace(self, q):   # how often a path with live traffic is traced again (the settings panel)
        if not self.tracer:
            return self._json({"error": "auto-trace is off"}, 400)
        if "active_refresh_min" in q or "refresh_min" in q:
            if not self._action_ok():
                return
            try:
                if "active_refresh_min" in q:
                    self.tracer.set_active_refresh(int(q["active_refresh_min"]))
                if "refresh_min" in q:
                    self.tracer.set_refresh(int(q["refresh_min"]))
            except ValueError:
                return self._json({"error": "the intervals are whole numbers of minutes"}, 400)
        return self._json(self.tracer.status())

    def get_trace_custom(self, q):   # a Trace tool run (live or just finished), in memory only
        st, lk = self.state, self.lookups
        ip = q.get("ip", "")
        if valid_ip(ip) is None:
            return self._json({"error": "bad ip"}, 400)
        return self._json(probable.annotate_trace(lk.custom_trace(ip, lk.origin_from(q)), self.refresher, st.hints))

    def get_trace(self, q):
        st, lk = self.state, self.lookups
        if q.get("start") and not self._action_ok():
            return
        ip = q.get("ip", "")
        if q.get("start"):
            res = lk.start_trace(ip)
            if res.get("error"):
                return self._json(res, 400)
        return self._json(probable.annotate_trace(lk.trace(ip, lk.origin_from(q)), self.refresher, st.hints))

    def get_ping(self, q):
        st, lk = self.state, self.lookups
        if not self._action_ok():
            return
        ip = q.get("ip", "")
        with st.lock:
            seen = ip in st.hosts
        return self._json(lk.ping(ip) if seen else {"error": "unknown host"}, 200 if seen else 404)

    def get_runs(self, q):   # the stored runs of one route (newest first, at most 10, a few fields per hop), read-only
        lk = self.lookups
        ip = q.get("ip", "")
        if valid_ip(ip) is None:
            return self._json({"error": "bad ip"}, 400)
        return self._json({"ip": ip, "runs": lk.trace_runs(ip)})

    def get_routes(self, q):
        st, lk = self.state, self.lookups
        return self._json(probable.annotate_routes(lk.routes(origin=lk.origin_from(q)), self.refresher, st.hints))
