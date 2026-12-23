// Puts the current build of each InternetData database in the Pack's GeoIP functions, through Cribl's API: it uploads the
// new files under names of their own, waits until every Worker has them, then points the functions at them and deploys.
// Running Workers load a file under a new name at once, where a file replaced under its old name waits for a restart.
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

const userAgent = 'internetdata-cribl/1.0.0';
const internetdata = process.env.INTERNETDATA_URL || 'https://internetdata.io';
const leader = (process.env.CRIBL_URL || 'http://127.0.0.1:9000').replace(/\/+$/, '');
const group = process.env.CRIBL_GROUP || 'default';
const pack = process.env.CRIBL_PACK || 'cc-stream-internetdata-ip-enrichment';
const pipelineId = 'internetdata_ip_enrichment';
// How long the Workers get to fetch the new files, and one the Leader can't ask about them.
const patience = Number(process.env.CRIBL_WAIT_SECONDS || 600) * 1000;
const unanswered = Math.min(patience, 180_000);

let token;

async function main() {
    const key = setting('INTERNETDATA_API_KEY');
    token = await signIn();
    const { BUILD: build, distMode } = (await cribl('GET', '/system/info')).items[0];
    const distributed = distMode !== 'single';
    if (distributed && !atLeast(build.VERSION, 4, 21)) {
        // Before 4.21 a lookup file reaches the Workers through the Leader's Git repository, which keeps every build.
        throw new Error(`Cribl ${build.VERSION} can't take the databases this way: it needs 4.21 or later. See the README for earlier ones`);
    }
    const scope = distributed ? `/m/${group}` : '';
    const inPack = `${scope}/p/${pack}`;
    const pipelinePath = `${inPack}/pipelines/${pipelineId}`;
    const confPath = `groups/${group}/local/${pack}/pipelines/${pipelineId}/conf.yml`;
    if (distributed) {
        await nothingPending();
    }

    const pipeline = (await cribl('GET', pipelinePath)).items[0];
    const before = structuredClone(pipeline);
    const functions = pipeline.conf.functions.filter((fn) => fn.id === 'geoip' && !fn.disabled && databaseOf(fn.conf.file));
    const kept = new Set((await cribl('GET', `${inPack}/system/lookups`)).items.map((lookup) => lookup.id));
    const changes = [];
    let failed = false;
    for (const fn of functions) {
        const database = databaseOf(fn.conf.file);
        try {
            const { updated } = await ask(key, 'metadata', database);
            const file = `${database}_${updated.replaceAll('-', '')}.mmdb`;
            if (fn.conf.file === file) {
                say({ database, build: updated, result: 'current' });
                continue;
            }
            if (changes.length === 0) {
                await removeLeftovers(inPack, kept, pipeline);
            }
            if (!kept.has(file)) {
                await copy(key, database, `${inPack}/system/lookups`, file, distributed);
            }
            changes.push({ fn, file, database, updated });
        } catch (error) {
            failed ||= !error.unlicensed;
            say({ database, result: error.unlicensed ? 'not licensed' : 'failed', reason: error.message });
        }
    }
    if (changes.length === 0) {
        return failed;
    }

    if (distributed) {
        await everyWorkerHas(changes.map((change) => change.file));
    }
    for (const { fn, file } of changes) {
        fn.conf.file = file;
    }
    try {
        await cribl('PATCH', pipelinePath, pipeline);
        if (distributed) {
            await commitAndDeploy(confPath, changes.map((change) => change.file));
        }
    } catch (error) {
        // The files the functions had are still there.
        await cribl('PATCH', pipelinePath, before);
        throw error;
    }
    for (const { database, updated } of changes) {
        say({ database, build: updated, result: 'updated' });
    }
    return failed;
}

// databaseOf reads a database's ID from a file's name: ip_asn_v1 from ip_asn_v1_example.mmdb and ip_asn_v1_20261223.mmdb.
function databaseOf(file) {
    return /^([a-z_]+(?:_\d+d)?_v\d+)(?:_(?:example|\d{8}))?\.mmdb$/.exec(file)?.[1];
}

// A deploy ships every committed change of the Worker Group, so it waits for a colleague's to be deployed first, and a
// change to the Pack that no one has committed isn't this script's to commit.
async function nothingPending() {
    const { items: [status] } = await cribl('GET', `/m/${group}/version/status`);
    if (status.files.some(({ path }) => path.startsWith(`groups/${group}/`) && path.includes(`/${pack}/`))) {
        throw new Error(`the Pack has changes that aren't committed: commit and deploy the Worker Group ${group} first`);
    }
    const { items: [newest] } = await cribl('GET', `/m/${group}/version?count=1`);
    const deployed = (await cribl('GET', `/master/groups/${group}`)).items[0]?.configVersion;
    if (!newest || !deployed || !newest.hash.startsWith(deployed)) {
        throw new Error(`the Worker Group ${group} has commits that aren't deployed, which this would ship too: deploy it first`);
    }
}

// The builds the last run replaced, kept until now in case it had to be undone.
async function removeLeftovers(inPack, kept, pipeline) {
    const inUse = new Set(pipeline.conf.functions.map((fn) => fn.conf?.file));
    for (const file of kept) {
        if (/_\d{8}\.mmdb$/.test(file) && databaseOf(file) && !inUse.has(file)) {
            await cribl('DELETE', `${inPack}/system/lookups/${file}`);
            kept.delete(file);
        }
    }
}

// Streams a database from InternetData to the Leader, and keeps it only once its checksum matches.
async function copy(key, database, lookups, file, distributed) {
    const download = await fetch(databaseUrl('download', database), {
        headers: headersFor(key), signal: AbortSignal.timeout(1_800_000),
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
        id: file, fileInfo: { filename }, ...(distributed && { deploy: { mode: 'auto', delay: 1 } }),
    });
}

async function everyWorkerHas(files) {
    const started = Date.now();
    for (;;) {
        const { items } = await cribl('GET', '/master/workers');
        const workers = items.filter((worker) => worker.group === group && worker.status === 'healthy');
        const states = await Promise.all(workers.map(async (worker) => {
            try {
                const lookups = await cribl('GET', `/w/${worker.id}/p/${pack}/system/lookups`);
                const names = new Set(lookups.items.map((lookup) => lookup.id));
                return files.every((file) => names.has(file)) ? 'ready' : 'waiting';
            } catch {
                return Date.now() - started < unanswered ? 'waiting' : 'ready';
            }
        }));
        const waiting = states.filter((state) => state === 'waiting').length;
        if (waiting === 0) {
            return;
        }
        if (Date.now() - started > patience) {
            // One that gets its files later loads them then.
            say({ result: 'going on', reason: `${waiting} of ${workers.length} Workers have not reported the new files` });
            return;
        }
        await new Promise((resolve) => setTimeout(resolve, 5000));
    }
}

async function commitAndDeploy(confPath, files) {
    const { items: [commit] } = await cribl('POST', '/version/commit', {
        message: `InternetData: ${files.join(', ')}`, group, files: [confPath, `groups/${group}/.gitignore`],
    });
    await cribl('PATCH', `/products/stream/groups/${group}/deploy`, { version: commit.commit });
}

async function signIn() {
    const username = setting('CRIBL_USERNAME');
    const password = setting('CRIBL_PASSWORD');
    if (new URL(leader).hostname.endsWith('.cribl.cloud')) {
        const { access_token: issued } = await send('POST', 'https://login.cribl.cloud/oauth/token', {
            grant_type: 'client_credentials', client_id: username, client_secret: password, audience: 'https://api.cribl.cloud',
        });
        return issued;
    }
    return (await send('POST', `${leader}/api/v1/auth/login`, { username, password })).token;
}

function cribl(method, path, body) {
    return send(method, `${leader}/api/v1${path}`, body, { authorization: `Bearer ${token}` });
}

// send makes one call to Cribl, whose errors come with a message in place of items.
async function send(method, url, body, headers = {}) {
    const stream = typeof body?.next === 'function';
    const res = await fetch(url, {
        method,
        headers: { ...headers, 'content-type': stream ? 'application/octet-stream' : 'application/json' },
        body: stream || body === undefined ? body : JSON.stringify(body),
        signal: AbortSignal.timeout(stream ? 1_800_000 : 60_000),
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
    const res = await fetch(databaseUrl(what, database), { headers: headersFor(key), signal: AbortSignal.timeout(60_000) });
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
