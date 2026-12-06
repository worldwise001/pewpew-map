# MikroTik

> [!CAUTION]
> **None of the MikroTik options have been tested against real RouterOS hardware yet.** That covers IPFIX/NetFlow from Traffic Flow, the TZSP sniffer stream and the REST topology poller. They follow MikroTik's documentation and are covered by unit tests with synthetic data. Reports and fixes are welcome.

## Run pewpew in a VM

pewpew is meant to run on a small VM. The router and switches send it data; nothing runs on the MikroTik itself.

Start with step 1. Steps 2 and 3 are optional.

In the examples, `192.0.2.10` stands for your pewpew VM.

## 1. Send flows (IPFIX recommended)

On the router:

```
/ip/traffic-flow/set enabled=yes interfaces=all active-flow-timeout=1m
/ip/traffic-flow/target/add dst-address=192.0.2.10 port=2055 version=ipfix
```

On the VM:

```bash
pewpew-map --source flow --listen-port 2055 --allow-exporter <router-ip> --watch <your-wan-ip>=wan
```

Notes on the router settings:

- `active-flow-timeout=1m`: the default of 30m means long connections only show up every half hour.
- IPFIX carries IPv6 plus post-NAT addresses and ports. NAT fields are on by default under `/ip/traffic-flow/ipfix`.
- v9 and v5 also work.

MikroTik's Traffic Flow documentation: <https://manual.mikrotik.com/docs/diagnostics-monitoring-and-troubleshooting/traffic-flow/>

### What Traffic Flow doesn't see

Traffic Flow only sees packets that reach the router's CPU.

- Hardware-offloaded bridging between switch-chip ports is invisible.
- Mirrored packets are invisible too.
- FastTracked connections may be under-counted.

If you want LAN-internal traffic, use a mirror port with `--source tshark` on the VM, or TZSP (step 2).

### Ports left off the map

UDP traffic on the common collector ports is dropped from the map, so the feed doesn't draw itself:

- 2055, 4739, 6343, 9995 and 9996 (flow)
- 37008 (TZSP)

Add more with `--exclude-port`. If you listen on a port that isn't in this list, add it the same way.

## 2. Send packets instead of flows (optional)

Stream a sniffer to the VM. On the router:

```
/tool/sniffer/set streaming-enabled=yes streaming-server=192.0.2.10:37008 filter-stream=yes
/tool/sniffer/start
```

On the VM:

```bash
pewpew-map --source tzsp
```

## 3. Add switch hops and hostnames (optional)

Create a read-only REST user on each device:

```
/user/group/add name=pewpew-ro policy=read,api,rest-api
/user/add name=pewpew group=pewpew-ro password=<something-long>
```

On the VM, pass one `--mikrotik` URL per device and the password in the environment:

```bash
PEWPEW_MIKROTIK_PASSWORD=... pewpew-map --source flow --mikrotik https://pewpew@192.0.2.1 --mikrotik https://pewpew@192.0.2.2
```

Use `--mikrotik-insecure` for self-signed certificates.

Every 60 s, pewpew reads from each device:

- identity
- interfaces
- bridge hosts
- neighbours (MNDP/LLDP)
- ARP
- DHCP leases
