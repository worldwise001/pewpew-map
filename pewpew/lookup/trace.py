"""Lookups that probe: running the system traceroute (TCP fallback; every method for the Trace tool) against one address, reading its hops as
they land, naming and placing them, and the opt-in ping. A mixin of lookups.Lookups."""
import copy
import ipaddress
import os
import pty
import re
import shutil
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import pewpath

from ..packets import netaddr
from ..trace import customtrace, multitrace, tcptrace
from .net import DAY, valid_ip

HOP_RE = re.compile(r"^\s*(\d+)\s+(.*)$")
REPLY_RE = re.compile(r"([0-9a-fA-F:.]*[0-9a-fA-F])\s+([\d.]+)\s*ms")
PING_RE = re.compile(r"=\s*([\d.]+)/([\d.]+)/")   # "round-trip min/avg/max/... = 12.3/12.9/13.4/0.4 ms" (macOS and Linux)
PING_GAP = 3      # seconds between two active pings, and only one runs at a time
CUSTOM_KEPT = 16   # finished custom traces kept in memory
MAX_TRACES = 48   # traceroutes running at once (each is a process, a pty and a thread per hop for its name): room for
                  # the most --auto-trace workers (autotrace.MAX_WORKERS), the start-up burst and a few by hand


class TraceMixin:
    def trace(self, ip, origin=None):
        with self.lock:
            t = self.running.get(ip)
            if t:   # still running: place what has answered so far, on copies (the tracer is still writing the hops)
                home = [origin[1], origin[0]] if origin else None
                hops = [dict(h) for h in t["hops"]]
                self._fresh_geo(hops)
                out = self.place_path(hops, home)
                return {**t, "hops": out["hops"] if out else hops}
        t = self.store.last_trace(ip)
        if t:
            self._replace(t["hops"], origin)
            t["history"] = self.store.trace_history(ip)
            return t
        return {"status": "none", "hops": []}

    def custom_trace(self, ip, origin=None):
        """A custom trace (the page's Trace tool): the live one placed as far as it has got, else the last finished one, else
        {status: none}. Never read from or written to the saved traces, so it cannot reach the map or the routes."""
        with self.lock:
            t = self.running.get(ip)
            if t is not None and not t.get("custom"):
                return {"status": "none", "hops": []}
            t = t or self.custom_done.get(ip)
            if t is None:
                return {"status": "none", "hops": []}
            hops = [dict(h, pings=list(h.get("pings") or [])) for h in t["hops"] if h.get("ready")]   # only hops already looked up and shown
            meta = {k: v for k, v in t.items() if k != "hops"}
            if t.get("presenting") or t.get("pinging"):   # the run is not over for the page until every hop is shown and pinged
                meta["status"] = "running"
        pings = [h["pings"] for h in hops]
        placed = self._replace(hops, origin)   # on the copies; the same placement the saved routes get
        for h, p in zip(hops, pings, strict=True):
            h["pings"] = p
        chain = self.hop_chain(hops)
        route = (dict(placed["path"], full=self.full_path(hops), chain=chain) if placed["path"]
                 else {"path": [], "hops": [], "tail": len(hops), "full": [], "chain": chain})
        return {**meta, "hops": hops, "route": route, "custom": True}

    def cancel_custom(self, ip):
        """Stop a running custom trace; False when none is running for this address."""
        with self.lock:
            t = self.running.get(ip) or self.custom_done.get(ip)
            if not t or not t.get("custom") or not (t["status"] == "running" or t.get("presenting") or t.get("pinging")):
                return False
            t["cancel"] = True
            return True

    def start_trace(self, ip, max_hops=30, custom=False):
        a = valid_ip(ip)
        if a is None:
            return {"error": "bad ip"}
        if self.offline:
            return {"error": "traceroute disabled (--offline)"}
        with self.lock:
            if ip in self.running:
                if custom and not self.running[ip].get("custom"):
                    return {"error": "that address is being traced for the map right now; try again in a minute"}
                return {"ok": True}
            if len(self.running) >= MAX_TRACES:
                return {"error": "too many traceroutes running; try again shortly"}
            t = self.running[ip] = {"ip": ip, "status": "running", "hops": [], "started": time.time(),
                                    "finished": None, "error": ""}
            if custom:
                t["custom"] = True
        threading.Thread(target=self._run_trace, args=(t, a.version, max_hops), daemon=True).start()
        if custom:   # looks each hop up, then shows it on a schedule and pings it (customtrace.present)
            threading.Thread(target=customtrace.present, args=(self, t, a.version), daemon=True).start()
        return {"ok": True}

    def ping(self, ip):
        """{rtt: ms or None, at, cached} for one remote host, or {error} / {pending}. One probe (three echo
        requests) per host per day: the answer, including "no reply", is cached in SQLite. Opt-in, one at a time,
        never for private addresses. The caller checks the host is one pewpew has seen."""
        a = valid_ip(ip)
        if a is None or not netaddr.is_public(a):
            return {"error": "not a public address"}
        hit = self.store.get("ping", ip, DAY)
        if hit is not None:
            return {"rtt": hit.get("rtt"), "at": hit["_fetched"], "cached": True}
        if not self.ping_enabled:
            return {"error": "active ping is off (--ping-hosts)"}
        if not self._ping_gate.acquire(blocking=False):
            return {"pending": True}
        try:
            wait = PING_GAP - (time.time() - self._ping_last)
            if wait > 0:
                return {"pending": True}
            self._ping_last = time.time()
            with self.lock:
                self.ended[ip] = time.time()   # our own echo and its reply stay out of the map (see tracing_targets)
            rtt = self._ping_once(ip, a.version)
            with self.lock:
                self.ended[ip] = time.time()
            self.store.put("ping", ip, {"rtt": rtt})
            return {"rtt": rtt, "at": time.time(), "cached": False}
        finally:
            self._ping_gate.release()

    def _ping_once(self, ip, version, count=3, timeout=12):
        tool = (shutil.which("ping6") or shutil.which("ping")) if version == 6 else shutil.which("ping")
        if not tool:
            return None
        v6_flag = ["-6"] if version == 6 and os.path.basename(tool) == "ping" and sys.platform != "darwin" else []
        cmd = [tool, "-c", str(count), "-n", "-q", *v6_flag, ip]
        try:
            out = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout,
                                 stdin=subprocess.DEVNULL).stdout
        except (OSError, subprocess.SubprocessError):
            return None
        m = PING_RE.search(out)
        return float(m.group(1)) if m else None   # the fastest of the three: closest to the path's real delay

    def _probe(self, t, into, version, max_hops, namers, method="udp", extra=(), wait=90):
        """Run the system traceroute once and add each hop it prints to `into`. Returns (exit status, what it said on stderr; only
        kept for the TCP method). Raises OSError when the tool cannot start."""
        tool = self.tool6 if version == 6 else self.tool4
        cmd = [tool, "-n", "-q", "1", "-w", "1", "-m", str(max_hops), *extra, t["ip"]]
        # traceroute block-buffers when piped; a pty makes it emit each hop as it lands.
        master, slave = pty.openpty()
        try:
            p = subprocess.Popen(cmd, stdout=slave, stderr=subprocess.DEVNULL if method == "udp" else subprocess.PIPE,
                                 stdin=subprocess.DEVNULL)
        except OSError:
            os.close(master)
            os.close(slave)
            raise
        os.close(slave)
        buf, deadline = b"", time.time() + wait
        try:
            while time.time() < deadline and not t.get("cancel") and not self._far_enough(t, into):
                try:
                    chunk = os.read(master, 4096)
                except OSError:
                    break
                if not chunk:
                    break
                buf += chunk
                while b"\n" in buf:
                    line, buf = buf.split(b"\n", 1)
                    self._hop_line(t, line.decode("utf-8", "replace"), namers, method, into)
        finally:
            os.close(master)
            if p.poll() is None:
                p.kill()
            p.wait()
        err = ""
        if p.stderr is not None:
            err = p.stderr.read(2000).decode("utf-8", "replace")
            p.stderr.close()
        return p.returncode, err

    @staticmethod
    def _far_enough(t, into):
        """Whether a run has gone past where the merged path ends. A TCP run that is still hearing routers there goes on: its way
        is the one shown (multitrace.merge)."""
        end = t.get("end_ttl")
        return bool(end and into and into[-1]["ttl"] >= end and not (into[-1]["method"] == "tcp" and into[-1]["ip"] and into[-1]["ip"] != t["ip"]))

    def _probe_args(self, method, version, port):
        return multitrace.args(method, version, port)

    def _run_trace(self, t, version, max_hops):
        namers = []
        try:
            if t.get("custom"):   # the Trace tool: every method at once
                multitrace.run(self, t, version, max_hops, namers)
            else:
                self._probe(t, t["hops"], version, max_hops, namers)
        except OSError as e:
            self._finish(t, "error", str(e))
            return
        if not t.get("custom") and not t.get("cancel") and tcptrace.needs_retry(t["hops"], t["ip"]):
            try:
                self._tcp_fallback(t, version, max_hops, namers)
            except Exception as e:   # the fallback is extra: the UDP result stands
                t["tcp_error"] = f"{type(e).__name__}: {e}"
        try:
            self._enrich(t, namers)
        except Exception as e:   # a trace left "running" would block re-tracing and keep its probes excluded
            t["enrich_error"] = f"{type(e).__name__}: {e}"
        self._finish(t, "cancelled" if t.get("cancel") else "done")

    def _tcp_note(self, version, ok, why=""):
        """Remember whether TCP probes work here and say so once (a line on stderr, no address in it)."""
        if self.tcp_ok[version] is ok:
            return
        self.tcp_ok[version] = ok
        v = f"IPv{version}"
        msg = (f"tcp traceroute fallback ({v}): working, traces that stop early are retried with TCP probes at port "
               f"{tcptrace.PORTS[0]}, then {tcptrace.PORTS[1]}" if ok else
               f"tcp traceroute fallback ({v}): not available here ({why}); traces stay UDP only. It needs a traceroute that can send "
               "TCP probes without root; nothing is run with sudo")
        print(msg, file=sys.stderr, flush=True)

    def _tcp_may_try(self, t, version):
        if self.tcp_ok[version] is False:
            return False
        a = valid_ip(t["ip"])
        key = str(ipaddress.ip_network(f"{t['ip']}/{24 if version == 4 else 48}", strict=False)) if a else t["ip"]
        now = time.time()
        with self.lock:
            if now - self._tcp_tried.get(key, 0) < tcptrace.RETRY_GAP:
                return False   # one fallback per prefix per refresh: its neighbours' traces go the same way
            if len(self._tcp_tried) > 5000:
                self._tcp_tried = {k: v for k, v in self._tcp_tried.items() if now - v < tcptrace.RETRY_GAP}
            self._tcp_tried[key] = now
        return True

    def _tcp_fallback(self, t, version, max_hops, namers):
        """The trace did not reach its destination: run it again with TCP-SYN probes (port 443, then 80) and keep that run if it got
        further (tcptrace.combine). Public addresses only, one trace's worth of processes at a time, and never as root."""
        if not self._tcp_may_try(t, version):
            return
        for port in tcptrace.PORTS:
            extra = tcptrace.args(version, port)
            if extra is None:
                self._tcp_note(version, False, "this system's traceroute has no TCP probes for IPv6")
                return
            cand = []
            rc, err = self._probe(t, cand, version, max_hops, namers, "tcp", extra, tcptrace.TCP_WAIT)
            why = tcptrace.unusable(cand, rc, err)
            if why:
                self._tcp_note(version, False, why)
                return
            self._tcp_note(version, True)
            if t.get("cancel"):
                return
            with self.lock:
                t.setdefault("tried", []).append({"method": "tcp", "port": port, "reached": tcptrace.reached(cand, t["ip"]),
                                                  "last_ttl": tcptrace.last_ttl(cand)})
                if tcptrace.further(cand, t["hops"], t["ip"]):
                    t["hops"][:] = tcptrace.combine(cand, t["hops"], t["ip"])   # in place: whoever shows the hops keeps its list
                    t["method"], t["tcp_port"] = "tcp", port
                    return

    def _enrich(self, t, namers):
        # the saved trace must carry the router names (and the placements they refine), so wait for the lookups
        end = time.time() + 15
        for th in namers:
            th.join(max(0.0, end - time.time()))
        asn = self.asn_for([h["ip"] for h in t["hops"] if h["ip"]])
        # Infrastructure links are often not announced in BGP (no origin ASN):
        # fall back to the RDAP registrant so every hop still says whose network it is.
        no_asn = [h for h in t["hops"] if h["ip"] and not h["private"] and h["ip"] not in asn]
        if no_asn:
            with ThreadPoolExecutor(max_workers=4) as pool:
                owners = dict(zip([h["ip"] for h in no_asn], pool.map(self._owner, [h["ip"] for h in no_asn]), strict=False))
        else:
            owners = {}
        with self.lock:
            prev = None
            for h in t["hops"]:
                a = asn.get(h["ip"]) if h["ip"] else None
                if a:
                    h.update(asn=a["asn"], as_name=a.get("name", ""), prefix=a.get("prefix", ""))
                elif owners.get(h["ip"]):
                    h["owner"] = owners[h["ip"]]
                if h.get("asn"):  # registrant handles vary within one org, so only ASNs mark boundaries
                    h["as_change"] = prev is not None and h["asn"] != prev
                    prev = h["asn"]
        try:
            self._annotate_bgp(t)
            pewpath.annotate_shared_ixs(t["hops"], self._ix_names)
        except Exception as e:
            t["bgp_error"] = str(e)

    def _finish(self, t, status, error=""):
        with self.lock:
            t.update(status=status, error=error, finished=time.time())
            snap = copy.deepcopy(t)   # a straggling name lookup may still be editing a hop
        if t.get("custom"):   # the Trace tool's runs stay in memory: a few, newest last, never saved or placed on the map
            with self.lock:
                self.custom_done.pop(t["ip"], None)
                self.custom_done[t["ip"]] = t   # the live dict: its hops are still being shown and pinged (customtrace.present)
                while len(self.custom_done) > CUSTOM_KEPT:
                    del self.custom_done[next(iter(self.custom_done))]
        else:
            try:
                t["id"] = self.store.save_trace(snap)
            except Exception as e:   # still release the trace below
                t["error"] = t["error"] or f"not saved: {e}"
        with self.lock:
            self.running.pop(t["ip"], None)
            now = time.time()
            self.ended[t["ip"]] = now
            for ip in [ip for ip, at in self.ended.items() if now - at > 120]:
                del self.ended[ip]

    def tracing_targets(self, grace=8):
        """IPs we are tracing now or finished tracing within `grace` seconds: their probes and replies are ours."""
        now = time.time()
        with self.lock:
            return set(self.running) | {ip for ip, at in self.ended.items() if now - at < grace}

    def _hop_line(self, t, line, namers=None, method="udp", into=None):
        """One line of traceroute output as a hop, added to `into` (default: the trace's hops). `method` is the probe that
        produced it (udp, or tcp for the fallback): it is kept on the hop, so a saved trace says how each hop was found."""
        m = HOP_RE.match(line)
        if not m:
            return
        if tcptrace.reached(t["hops"] if into is None else into, t["ip"]):
            return   # the destination has answered: whatever the tool still prints is not part of the path
        hop = {"ttl": int(m.group(1)), "ip": "", "rtt": None, "geo": None, "name": "", "private": False, "method": method}
        r = REPLY_RE.search(m.group(2))
        a = valid_ip(r.group(1)) if r else None
        if a is not None:
            hop.update(ip=r.group(1), rtt=float(r.group(2)), private=not netaddr.is_public(a))
            if netaddr.is_public(a):
                hop["geo"] = self.geo.lookup(hop["ip"])
            th = threading.Thread(target=self._hop_name, args=(hop,), daemon=True)
            th.start()
            if namers is not None:
                namers.append(th)
        with self.lock:
            (t["hops"] if into is None else into).append(hop)

    def _hop_name(self, hop):
        name = self.rdns_cached(hop["ip"])
        with self.lock:
            hop["name"] = name   # where the hop is, is judged when the trace is read (pewpath.place_path)
