# To do

## Which switch port and access point each device is on

Today this comes only from MikroTik switches over REST, which hasn't been tested on hardware. Possible sources:

- [ ] MikroTik Wi-Fi client list: device → AP and radio, with signal (fits the existing poller)
- [ ] LLDP/CDP announcements already in the capture: the switch and port of the capturing machine
- [ ] SNMP on managed switches: device → port and switch-to-switch links on most vendors
- [ ] Wi-Fi controller APIs (UniFi, Omada, OpenWrt): device → AP, band and signal

## Flow logs as a traffic source

Removed before the first release so the map and panels come first. The code was never run against a real router.

- [ ] NetFlow v5/v9 and IPFIX collector (`--source flow`), including MikroTik post-NAT fields for inbound DNAT
- [ ] TZSP sniffer stream (`--source tzsp`)
- [ ] Test both against RouterOS hardware before they return

The last commit with this code is `9b96910`: `pewpew/collectors.py`, `run_flow` and `run_tzsp` in `pewpew/server.py`, `tests/test_collectors.py`.
