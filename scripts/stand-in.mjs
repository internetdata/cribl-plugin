// What the end-to-end tests share: a call to Cribl's API, a stand-in for InternetData's database API that serves the
// Pack's example databases, and the updater run against both.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

export const pack = 'cc-stream-internetdata-ip-enrichment';
export const pipeline = 'internetdata_ip_enrichment';
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function until(what, seconds, check) {
    for (let i = 0; i < seconds; i++) {
        const found = await check().catch(() => undefined);
        if (found) {
            return found;
        }
        await sleep(1000);
    }
    throw new Error(`${what}: not in ${seconds} s`);
}

// Signs in, and answers a function that calls the API.
export async function signedIn(host) {
    const url = `http://${host}:9000/api/v1`;
    const token = await until(`${host}'s API`, 120, async () => {
        const res = await fetch(`${url}/auth/login`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{"username":"admin","password":"admin"}',
        });
        return (await res.json()).token;
    });
    return async (method, path, body) => {
        const raw = body instanceof Uint8Array;
        const res = await fetch(url + path, {
            method,
            headers: {
                authorization: `Bearer ${token}`,
                'content-type': raw ? 'application/octet-stream' : 'application/json',
            },
            body: raw || body === undefined ? body : JSON.stringify(body),
        });
        const answer = await res.json();
        if (!res.ok || answer.status === 'error') {
            throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(answer).slice(0, 300)}`);
        }
        return answer;
    };
}

export async function install(cribl, scope = '') {
    // It takes sign-ins a little before it can take a Pack.
    await until('its Sources', 90, () => cribl('GET', `${scope}/system/inputs`));
    const { source } = await cribl('PUT', `${scope}/packs?filename=pack.crbl`, readFileSync('/pack.crbl'));
    const {
        items: [installed],
    } = await cribl('POST', `${scope}/packs`, { source, force: true });
    if (installed.id !== pack || installed.warnings.length > 0) {
        throw new Error(`the Pack's import: ${JSON.stringify(installed)}`);
    }
}

// The database API, every database's newest build dated `updated`. Its files are the Pack's examples, but for Tor IP's,
// whose place VPN IP's takes once `swapped`.
export function databaseApi(port) {
    const api = {
        updated: '2026-12-23',
        unlicensed: ['resproxy_ip_1d_v1'],
        expired: [],
        downloads: [],
        agents: new Set(),
        swapped: false,
        onDownload: undefined,
    };
    createServer(async (req, res) => {
        const url = new URL(req.url, 'http://api');
        const id = url.searchParams.get('id');
        const answer = (status, body) =>
            res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
        const file = () =>
            readFileSync(`/pack/data/lookups/${api.swapped && id === 'tor_ip_v1' ? 'vpn_ip_v1' : id}_example.mmdb`);
        if (url.pathname.startsWith('/files/')) {
            return res
                .writeHead(req.headers.authorization ? 400 : 200)
                .end(readFileSync(`/pack/data/lookups${url.pathname.slice(6)}`));
        }
        api.agents.add(req.headers['user-agent']);
        if (req.headers.authorization !== 'Bearer test-key') {
            return answer(401, { rc: 'UNAUTHORIZED' });
        }
        switch (url.pathname) {
            case '/api/v2/database/metadata':
                return answer(200, { id, updated: api.updated });
            case '/api/v2/database/download':
                if (api.unlicensed.includes(id) || api.expired.includes(id)) {
                    return answer(403, { rc: api.expired.includes(id) ? 'LICENSE_EXPIRED' : 'NOT_LICENSED' });
                }
                api.downloads.push(id);
                await api.onDownload?.();
                return res.writeHead(200).end(file());
            case '/api/v2/database/checksum':
                return answer(200, { id, checksums: { sha256: createHash('sha256').update(file()).digest('hex') } });
        }
        return answer(404, {});
    }).listen(port);
    return api;
}

export function update(env) {
    return new Promise((resolve) => {
        const run = spawn('node', ['/pack/default/updates/update.js'], {
            env: {
                ...process.env,
                CRIBL_USERNAME: 'admin',
                CRIBL_PASSWORD: 'admin',
                INTERNETDATA_API_KEY: 'test-key',
                ...env,
            },
        });
        let out = '';
        run.stdout.on('data', (chunk) => (out += chunk));
        run.on('close', (code) =>
            resolve({
                code,
                lines: out
                    .trim()
                    .split('\n')
                    .map((line) => JSON.parse(line)),
            }),
        );
    });
}
