// The Pack in a Leader and a Worker: live events through a Route, while the databases are replaced, then the scheduled
// collector. scripts/e2e.sh runs it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { databaseApi, install, pack, pipeline, signedIn, sleep, until, update } from './stand-in.mjs';

// What the Worker sends on lands here.
const received = [];
createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk)).on('end', () => {
        received.push(
            ...body
                .trim()
                .split('\n')
                .map((line) => JSON.parse(line)),
        );
        res.end('ok');
    });
}).listen(9999);

const cribl = await signedIn('leader');
const scope = '/m/default';
await until('the Worker', 120, async () =>
    (await cribl('GET', '/master/workers')).items.some((worker) => worker.status === 'healthy'),
);
await until('the group', 90, async () => {
    const {
        items: [settings],
    } = await cribl('GET', `${scope}/system/settings/conf`);
    return cribl('PATCH', `${scope}/system/settings/conf`, {
        ...settings,
        workers: { count: 2, minimum: 1, memory: 1024 },
    });
});
// The Leader starts the group's own process again for that.
await sleep(5000);
await until('the group again', 90, () => cribl('GET', `${scope}/packs`));
await sleep(3000);
await install(cribl, scope);
await cribl('POST', `${scope}/system/outputs`, {
    id: 'test',
    type: 'webhook',
    method: 'POST',
    url: 'http://test-distributed:9999/',
    format: 'ndjson',
    flushPeriodSec: 1,
    compress: false,
});
await cribl('POST', `${scope}/system/inputs`, {
    id: 'test',
    type: 'http_raw',
    host: '0.0.0.0',
    port: 10081,
    allowedPaths: ['/*'],
    allowedMethods: ['*'],
    sendToRoutes: true,
    breakerRulesets: ['Cribl'],
    authTokens: [],
});
const {
    items: [routes],
} = await cribl('GET', `${scope}/routes`);
routes.routes.unshift({
    id: 'test',
    name: 'test',
    final: true,
    disabled: false,
    pipeline: `pack:${pack}`,
    output: 'test',
    filter: "__inputId=='http_raw:test'",
    description: 'test',
});
await cribl('PATCH', `${scope}/routes/default`, routes);

const api = databaseApi(8080);
const env = { CRIBL_URL: 'http://leader:9000', INTERNETDATA_URL: 'http://test-distributed:8080' };
const early = await update(env);
assert.deepEqual(
    [early.code, early.lines[0].reason.includes("changes that aren't committed")],
    [1, true],
    JSON.stringify(early.lines),
);

async function commit(message, files) {
    return (await cribl('POST', '/version/commit', { message, group: 'default', files })).items[0].commit;
}
async function deployed(version) {
    await cribl('PATCH', '/products/stream/groups/default/deploy', { version });
    await onWorker(version);
}
const onWorker = (version) =>
    until('the deploy', 90, async () =>
        (await cribl('GET', '/master/workers')).items.every((worker) =>
            version.startsWith(worker.info.cribl.config?.version || worker.info.cribl.configVersion || 'none'),
        ),
    );
await deployed(await commit('the Pack and its Route'));

let sent = 0;
const send = (ip) =>
    fetch('http://worker:10081/', { method: 'POST', body: JSON.stringify({ src_ip: ip, n: sent++ }) }).then((res) =>
        assert.equal(res.status, 200),
    );
await until('the first event', 60, () => send('198.51.100.66').then(() => true));
await until('its enrichment', 30, async () => received.some((event) => event.src_ip_tor));
await sleep(3000);
received.length = 0;
sent = 0;

// A colleague's change, neither committed nor to be: the update leaves it alone.
await cribl('POST', `${scope}/pipelines`, { id: 'colleague', conf: { output: 'default', functions: [] } });
let sending = true;
const stream = (async () => {
    while (sending) {
        // The third isn't text, which a GeoIP function would lose the event over.
        await Promise.all([send('198.51.100.66'), send('198.51.100.10'), send(['198.51.100.66'])]);
        await sleep(100);
    }
})();
const first = await update(env);
assert.equal(first.code, 0, JSON.stringify(first.lines));
assert.equal(first.lines.filter((line) => line.result === 'updated').length, 12, JSON.stringify(first.lines));
const version = (await cribl('GET', '/master/groups/default')).items[0].configVersion;
await onWorker(version);
await sleep(5000);
sending = false;
await stream;
await sleep(3000);
// Cribl reloads a changed Pipeline a few seconds before it has the files back that the deploy cleared away.
const bare = received
    .filter((event) => !event.src_ip_country || (String(event.src_ip) === '198.51.100.66' && !event.src_ip_tor))
    .map((event) => event._time);
const gap = bare.length > 0 ? Math.max(...bare) - Math.min(...bare) : 0;
assert.equal(received.length, sent, 'events lost during the update');
assert.ok(gap < 30, `events went without their fields for ${gap.toFixed(1)} s`);

const {
    items: [status],
} = await cribl('GET', `${scope}/version/status`);
assert.deepEqual(
    status.files.map((file) => file.path),
    ['groups/default/local/cribl/pipelines/colleague/conf.yml'],
);

// Once the colleague commits without deploying, an update would ship it, so it stops.
const theirs = ['groups/default/local/cribl/pipelines/colleague/conf.yml'];
const undeployed = await commit("a colleague's", theirs);
Object.assign(api, { updated: '2026-12-24', swapped: true });
const pending = await update(env);
assert.deepEqual(
    [pending.code, pending.lines[0].reason.includes("commits that aren't deployed")],
    [1, true],
    JSON.stringify(pending.lines),
);
await deployed(undeployed);

// The collector the README gives, with its secrets, run once on the Worker. It finds an update whose deploy failed, and
// makes that good on the way.
await cribl('POST', `${scope}/system/secrets`, { id: 'internetdata_api_key', secretType: 'text', value: 'test-key' });
await cribl('POST', `${scope}/system/secrets`, {
    id: 'internetdata_updates',
    secretType: 'credentials',
    username: 'admin',
    password: 'admin',
});
const collector = JSON.parse(readFileSync('/pack/default/updates/collector.json'));
collector.collector.conf.envVars.find((row) => row.name === 'CRIBL_URL').value = "'http://leader:9000'";
collector.collector.conf.envVars.push({ name: 'INTERNETDATA_URL', value: "'http://test-distributed:8080'" });
await cribl('POST', `${scope}/lib/jobs`, collector);
await deployed(await commit('the collector'));
// New secrets restart the Worker's processes.
await sleep(15000);
await cribl('PATCH', `${scope}/pipelines/colleague`, {
    id: 'colleague',
    conf: { output: 'default', description: 'one', functions: [] },
});
await commit('InternetData: tor_ip_v1_20261224.mmdb', theirs);
const {
    items: [job],
} = await cribl('POST', `${scope}/jobs`, { id: collector.id, run: { mode: 'run', logLevel: 'info' } });
const done = await until('the collector', 240, async () => {
    const {
        items: [run],
    } = await cribl('GET', `${scope}/jobs/${job}`);
    return run.status.state === 'finished' && run.stats.tasks;
});
assert.deepEqual([done.failed, done.finished], [0, 2], JSON.stringify(done));
const files = async () =>
    (await cribl('GET', `${scope}/p/${pack}/pipelines/${pipeline}`)).items[0].conf.functions.map((fn) => fn.conf.file);
assert.ok((await files()).includes('tor_ip_v1_20261224.mmdb'));
await until('the new Tor IP in the events', 60, async () => {
    await send('198.51.100.10');
    await sleep(1500);
    return received.at(-1).src_ip_tor;
});

// A colleague commits while an update copies its files: it stops before the switch, and the next one, once theirs is
// deployed, uses the files that one brought.
await cribl('PATCH', `${scope}/pipelines/colleague`, {
    id: 'colleague',
    conf: { output: 'default', description: 'two', functions: [] },
});
let midway;
Object.assign(api, {
    updated: '2026-12-25',
    onDownload: async () => (midway ??= await commit("InternetData: a colleague's, midway", theirs)),
});
const overtaken = await update(env);
assert.deepEqual(
    [overtaken.code, overtaken.lines.at(-1).reason.includes("commits that aren't deployed")],
    [1, true],
    JSON.stringify(overtaken.lines),
);
assert.ok((await files()).includes('tor_ip_v1_20261224.mmdb'));
assert.ok(!midway.startsWith((await cribl('GET', '/master/groups/default')).items[0].configVersion));
await deployed(midway);
const downloads = api.downloads.length;
// The Leader makes this one's commit, and its answer never arrives.
let dropped = 0;
createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk)).on('end', async () => {
        const { authorization = '', 'content-type': type } = req.headers;
        const answer = await fetch(`http://leader:9000${req.url}`, {
            method: req.method,
            headers: { authorization, 'content-type': type },
            body: chunks.length > 0 ? Buffer.concat(chunks) : undefined,
        });
        const body = Buffer.from(await answer.arrayBuffer());
        if (req.url.endsWith('/version/commit')) {
            dropped++;
            return res.destroy();
        }
        res.writeHead(answer.status, { 'content-type': 'application/json' }).end(body);
    });
}).listen(9100);
const last = await update({ ...env, CRIBL_URL: 'http://test-distributed:9100' });
assert.equal(dropped, 1);
assert.deepEqual([last.code, api.downloads.length], [0, downloads], JSON.stringify(last.lines));
assert.ok((await files()).includes('tor_ip_v1_20261225.mmdb'));
console.log(
    `ok: in a Leader and a Worker, the databases were replaced under live events, none lost, with ` +
        `${gap.toFixed(1)} s without the fields, ` +
        "by the scheduled collector too, and never with a colleague's work",
);
process.exit(0);
