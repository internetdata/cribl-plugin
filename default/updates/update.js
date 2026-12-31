// Puts the current build of each InternetData database in the Pack's GeoIP functions, through Cribl's API: it uploads
// the new files under names of their own, waits until every Worker has them, then points the functions at them and
// deploys. Running Workers load a file under a new name at once, where one replaced under its old name waits for a
// restart.
//
// It needs nothing but Node.js 20 or later, and Cribl has one of its own:
//   cribl node update.js
//
// INTERNETDATA_API_KEY            a key with the "Download databases" permission
// CRIBL_URL                       the Leader's address, or Cribl.Cloud's (http://127.0.0.1:9000)
// CRIBL_USERNAME, CRIBL_PASSWORD  a local user, or a Cribl.Cloud API Credential's Client ID and Client Secret
// CRIBL_GROUP                     the Worker Group (default)
// CRIBL_PACK                      the Pack's ID, where you renamed it
//
// It writes a line of JSON for each database, and exits with 1 when anything failed.
'use strict';

const { createHash } = require('node:crypto');

const userAgent = 'internetdata-cribl/1.0.1';
const internetdata = process.env.INTERNETDATA_URL || 'https://internetdata.io';
const leader = (process.env.CRIBL_URL || 'http://127.0.0.1:9000').replace(/\/+$/, '');
const group = process.env.CRIBL_GROUP || 'default';
const pack = process.env.CRIBL_PACK || 'cc-stream-internetdata-ip-enrichment';
const pipelineId = 'internetdata_ip_enrichment';
// How long the Workers get to fetch the new files, and one the Leader can't ask about them.
const patience = Number(process.env.CRIBL_WAIT_SECONDS || 600) * 1000;
const unanswered = Math.min(patience, 180_000);

// What a commit of this script's begins with, which tells one apart from a colleague's.
const signature = 'InternetData: ';

let distributed;
let inPack;
let token;
let signedIn = 0;

async function main() {
    const key = setting('INTERNETDATA_API_KEY');
    const { BUILD: build, distMode } = (await cribl('GET', '/system/info')).items[0];
    distributed = distMode !== 'single';
    if (distributed && !atLeast(build.VERSION, 4, 21)) {
        // Before 4.21 a lookup file reaches the Workers through the Leader's Git repository, which keeps every build.
        throw new Error(
            `Cribl ${build.VERSION} can't take databases this way, which needs 4.21 or later: the README has another`,
        );
    }
    inPack = `${distributed ? `/m/${group}` : ''}/p/${pack}`;
    await nothingPending();

    const wanted = [];
    let failed = false;
    for (const { id, disabled, conf } of (await readPipeline()).conf.functions) {
        const database = id === 'geoip' && !disabled && databaseOf(conf.file);
        if (!database || wanted.some((change) => change.from === conf.file)) {
            continue;
        }
        try {
            const { updated } = await ask(key, 'metadata', database);
            wanted.push({
                database,
                build: updated,
                from: conf.file,
                to: `${database}_${updated.replaceAll('-', '')}.mmdb`,
            });
        } catch (error) {
            failed = true;
            say({ database, result: 'failed', reason: error.message });
        }
    }
    for (const { database, build: current } of wanted.filter((change) => change.from === change.to)) {
        say({ database, build: current, result: 'current' });
    }
    const changes = wanted.filter((change) => change.from !== change.to);
    if (changes.length === 0) {
        return failed;
    }

    const held = await removeLeftovers(changes.map((change) => change.to));
    const ready = [];
    for (const change of changes) {
        try {
            if (!held.has(change.to)) {
                await copy(key, change.database, change.to);
                held.add(change.to);
            }
            ready.push(change);
        } catch (error) {
            // A database you never had a license for stays on its example, which says nothing of real addresses. One
            // whose license has ended goes on answering from its last build, so that is a failure to look at.
            const example = change.from.endsWith('_example.mmdb');
            failed ||= !(error.unlicensed && example);
            say({
                database: change.database,
                result: error.unlicensed && example ? 'not licensed' : 'failed',
                reason:
                    error.unlicensed && !example
                        ? `${error.message}, and ${change.from} is still in use: turn its Function off`
                        : error.message,
            });
        }
    }
    if (ready.length > 0) {
        await switchTo(ready);
    }
    return failed;
}

// Points the Functions at their new files, once the Workers have those.
async function switchTo(changes) {
    if (distributed) {
        await everyWorkerHas(changes.map((change) => change.to));
        // Copying and waiting can take long enough for a colleague to have changed something.
        await nothingPending();
    }
    const before = await readPipeline();
    const pipeline = structuredClone(before);
    for (const fn of pipeline.conf.functions.filter(({ id }) => id === 'geoip')) {
        fn.conf.file = changes.find((change) => change.from === fn.conf.file)?.to ?? fn.conf.file;
    }
    const files = changes.map((change) => change.to);
    let version;
    try {
        await cribl('PATCH', `${inPack}/pipelines/${pipelineId}`, pipeline);
        version = distributed && (await commit(files));
    } catch (error) {
        // The answer can get lost where the commit didn't, and then the old Pipeline would be a change on top of it.
        version = distributed && (await landed(files));
        if (!version) {
            // The files the Functions had are still there.
            await cribl('PATCH', `${inPack}/pipelines/${pipelineId}`, before).catch((undo) =>
                say({ result: 'not undone', reason: undo.message }),
            );
            throw error;
        }
    }
    if (version) {
        // Should this fail, the next run deploys it.
        await deploy(version);
    }
    for (const { database, build } of changes) {
        say({ database, build, result: 'updated' });
    }
}

async function readPipeline() {
    return (await cribl('GET', `${inPack}/pipelines/${pipelineId}`)).items[0];
}

// databaseOf reads a database's ID from a file's name: ip_asn_v1 of ip_asn_v1_example.mmdb and ip_asn_v1_20261223.mmdb.
// A file of any other name is somebody else's, to be neither asked about nor removed.
function databaseOf(file) {
    const ours =
        'ip_(?:country|geolocation|asn|company)(?:_extended)?|(?:relay|tor|vpn|ispproxy|hosting)_ip|' +
        'vpn_ip_extended|(?:mob|res|pub|dc)proxy_ip_\\d+d';
    return new RegExp(`^((?:${ours})_v\\d+)(?:_(?:example|\\d{8}))?\\.mmdb$`).exec(file)?.[1];
}

// A deploy ships every committed change of the Worker Group, so it waits for a colleague's to be deployed first, and a
// change to the Pack that no one has committed isn't this script's to commit.
async function nothingPending() {
    if (!distributed) {
        return;
    }
    const {
        items: [status],
    } = await cribl('GET', `/m/${group}/version/status`);
    if (status.files.some(({ path }) => path.startsWith(`groups/${group}/`) && path.includes(`/${pack}/`))) {
        throw new Error(
            `the Pack has changes that aren't committed: commit and deploy the Worker Group ${group} first`,
        );
    }
    const version = (await cribl('GET', `/master/groups/${group}`)).items[0]?.configVersion;
    const {
        items: [newest, previous],
    } = await cribl('GET', `/m/${group}/version?count=2`);
    const deployed = (commit) => Boolean(version && commit?.hash.startsWith(version));
    if (deployed(newest)) {
        return;
    }
    if (isOurs(newest?.message) && deployed(previous)) {
        await deploy(newest.hash);
        return;
    }
    throw new Error(
        `the Worker Group ${group} has commits that aren't deployed, which this would ship too: deploy it first`,
    );
}

// Removes the builds the last update replaced, kept until now in case it had to be undone, and answers what is left. A
// file that any Pipeline of the Pack reads stays, as does one that an update that broke off has brought already.
async function removeLeftovers(wanted) {
    const { items: pipelines } = await cribl('GET', `${inPack}/pipelines`);
    const inUse = new Set(pipelines.flatMap(({ conf }) => (conf.functions ?? []).map((fn) => fn.conf?.file)));
    const held = new Set((await cribl('GET', `${inPack}/system/lookups`)).items.map((lookup) => lookup.id));
    for (const file of held) {
        if (!/_\d{8}\.mmdb$/.test(file) || !databaseOf(file) || inUse.has(file) || wanted.includes(file)) {
            continue;
        }
        try {
            await cribl('DELETE', `${inPack}/system/lookups/${file}`);
            held.delete(file);
        } catch (error) {
            say({ result: 'not removed', file, reason: error.message });
        }
    }
    return held;
}

// Streams a database from InternetData to the Leader, and keeps it only once its checksum matches.
async function copy(key, database, file) {
    const lookups = `${inPack}/system/lookups`;
    const download = await fetch(databaseUrl('download', database), {
        headers: headersFor(key),
        signal: AbortSignal.timeout(1_800_000),
    });
    if (!download.ok) {
        throw await refusal(download);
    }
    const hash = createHash('sha256');
    async function* hashed() {
        for await (const chunk of download.body) {
            hash.update(chunk);
            yield chunk;
        }
    }
    const { filename } = await cribl('PUT', `${lookups}?filename=${file}`, hashed());
    const { checksums } = await ask(key, 'checksum', database);
    if (hash.digest('hex') !== checksums.sha256) {
        throw new Error('the download does not match its checksum');
    }
    await cribl('POST', lookups, {
        id: file,
        fileInfo: { filename },
        ...(distributed && { deploy: { mode: 'auto', delay: 1 } }),
    });
}

async function everyWorkerHas(files) {
    const started = Date.now();
    for (;;) {
        const { items } = await cribl('GET', '/master/workers');
        const workers = items.filter((worker) => worker.group === group && worker.status === 'healthy');
        const states = await Promise.all(
            workers.map(async (worker) => {
                try {
                    const lookups = await cribl('GET', `/w/${worker.id}/p/${pack}/system/lookups`);
                    const names = new Set(lookups.items.map((lookup) => lookup.id));
                    return files.every((file) => names.has(file)) ? 'ready' : 'waiting';
                } catch {
                    return Date.now() - started < unanswered ? 'waiting' : 'ready';
                }
            }),
        );
        const waiting = states.filter((state) => state === 'waiting').length;
        if (waiting === 0) {
            return;
        }
        if (Date.now() - started > patience) {
            // One that gets its files later loads them then.
            say({
                result: 'going on',
                reason: `${waiting} of ${workers.length} Workers have not reported the new files`,
            });
            return;
        }
        await new Promise((resolve) => setTimeout(resolve, 5000));
    }
}

async function commit(files) {
    const {
        items: [{ commit: version }],
    } = await cribl('POST', '/version/commit', {
        message: messageOf(files),
        group,
        files: [`groups/${group}/local/${pack}/pipelines/${pipelineId}/conf.yml`, `groups/${group}/.gitignore`],
    });
    return version;
}

function messageOf(files) {
    return `${signature}${files.join(', ')}`;
}

// isOurs tells an update's commit from a colleague's whose message begins like one.
function isOurs(message = '') {
    return message.startsWith(signature) && message.slice(signature.length).trim().split(', ').every(databaseOf);
}

// landed is the commit of these files, where it is the newest. Without an answer it throws, since an undo on top of a
// commit that did land would stop every later update.
async function landed(files) {
    for (let tries = 1; ; tries++) {
        try {
            const { items } = await cribl('GET', `/m/${group}/version?count=1`);
            return items[0]?.message.trim() === messageOf(files) ? items[0].hash : undefined;
        } catch (error) {
            if (tries === 6) {
                throw error;
            }
            await new Promise((resolve) => setTimeout(resolve, 5000));
        }
    }
}

function deploy(version) {
    return cribl('PATCH', `/products/stream/groups/${group}/deploy`, { version });
}

async function signIn() {
    const username = setting('CRIBL_USERNAME');
    const password = setting('CRIBL_PASSWORD');
    if (new URL(leader).hostname.endsWith('.cribl.cloud')) {
        const { access_token: issued } = await send('POST', 'https://login.cribl.cloud/oauth/token', {
            grant_type: 'client_credentials',
            client_id: username,
            client_secret: password,
            audience: 'https://api.cribl.cloud',
        });
        return issued;
    }
    return (await send('POST', `${leader}/api/v1/auth/login`, { username, password })).token;
}

async function cribl(method, path, body) {
    // A Leader of your own signs one out after an hour, and copying the largest databases can take longer.
    if (Date.now() - signedIn > 1_200_000) {
        token = await signIn();
        signedIn = Date.now();
    }
    return send(method, `${leader}/api/v1${path}`, body, { authorization: `Bearer ${token}` });
}

// send makes one call to Cribl, whose errors come with a message in place of items.
async function send(method, url, body, headers = {}) {
    const stream = typeof body?.next === 'function';
    const res = await fetch(url, {
        method,
        headers: { ...headers, 'content-type': stream ? 'application/octet-stream' : 'application/json' },
        body: stream || body === undefined ? body : JSON.stringify(body),
        // A commit takes a Leader with a large Git repository more than a minute.
        signal: AbortSignal.timeout(stream ? 1_800_000 : url.endsWith('/version/commit') ? 600_000 : 60_000),
        ...(stream && { duplex: 'half' }),
    });
    const text = await res.text();
    let answer;
    try {
        answer = JSON.parse(text);
    } catch {
        answer = {};
    }
    if (!res.ok || answer.status === 'error') {
        const { pathname } = new URL(url);
        throw new Error(`Cribl refused ${method} ${pathname} (${res.status}): ${answer.message || text.slice(0, 200)}`);
    }
    return answer;
}

async function ask(key, what, database) {
    const res = await fetch(databaseUrl(what, database), {
        headers: headersFor(key),
        signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) {
        throw await refusal(res);
    }
    return res.json();
}

function databaseUrl(what, database) {
    return `${internetdata}/api/v2/database/${what}?id=${database}${what === 'metadata' ? '' : '&format=mmdb'}`;
}

function headersFor(key) {
    return { authorization: `Bearer ${key}`, 'user-agent': userAgent };
}

const refusals = {
    UNAUTHORIZED: 'InternetData does not accept the key, or the key lacks the "Download databases" permission',
    NOT_LICENSED: 'your organization has no license for it',
    LICENSE_EXPIRED: 'its license has ended',
    IP_NOT_ALLOWED: 'the key may not be used from this address',
    INVALID_FORMAT: 'it is not built as an MMDB file',
};

// refusal is why InternetData didn't answer, with a missing license told apart from a failure.
async function refusal(res) {
    const { rc } = await res.json().catch(() => ({}));
    const refused = new Error(refusals[rc] || `InternetData answered ${rc || res.status}`);
    refused.unlicensed = rc === 'NOT_LICENSED' || rc === 'LICENSE_EXPIRED';
    return refused;
}

function atLeast(version, major, minor) {
    const [ours, theirs] = [version.split('.').map(Number), [major, minor]];
    return ours[0] > theirs[0] || (ours[0] === theirs[0] && ours[1] >= theirs[1]);
}

function setting(name) {
    const value = (process.env[name] || '').trim();
    if (!value) {
        throw new Error(`${name} is not set`);
    }
    return value;
}

function say(line) {
    console.log(JSON.stringify({ time: new Date().toISOString(), ...line }));
}

main().then(
    (failed) => {
        process.exitCode = failed ? 1 : 0;
    },
    (error) => {
        say({ result: 'failed', reason: error.message });
        console.error(error.message);
        process.exitCode = 1;
    },
);
