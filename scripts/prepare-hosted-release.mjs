import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';

// Run inside Workers Builds after Vite has written dist/.
const sha = process.env.WORKERS_CI_COMMIT_SHA;
assert.match(sha ?? '', /^[0-9a-f]{40}$/);
const repo = 'https://api.github.com/repos/calvindiao/island-market';
const origin = 'https://island-market.diaochenhao.workers.dev';
const pattern = /^[\w.-]+[-.][\w-]{8}\.(?:css|js)$/;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
async function get(url) {
  const response = await fetch(url, { headers: { 'User-Agent': 'island-market-release' } });
  assert.ok(response.ok, `${response.status} ${url}`);
  return response;
}

async function waitForChecks() {
  const runs = `${repo}/actions/workflows/ci.yml/runs?branch=main&event=push&head_sha=${sha}`;
  for (let attempt = 0; attempt < 40; attempt++) {
    const { workflow_runs } = await (await get(runs)).json();
    const run = workflow_runs.find(run => run.head_sha === sha);
    if (run?.status === 'completed') {
      assert.equal(run.conclusion, 'success', `CI result at ${run.html_url}`);
      return;
    }
    await wait(30_000);
  }
  throw Error(`Timed out waiting for GitHub CI on ${sha}`);
}

await waitForChecks();
const live = await get(`${origin}/island-release-assets.json`);
// Before the first indexed release, the SPA returns its index.html here.
const previous = live.headers.get('content-type')?.includes('application/json')
  ? await live.json() : JSON.parse(await readFile(new URL('./initial-release-assets.json', import.meta.url)));
const chunks = {};
for (const name of await readdir('dist/assets')) {
  if (pattern.test(name)) chunks[name] = digest(await readFile(`dist/assets/${name}`));
}
for (const [name, hash] of Object.entries(previous)) {
  assert.match(name, pattern);
  assert.match(hash, /^[0-9a-f]{64}$/);
  if (!Object.hasOwn(chunks, name)) {
    const bytes = Buffer.from(await (await get(`${origin}/assets/${name}`)).arrayBuffer());
    assert.equal(digest(bytes), hash, name);
    await writeFile(`dist/assets/${name}`, bytes);
    chunks[name] = hash;
  } else assert.equal(chunks[name], hash, name);
}
await writeFile('dist/island-release-assets.json', JSON.stringify(chunks) + '\n');
const head = await (await get(`${repo}/git/ref/heads/main`)).json();
assert.equal(head.object.sha, sha, 'A newer commit is on main');
