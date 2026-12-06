# To do

## Which switch port and access point each device is on

Today this comes only from MikroTik switches over REST, which hasn't been tested on hardware. Possible sources:

- [ ] MikroTik Wi-Fi client list: device → AP and radio, with signal (fits the existing poller)
- [ ] LLDP/CDP announcements already in the capture: the switch and port of the capturing machine
- [ ] SNMP on managed switches: device → port and switch-to-switch links on most vendors
- [ ] Wi-Fi controller APIs (UniFi, Omada, OpenWrt): device → AP, band and signal
