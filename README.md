# [<img src="https://s3.internetdata.io/internetdata-public/brand/mark.svg" alt="InternetData" height="28"/>](https://internetdata.io/?utm_source=readme&utm_medium=referral&utm_campaign=cribl-plugin) InternetData IP Enrichment for Cribl Stream

[![release](https://img.shields.io/github/v/release/internetdata/cribl-plugin)](CHANGELOG.md)
[![license](https://img.shields.io/github/license/internetdata/cribl-plugin)](LICENSE)

## About This Pack

This Pack says what is behind the IP addresses in your events, before they reach your SIEM. For each source and destination, that is where the address is, whose network and company it belongs to, and whether it's a VPN, a proxy, a Tor node, a privacy relay or a hosting provider.

It reads [InternetData](https://internetdata.io/?utm_source=readme&utm_medium=referral&utm_campaign=cribl-plugin)'s databases with Cribl's own GeoIP Function, on your Workers. No event waits for a request, and no address leaves your deployment.

An event grows only by what was found. For a login through a VPN, that is:

```json
{
  "src_ip": "198.51.100.10",
  "src_ip_country": "DE",
  "src_ip_city": "Frankfurt am Main",
  "src_ip_asn": 64497,
  "src_ip_as_name": "Example Hosting",
  "src_ip_vpn": true,
  "src_ip_vpn_provider": "example_vpn",
  "src_ip_hosting": true
}
```

It works with any source that logs an IP address, such as firewalls, proxies, DNS, web servers, AWS CloudTrail and Zeek. The Pack holds no Source and no Destination, so you use it wherever Cribl Stream takes a Pipeline.

## Deployment

### 1. Put it in a Route

Import the Pack's `.crbl` file from its [latest release](https://github.com/internetdata/cribl-plugin/releases/latest), then choose `cc-stream-internetdata-ip-enrichment` as the Pipeline of a Route, or as the pre-processing Pipeline of a Source. For the Route's filter, name the Source, such as `__inputId.startsWith('syslog:')`, which costs less than a match on the event's text.

The Pack looks for the two addresses under the names common log formats use:

| Address | Fields, in order |
| --- | --- |
| Source | `src_ip`, `srcip`, `source_ip`, `sourceIPAddress`, `SourceIp`, `clientip`, `client_ip`, `c_ip`, `remote_addr`, `source.ip`, `src_endpoint.ip`, `id.orig_h`, `src` |
| Destination | `dest_ip`, `dstip`, `destination_ip`, `DestinationIp`, `destination.ip`, `dst_endpoint.ip`, `id.resp_h`, `dst`, `dest` |

If you use another name, add it to the Pack's first Route filter and the Pipeline's first Eval Function. An event still held in `_raw` needs a Parser before the Pack.

Before you route live traffic through the Pack, check the [field names](#fields) against your logs. The Pack clears those fields even when it has no database to fill them from. Rename any you want to keep before the event reaches the Pack.

The example databases cover only the addresses in the sample events. You can try those in the preview. For real addresses, install the databases in the next step.

### 2. Give it the databases

Each GeoIP Function in the Pipeline reads one database. Turn off the ones you don't want, and a script in the Pack keeps the others current: `default/updates/update.js`. It finds each database's newest build, uploads it to Cribl, waits until every Worker has it, points the Function at it and deploys. Your Workers keep running.

It needs:

- **An InternetData API key** with **Download databases** turned on under its **Permissions**. Create one in the [console](https://app.internetdata.io/?utm_source=readme&utm_medium=referral&utm_campaign=cribl-plugin). A free key, with no card, downloads the open databases: IP Country, IP ASN, Tor IP and Relay IP. The others take a [database license](https://internetdata.io/databases?utm_source=readme&utm_medium=referral&utm_campaign=cribl-plugin), and the script leaves a database you have no license for as it is.
- **A Cribl user** who may edit and deploy the Worker Group. On Cribl.Cloud, that is an API Credential, with its Client ID as the username and its Client Secret as the password.
- **Cribl Stream 4.21 or later.** For an earlier one, see [Cribl Stream 4.20 and earlier](#cribl-stream-420-and-earlier).

**On your own Workers**, let Cribl run it once a day:

1. Under **Worker Group Settings** > **Security** > **Secrets**, add two secrets: a **Text** one named `internetdata_api_key` that holds the key, and a **Username with password** one named `internetdata_updates` for the Cribl user.
2. Add a **Script** Collector, choose **Manage as JSON**, and paste this. Change `CRIBL_URL` to your Leader's address, as the Workers reach it, and `CRIBL_GROUP` to the Worker Group's name:

```json
{
  "id": "internetdata_databases",
  "type": "collection",
  "ttl": "4h",
  "schedule": {
    "enabled": true,
    "cronSchedule": "17 15 * * *",
    "maxConcurrentRuns": 1,
    "skippable": true,
    "run": { "mode": "run", "logLevel": "info" }
  },
  "collector": {
    "type": "script",
    "conf": {
      "shell": "/bin/bash",
      "discoverScript": "echo databases",
      "collectScript": "\"$(readlink /proc/$PPID/exe)\" node \"$CRIBL_HOME/default/cc-stream-internetdata-ip-enrichment/updates/update.js\"",
      "envVars": [
        { "name": "INTERNETDATA_API_KEY", "value": "C.Secret('internetdata_api_key', 'text').value" },
        { "name": "CRIBL_URL", "value": "'https://cribl.example.com:9000'" },
        { "name": "CRIBL_USERNAME", "value": "C.Secret('internetdata_updates', 'credentials').username" },
        { "name": "CRIBL_PASSWORD", "value": "C.Secret('internetdata_updates', 'credentials').password" },
        { "name": "CRIBL_GROUP", "value": "'default'" }
      ]
    }
  },
  "input": {
    "type": "collection",
    "sendToRoutes": false,
    "pipeline": "passthru",
    "output": "devnull"
  }
}
```

3. Commit and deploy, then select **Run** beside the Collector, and **Full Run**. From then on it runs once a day.

**On Cribl.Cloud's own Workers**, which run no scripts, run the same file each day from any machine with Node.js 20 or later:

```bash
export INTERNETDATA_API_KEY CRIBL_USERNAME CRIBL_PASSWORD
export CRIBL_URL=https://main-example.cribl.cloud CRIBL_GROUP=default
node update.js
```

The script never ships a colleague's work. It stops, and says why, while the Worker Group has commits that aren't deployed, or the Pack has changes that aren't committed. It also fails, so that the job shows it, when a license ends for a database you still use.

### What it takes

- **Memory**: each Worker Process holds every database it reads, up to 100 MB for the four open ones and up to 900 MB for all thirteen.
- **Disk**: Cribl allows 2 GB of lookup files in a Worker Group. All thirteen databases take 0.9 GB, and twice that from one update to the next, since the last build is kept until then.
- **A gap at each update**: as a Worker switches to the new files, events pass through without these fields for about ten seconds, or longer with the largest databases. The Pack still clears any values the event brought in under those names. Where that matters, keep the files on the Workers' own disks instead, as below.

### Cribl Stream 4.20 and earlier

Those versions send lookup files to the Workers through the Leader's Git repository, which would keep every day's build. Put the files on the disks of the Leader and of each Worker instead, in the `state/internetdata` folder of Cribl's own, and give each GeoIP Function its file's full path, such as `/opt/cribl/state/internetdata/ip_asn_v1.mmdb`. Restart the Workers after an update, since a Worker reads a file under the same name only as it starts.

A single instance has no Workers to send files to, so there the script works on earlier versions too.

## Fields

The table shows the fields for the source address. The destination has the same fields with `dest_ip_` in place of `src_ip_`. The Pack clears these fields on every event, even one without an address. It sets a field only when a database has a value for it, and a flag only when it's true.

To rename a field, change its name in the Eval Function that writes it, in the two Code Functions in the same Pipeline and in the one in `passthru`. To keep your own field under that name, disable its row in the Eval and remove its line from all three Code Functions. Turning off the GeoIP Function alone still clears the field.

| Field | Holds | Database |
| --- | --- | --- |
| `src_ip_country` | A two-letter country code | IP Country, or IP Geolocation |
| `src_ip_region`, `src_ip_city` | The region and the city, by name | IP Geolocation |
| `src_ip_latitude`, `src_ip_longitude` | Coordinates, as numbers | IP Geolocation |
| `src_ip_asn`, `src_ip_as_name` | The network's AS number and who runs it | IP ASN |
| `src_ip_as_type` | `isp`, `hosting`, `business`, `education` or `government` | IP ASN |
| `src_ip_company`, `src_ip_company_domain`, `src_ip_company_type` | The company behind the address | IP Company |
| `src_ip_vpn`, `src_ip_vpn_provider` | `true` for a VPN server, and whose it is | VPN IP |
| `src_ip_tor` | `true` for a Tor node | Tor IP |
| `src_ip_relay`, `src_ip_relay_provider` | `true` for a privacy relay, such as iCloud Private Relay, and whose it is | Relay IP |
| `src_ip_hosting`, `src_ip_hosting_provider` | `true` for a server at a hosting or cloud provider, and which | Hosting IP |
| `src_ip_proxy` | The kinds of proxy the address is: `residential`, `mobile`, `datacenter`, `isp` or `public` | Residential, Mobile, Datacenter, ISP and Public Proxy IP |

A public proxy counts for a source address where the proxy's own requests come out of it, and for a destination address where it takes connections.

## Upgrades

Starting with 1.0.2, if your logs already have a field such as `src_ip_relay`, rename it before the event reaches the Pack to keep the original value. Other fields, such as `src_ip_note`, stay as they are.

An update changes the Pack's Pipeline, so Cribl sees the Pack as modified and asks before it overwrites it. Overwrite it, make your own changes to the Pipeline again, then commit, deploy and run the update once: until it has run, the Functions read the example files again.

## Release Notes

### Version 1.0.3 - 2027-01-01

- When a database has no answer, the Pack leaves the field out of the event. Previously, a later Function could still see its name.

### Version 1.0.2 - 2026-12-31

- An event can no longer set its own lookup results, even if it has no IP address. See [Upgrades](#upgrades) if you use any of the same field names.

### Version 1.0.1 - 2026-12-31

- An event whose address field holds a list, a number or an object is no longer lost: the first address in it is looked up
- Addresses written with a port, in brackets, or as `::ffff:198.51.100.66` are found
- An update never removes a lookup file of your own, and goes on after a commit whose answer got lost

### Version 1.0.0 - 2026-12-23

- Initial release

## Contributing to the Pack

Tell us what is missing or wrong at support@internetdata.io, or in an [issue on GitHub](https://github.com/internetdata/cribl-plugin/issues), where a pull request is welcome too. You can also find us in `#packs` on [Cribl Community Slack](https://cribl-community.slack.com/).

`bash scripts/e2e.sh` runs the Pack in Cribl Stream's own image, by itself and in a Leader with a Worker, against a stand-in for InternetData. `scripts/examples.sh` writes the example databases and the sample events.

## Other Libraries

There are official InternetData client libraries available for many languages including PHP, Python, Go, Java, and Ruby. See our GitHub at https://github.com/internetdata for more.

## About InternetData

Geolocation, anonymity, ownership, network, service and domain data for any IP address, AS or domain, by API or as databases you download.

[<picture><source media="(prefers-color-scheme: dark)" srcset="https://s3.internetdata.io/internetdata-public/brand/logo-dark.svg"><img src="https://s3.internetdata.io/internetdata-public/brand/logo.svg" alt="InternetData" height="40"/></picture>](https://internetdata.io/?utm_source=readme&utm_medium=referral&utm_campaign=cribl-plugin)

## License

This Pack uses the [MIT License](LICENSE).
