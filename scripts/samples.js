// Writes data/samples/internetdata.json and default/samples.yml: 120 events of the log formats the Pipeline reads,
// whose public addresses are ones the example databases know. scripts/examples.sh runs it.
const { statSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const root = join(__dirname, '..');
// Each with the client address the formats below are given in turn.
const clients = [
    '203.0.113.7',
    '192.0.2.44',
    '198.51.100.10',
    '198.51.100.11',
    '198.51.100.66',
    '192.0.2.130',
    '203.0.113.50',
    '203.0.113.60',
    '198.51.100.20',
    '203.0.113.70',
    '198.51.100.80',
    '198.51.100.81',
    '2001:db8::7',
    '10.20.30.40',
    '203.0.113.200',
];
const servers = ['10.0.0.12', '192.168.4.9', '198.51.100.81', '192.0.2.10'];
const formats = [
    (c, s, t) => ({
        _raw: `${t} fw01 action=allow proto=tcp src_ip=${c} src_port=51514 dest_ip=${s} dest_port=443`,
        src_ip: c,
        dest_ip: s,
    }),
    (c, s, t) => ({
        _raw: `${t} date=2026-12-23 devname="fw02" type="traffic" srcip=${c} dstip=${s} action="accept"`,
        srcip: c,
        dstip: s,
    }),
    (c, s, t) => ({ _raw: `${c} - - [${t}] "GET /login HTTP/1.1" 200 5316`, clientip: c }),
    (c, s, t) => ({
        _raw: `{"eventTime":"${t}","eventName":"ConsoleLogin","sourceIPAddress":"${c}"}`,
        eventName: 'ConsoleLogin',
        sourceIPAddress: c,
    }),
    (c, s, t) => ({
        _raw: `{"@timestamp":"${t}","event":{"category":"network"},"source":{"ip":"${c}"},"destination":{"ip":"${s}"}}`,
        source: { ip: c },
        destination: { ip: s },
    }),
    (c, s, t) => ({
        _raw: `{"ts":"${t}","uid":"C1a2b3","id.orig_h":"${c}","id.resp_h":"${s}","service":"dns"}`,
        'id.orig_h': c,
        'id.resp_h': s,
        service: 'dns',
    }),
    (c, s, t) => ({
        _raw: `{"class_uid":4001,"time":"${t}","src_endpoint":{"ip":"${c}"},"dst_endpoint":{"ip":"${s}"}}`,
        src_endpoint: { ip: c },
        dst_endpoint: { ip: s },
    }),
    (c, s, t) => ({ _raw: `${t} app[312]: worker started`, host: 'app01' }),
];

const start = Date.UTC(2026, 11, 23) / 1000;
const events = Array.from({ length: 120 }, (_, i) => {
    const time = new Date((start + i * 30) * 1000).toISOString();
    return {
        ...formats[i % formats.length](clients[i % clients.length], servers[i % servers.length], time),
        _time: start + i * 30,
    };
});
const file = join(root, 'data/samples/internetdata.json');
writeFileSync(file, `[\n${events.map((event) => JSON.stringify(event)).join(',\n')}\n]\n`);
writeFileSync(
    join(root, 'default/samples.yml'),
    `internetdata:
  sampleName: internetdata_ip_enrichment.log
  description: Firewall, web server, CloudTrail, ECS, Zeek and OCSF events between addresses kept for documentation
  created: ${start * 1000}
  size: ${statSync(file).size}
  numEvents: ${events.length}
`,
);
console.log(`${events.length} events`);
