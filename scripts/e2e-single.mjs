// The Pack in a single instance: its sample events field by field, then its databases updated. scripts/e2e.sh runs it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { databaseApi, install, pack, pipeline, signedIn, sleep, update } from './stand-in.mjs';

const cribl = await signedIn('single');
await install(cribl);

async function preview(what) {
    const { items } = await cribl('POST', `/p/${pack}/preview`, {
        mode: 'pipe',
        pipelineId: pipeline,
        level: 3,
        ...what,
    });
    return items.map((event) =>
        Object.fromEntries(Object.entries(event).filter(([name]) => /^(src|dest)_ip_/.test(name))),
    );
}

const sample = await preview({ sampleId: 'internetdata' });
assert.equal(sample.length, 120);
assert.deepEqual(sample[2], {
    src_ip_country: 'DE',
    src_ip_region: 'Hesse',
    src_ip_city: 'Frankfurt am Main',
    src_ip_latitude: 50.11092,
    src_ip_longitude: 8.68213,
    src_ip_asn: 64497,
    src_ip_as_name: 'Example Hosting',
    src_ip_as_type: 'hosting',
    src_ip_company: 'Example Hosting',
    src_ip_company_domain: 'example.net',
    src_ip_company_type: 'hosting',
    src_ip_vpn: true,
    src_ip_vpn_provider: 'example_vpn',
    src_ip_hosting: true,
    src_ip_hosting_provider: 'example_hosting',
});
// Every field the Pipeline can write shows on some sample event, whichever format named the address.
const written = new Set(sample.flatMap((event) => Object.keys(event)));
const { conf } = (await cribl('GET', `/p/${pack}/pipelines/${pipeline}`)).items[0];
const fields = conf.functions
    .flatMap((fn) => (fn.conf.add || []).map((row) => row.name))
    .filter((name) => !name.startsWith('__'));
assert.deepEqual(
    fields.filter((name) => name.startsWith('src_') && !written.has(name)),
    [],
);

const one = async (event) => (await preview({ events: [{ _raw: 'x', ...event }] }))[0];
assert.equal((await one({ src_ip: '198.51.100.66' })).src_ip_tor, true);
assert.equal((await one({ src_ip: '192.0.2.130' })).src_ip_relay_provider, 'apple_private_relay');
assert.equal((await one({ src_ip: '203.0.113.50' })).src_ip_proxy, 'residential');
// A proxy that only takes connections in is one where events go, and not one they come from.
assert.equal((await one({ src_ip: '198.51.100.81' })).src_ip_proxy, undefined);
assert.equal((await one({ dest_ip: '198.51.100.81' })).dest_ip_proxy, 'public');
for (const src_ip of ['[2001:db8::7]:443', '2001:db8::7/128']) {
    assert.equal((await one({ src_ip })).src_ip_asn, 64499, src_ip);
}
assert.deepEqual(await one({ src_ip: '2001:db8::7' }), {
    src_ip_country: 'SE',
    src_ip_asn: 64499,
    src_ip_as_name: 'Example Networks',
    src_ip_as_type: 'isp',
});
for (const event of [
    { src_ip: '10.0.0.1', dest_ip: '192.168.1.1' },
    { src_ip: 'not an address' },
    { src_ip: '' },
    { src_ip: 'fd00::1' },
    { src_ip: '::ffff:10.0.0.1' },
    // A GeoIP function drops an event whose address isn't text, so none may reach one.
    { src_ip: 12 },
    { src_ip: `${':'.repeat(30_000)}x` },
    { src_ip: { v4: '198.51.100.66' } },
    { src_ip: 'aa:bb:cc:dd:ee:ff' },
    // Nor is one cut down to another address, which would get that one's answer.
    { src_ip: '2001:db8::7;x' },
    { src_ip: '198.51.100.0/24' },
    {},
]) {
    assert.deepEqual(await one(event), {}, JSON.stringify(event));
}
// A field name another way of logging uses, nested or not, finds its address too.
for (const event of [
    { srcip: '198.51.100.66' },
    { source: { ip: '198.51.100.66' } },
    { 'id.orig_h': '198.51.100.66' },
    { src: '198.51.100.66' },
    // As a server that listens on IPv6 writes an IPv4 visitor.
    { src_ip: '::ffff:198.51.100.66' },
    { src_ip: ['198.51.100.66', '10.0.0.1'] },
    { src_ip: '198.51.100.66, 10.0.0.1' },
    { src_ip: '198.51.100.66:51514' },
    { src_ip: '198.51.100.66/32' },
]) {
    assert.equal((await one(event)).src_ip_tor, true, JSON.stringify(event));
}
// An incoming flag must never stand in for a database answer, even when the lookup is skipped.
const notes = { src_ip_note: 'source', dest_ip_note: 'destination' };
const incoming = Object.fromEntries(fields.map((name) => [name, 'old']));
const addresses = { src_ip: '198.51.100.10', dest_ip: '2001:db8::7' };
assert.deepEqual(await one({ ...addresses, ...notes, ...incoming }), { ...await one(addresses), ...notes });
assert.deepEqual(await one({ ...notes, ...incoming, src_ip: '10.0.0.1', dest_ip: 'invalid' }), notes);
assert.deepEqual(await one({ ...notes, ...incoming, src_ip: '8.8.8.8', dest_ip: '1.1.1.1' }), notes);
assert.deepEqual(await preview({ pipelineId: 'passthru', events: [{ _raw: 'x', ...notes, ...incoming }] }), [notes]);
assert.equal((await one({ src_ip: '198.51.100.10', src_ip_country: 'FR' })).src_ip_country, 'DE');

const api = databaseApi(8080);
const env = { CRIBL_URL: 'http://single:9000', INTERNETDATA_URL: 'http://test-single:8080' };
// A lookup of the Pack's owner, whose name is shaped like one of ours, and which no update may touch.
const theirs = 'asn_v1_20260101.mmdb';
const { filename } = await cribl(
    'PUT',
    `/p/${pack}/system/lookups?filename=${theirs}`,
    readFileSync('/pack/data/lookups/tor_ip_v1_example.mmdb'),
);
await cribl('POST', `/p/${pack}/system/lookups`, { id: theirs, fileInfo: { filename } });
const first = await update(env);
assert.equal(first.code, 0, JSON.stringify(first.lines));
assert.equal(first.lines.filter((line) => line.result === 'updated').length, 12);
assert.deepEqual(
    first.lines.filter((line) => line.result !== 'updated').map((line) => [line.database, line.result]),
    [['resproxy_ip_1d_v1', 'not licensed']],
);
assert.match([...api.agents].join(), /^internetdata-cribl\/\d+\.\d+\.\d+$/);
assert.equal((await update(env)).lines.filter((line) => line.result === 'current').length, 12);
assert.equal(api.downloads.length, 12);
assert.equal((await one({ src_ip: '198.51.100.66' })).src_ip_tor, true);

// The next build's Tor IP knows other addresses, and the build before last is gone.
Object.assign(api, { updated: '2026-12-24', swapped: true });
await update(env);
await sleep(1000);
assert.deepEqual(
    [(await one({ src_ip: '198.51.100.66' })).src_ip_tor, (await one({ src_ip: '198.51.100.10' })).src_ip_tor],
    [undefined, true],
);
Object.assign(api, { updated: '2026-12-25' });
await update(env);
const files = (await cribl('GET', `/p/${pack}/system/lookups`)).items
    .map((lookup) => lookup.id)
    .filter((id) => id.startsWith('tor_ip') || id === theirs);
assert.deepEqual(files.sort(), [theirs, 'tor_ip_v1_20261224.mmdb', 'tor_ip_v1_20261225.mmdb', 'tor_ip_v1_example.mmdb']);

// An upgrade over a Pack that updates have changed puts the examples back, and one more update the databases.
await install(cribl);
assert.equal((await one({ src_ip: '198.51.100.66' })).src_ip_tor, true);
assert.equal((await update(env)).lines.filter((line) => line.result === 'updated').length, 12);
assert.equal((await one({ src_ip: '198.51.100.66' })).src_ip_tor, undefined);

// A file kept on the Worker's own disk, by its full path, which the updater leaves alone.
const {
    items: [byPath],
} = await cribl('GET', `/p/${pack}/pipelines/${pipeline}`);
byPath.conf.functions.find((fn) => /^tor_ip/.test(fn.conf.file)).conf.file =
    '/volume/state/internetdata/tor_ip_v1.mmdb';
await cribl('PATCH', `/p/${pack}/pipelines/${pipeline}`, byPath);
assert.equal((await one({ src_ip: '198.51.100.66' })).src_ip_tor, true);
assert.equal(
    (await update(env)).lines.some((line) => line.database === 'tor_ip_v1'),
    false,
);

// A license that ended fails the run, since its last build goes on answering.
Object.assign(api, { updated: '2026-12-27', expired: ['vpn_ip_v1'] });
const ended = await update(env);
const expired = ended.lines.find((line) => line.database === 'vpn_ip_v1');
assert.deepEqual(
    [
        ended.code,
        expired.result,
        expired.reason.includes('its license has ended, and vpn_ip_v1_20261225.mmdb is still in use'),
    ],
    [1, 'failed', true],
);
assert.equal(ended.lines.filter((line) => line.result === 'updated').length, 10);

// A wrong key changes nothing and says so.
Object.assign(api, { updated: '2026-12-26' });
const refused = await update({ ...env, INTERNETDATA_API_KEY: 'wrong' });
assert.deepEqual([refused.code, refused.lines[0].reason.includes('does not accept the key')], [1, true]);

// Inspect the names before preview serializes the event. An undefined field still counts in a schema check.
for (const pipelineId of [pipeline, 'passthru']) {
    const path = `/p/${pack}/pipelines/${pipelineId}`;
    const { items: [pipe] } = await cribl('GET', path);
    pipe.conf.functions.push({
        id: 'eval',
        filter: 'true',
        disabled: false,
        conf: { add: [{ name: 'src_ip_keys', value: 'Object.keys(__e)' }] },
    });
    await cribl('PATCH', path, pipe);
    const events = [{ _raw: 'x' }, { _raw: 'y', ...notes, ...incoming }];
    for (const row of await preview({ pipelineId, events })) {
        assert.deepEqual(row.src_ip_keys.filter((key) => fields.includes(key)), []);
    }
}
// An address that reaches the output Evals can have no answers, or just a few on one side.
const lookups = [
    { _raw: 'miss', src_ip: '8.8.8.8', dest_ip: '1.1.1.1' },
    { _raw: 'stale', src_ip: '8.8.8.8', dest_ip: '1.1.1.1', ...incoming },
    { _raw: 'source', src_ip: '2001:db8::7', dest_ip: '1.1.1.1', ...incoming },
    { _raw: 'destination', src_ip: '8.8.8.8', dest_ip: '2001:db8::7' },
];
const results = await preview({ events: lookups.map((event) => ({ ...event, ...notes })) });
assert.equal(results.length, lookups.length);
const found = ['asn', 'as_name', 'as_type', 'country'];
const expected = [[], [], found.map((name) => 'src_ip_' + name), found.map((name) => 'dest_ip_' + name)];
for (const [i, row] of results.entries()) {
    const keys = row.src_ip_keys.filter((key) => fields.includes(key));
    assert.deepEqual(keys.sort(), expected[i].sort(), lookups[i]._raw);
    assert.equal(row.src_ip_note, notes.src_ip_note);
    assert.equal(row.dest_ip_note, notes.dest_ip_note);
}
console.log('ok: in a single instance, the sample events show every field and the databases are replaced');
process.exit(0);
