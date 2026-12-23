#!/bin/bash
# Writes the Pack's example databases to data/lookups/ with the mmdb command-line tool
# (https://github.com/internetdata/mmdb), and the events that use them to data/samples/ with Node.js:
#   bash scripts/examples.sh
# Every address is one kept for documentation (RFC 5737, RFC 3849), so nothing in them matches real traffic.
set -euo pipefail
cd "$(dirname "$0")/../data/lookups"

build() {
    mmdb import --no-network /dev/stdin "$1.mmdb" --csv > /dev/null
    mv "$1.mmdb" "$1_example.mmdb"
    echo "$1_example.mmdb"
}

build ip_country_v1 <<'CSV'
network,continent,country,country_name
192.0.2.0/24,NA,US,United States
198.51.100.0/24,EU,DE,Germany
203.0.113.0/24,EU,NL,The Netherlands
2001:db8::/32,EU,SE,Sweden
CSV
build ip_geolocation_v1 <<'CSV'
network,continent,country,country_name,region_code,region,city,latitude,longitude
192.0.2.0/24,NA,US,United States,US-IL,Illinois,Chicago,41.87811,-87.62980
198.51.100.0/24,EU,DE,Germany,DE-HE,Hesse,Frankfurt am Main,50.11092,8.68213
203.0.113.0/24,EU,NL,The Netherlands,NL-NH,North Holland,Amsterdam,52.37403,4.88969
CSV
build ip_asn_v1 <<'CSV'
network,prefix,asn,name,domain,type,country,rpki_status
192.0.2.0/24,192.0.2.0/24,64496,Example Corporation,example.com,business,US,valid
198.51.100.0/24,198.51.100.0/24,64497,Example Hosting,example.net,hosting,DE,valid
203.0.113.0/24,203.0.113.0/24,64498,Example Telecom,example.org,isp,NL,valid
2001:db8::/32,2001:db8::/32,64499,Example Networks,example.net,isp,SE,valid
CSV
build ip_company_v1 <<'CSV'
network,name,domain,type,country,asn,as_name,as_domain,as_type
192.0.2.0/25,Example Corporation,example.com,business,US,64496,Example Corporation,example.com,business
198.51.100.0/24,Example Hosting,example.net,hosting,DE,64497,Example Hosting,example.net,hosting
203.0.113.0/26,Example University,example.edu,education,NL,64498,Example Telecom,example.org,isp
CSV
build vpn_ip_v1 <<'CSV'
network,provider,confidence,last_seen
198.51.100.10/32,example_vpn,high,2026-12-23
198.51.100.11/32,,high,2026-12-23
CSV
build tor_ip_v1 <<'CSV'
network,confidence,last_seen
198.51.100.66/32,high,2026-12-23
CSV
build relay_ip_v1 <<'CSV'
network,provider,confidence,last_seen
192.0.2.128/28,apple_private_relay,high,2026-12-23
CSV
build hosting_ip_v1 <<'CSV'
network,provider,confidence,last_seen
198.51.100.0/24,example_hosting,high,2026-12-23
CSV
build resproxy_ip_1d_v1 <<'CSV'
network,provider,first_seen,last_seen,hits,hits_days_pct,providers_num
203.0.113.50/32,example_proxies,2026-12-20,2026-12-23,4,100,1
CSV
build mobproxy_ip_7d_v1 <<'CSV'
network,provider,first_seen,last_seen,hits,hits_days_pct,providers_num
203.0.113.60/32,example_proxies,2026-12-20,2026-12-23,2,28,1
CSV
build dcproxy_ip_7d_v1 <<'CSV'
network,provider,first_seen,last_seen,hits,hits_days_pct,providers_num
198.51.100.20/32,example_proxies,2026-12-20,2026-12-23,9,57,1
CSV
build ispproxy_ip_v1 <<'CSV'
network,provider,first_seen,last_seen,confidence
203.0.113.70/32,example_proxies,2026-12-20,2026-12-23,high
CSV
build pubproxy_ip_7d_v1 <<'CSV'
network,exit,entry,protocols,num_ports,num_proxies,country,last_seen,last_usable
198.51.100.80/32,true,true,"http,https",1,1,DE,2026-12-23,2026-12-23
198.51.100.81/32,false,true,http,1,1,DE,2026-12-23,2026-12-23
CSV
node ../../scripts/samples.js
