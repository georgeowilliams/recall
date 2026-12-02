import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRecallServer, resolveConfig } from '../server.mjs';

let server;
let port;
const projectRoot = fileURLToPath(new URL('../', import.meta.url));

async function listen(instance) {
  instance.listen(0, '127.0.0.1');
  await once(instance, 'listening');
  return instance.address().port;
}

async function close(instance) {
  if (!instance?.listening) return;
  await new Promise((resolve, reject) => instance.close(error => error ? reject(error) : resolve()));
}

// Use a raw request target: fetch/URL normalization would hide traversal inputs
// before they reached the server we are trying to exercise.
function get(path = '/', { method = 'GET', headers = {}, atPort = port } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port: atPort, path, method, headers, agent: false }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.setTimeout(4000, () => req.destroy(new Error(`Request timed out: ${method} ${path}`)));
    req.on('error', reject);
    req.end();
  });
}

function within(promise, milliseconds, description) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(description)), milliseconds); }),
  ]).finally(() => clearTimeout(timer));
}

before(async () => {
  server = createRecallServer();
  port = await listen(server);
});

after(async () => close(server));

test('the real app and its referenced assets are served with usable content types', async () => {
  const page = await get('/');
  assert.equal(page.status, 200);
  assert.match(page.headers['content-type'], /^text\/html\b/);
  assert.match(page.body, /<title>Recall/);
  assert.match(page.body, /type="module"/);
  assert.equal((await get('/index.html?entry=direct')).body, page.body);

  const relativeAssets = [...new Set([...page.body.matchAll(/(?:src|href)="(\.\/[^"#]+)"/g)].map(match => match[1].slice(1)))];
  assert.ok(relativeAssets.includes('/app.js'), 'the app entry point must be reachable from the page');
  assert.ok(relativeAssets.includes('/styles.css'), 'the stylesheet must be reachable from the page');
  const contentTypes = { '/app.js': /^(?:text|application)\/javascript\b/, '/engine.js': /^(?:text|application)\/javascript\b/, '/styles.css': /^text\/css\b/, '/icon.svg': /^image\/svg\+xml\b/ };
  for (const asset of new Set([...relativeAssets, '/engine.js'])) {
    const response = await get(asset);
    assert.equal(response.status, 200, asset);
    assert.ok(response.body.length > 0, asset);
    if (contentTypes[asset]) assert.match(response.headers['content-type'], contentTypes[asset], asset);
  }
  assert.equal((await get('/favicon.ico')).body, (await get('/icon.svg')).body);
});

test('HEAD reports the GET representation without a body, including health checks', async () => {
  for (const path of ['/', '/app.js', '/healthz']) {
    const regular = await get(path);
    const head = await get(path, { method: 'HEAD' });
    assert.equal(head.status, 200, path);
    assert.equal(head.body, '', path);
    assert.equal(head.headers['content-type'], regular.headers['content-type'], path);
    assert.equal(Number(head.headers['content-length']), Buffer.byteLength(regular.body), path);
  }
  const health = await get('/healthz');
  assert.deepEqual(JSON.parse(health.body), { ok: true, app: 'recall' });
  assert.match(health.headers['cache-control'], /no-store/);
});

test('assets revalidate with ETags and the security policy permits the actual UI', async () => {
  const page = await get('/');
  assert.match(page.headers['cache-control'], /no-cache/);
  assert.ok(page.headers.etag);
  assert.equal(page.headers['x-content-type-options'], 'nosniff');
  const policy = page.headers['content-security-policy'];
  assert.match(policy, /script-src 'self'/);
  assert.doesNotMatch(policy, /script-src[^;]*'unsafe-inline'/);
  assert.match(policy, /style-src[^;]*'unsafe-inline'/, 'the existing UI uses inline style attributes');
  assert.match(policy, /object-src 'none'/);

  const cached = await get('/', { headers: { 'If-None-Match': page.headers.etag } });
  assert.equal(cached.status, 304);
  assert.equal(cached.body, '');
  const changedValidator = await get('/', { headers: { 'If-None-Match': '"not-this-representation"' } });
  assert.equal(changedValidator.status, 200);
  assert.equal(changedValidator.body, page.body);
});

test('unsupported methods cannot mutate the app or silently receive an HTML success', async () => {
  for (const path of ['/', '/app.js', '/healthz']) {
    for (const method of ['POST', 'PUT', 'DELETE']) {
      const response = await get(path, { method });
      assert.equal(response.status, 405, `${method} ${path}`);
      assert.deepEqual(response.headers.allow.split(',').map(value => value.trim()).sort(), ['GET', 'HEAD']);
      assert.match(response.headers['cache-control'], /no-store/);
    }
  }
});

test('project files and arbitrary paths stay outside the public asset boundary', async () => {
  for (const path of ['/server.mjs', '/package.json', '/README.md', '/.env', '/.git/config', '/tests/engine.test.mjs', '/public/index.html', '/does-not-exist']) {
    const response = await get(path);
    assert.equal(response.status, 404, path);
    assert.match(response.headers['cache-control'], /no-store/, path);
    assert.ok(!response.body.includes(projectRoot), 'do not disclose the project location');
  }
});

test('raw malformed, traversal and backslash targets fail closed', async () => {
  for (const path of ['/%zz', '/%E0%A4%A', '/../server.mjs', '/%2e%2e/server.mjs', '/..%2fserver.mjs', '/%5c..%5cserver.mjs', '/styles.css%00']) {
    const response = await get(path);
    assert.ok([400, 404].includes(response.status), `${path}: received ${response.status}`);
    assert.ok(!response.body.includes(projectRoot));
    assert.doesNotMatch(response.body, /node:internal|Error: ENOENT/);
  }
  assert.equal((await get('/styles.css?ignored=../../server.mjs')).status, 200);
});

test('even files present in public are not exposed unless the app serves them', async t => {
  const fixture = await mkdtemp(join(tmpdir(), 'recall-static-'));
  const fixtureServer = createRecallServer({ publicDir: fixture });
  t.after(async () => { await close(fixtureServer); await rm(fixture, { recursive: true, force: true }); });
  await writeFile(join(fixture, 'index.html'), '<!doctype html><title>Fixture</title>');
  await writeFile(join(fixture, 'unexpected.txt'), 'not an app asset');
  const fixturePort = await listen(fixtureServer);
  assert.equal((await get('/', { atPort: fixturePort })).status, 200);
  assert.equal((await get('/unexpected.txt', { atPort: fixturePort })).status, 404);
  const missing = await get('/styles.css', { atPort: fixturePort });
  assert.ok([404, 500].includes(missing.status));
  assert.ok(!missing.body.includes(fixture));
  assert.deepEqual(JSON.parse((await get('/healthz', { atPort: fixturePort })).body), { ok: true, app: 'recall' });
});

test('launch configuration is explicit and rejects invalid ports', () => {
  assert.deepEqual(resolveConfig({}), { host: '127.0.0.1', port: 3000 });
  assert.deepEqual(resolveConfig({ HOST: '0.0.0.0', PORT: '8080' }), { host: '0.0.0.0', port: 8080 });
  assert.equal(resolveConfig({ PORT: '0' }).port, 0);
  assert.equal(resolveConfig({ PORT: '65535' }).port, 65535);
  for (const value of ['-1', '65536', '3000abc', '3.5', '1e3', 'NaN']) {
    assert.throws(() => resolveConfig({ PORT: value }), undefined, value);
  }
});

test('the CLI launches independently of cwd, serves the app, and exits on SIGTERM', { timeout: 12000 }, async t => {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url))], {
    cwd: tmpdir(),
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  let output = '';
  let errors = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { errors += chunk; });
  const exit = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  const ready = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      output += chunk;
      const match = output.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (match) resolve(Number(match[1]));
    });
    child.once('exit', (code, signal) => reject(new Error(`CLI exited before readiness (${code}, ${signal}): ${errors}`)));
  });
  const childPort = await within(ready, 5000, 'CLI did not print a ready URL');
  assert.equal((await get('/', { atPort: childPort })).status, 200);
  assert.deepEqual(JSON.parse((await get('/healthz', { atPort: childPort })).body), { ok: true, app: 'recall' });
  child.kill('SIGTERM');
  const result = await within(exit, 5000, 'CLI did not shut down after SIGTERM');
  assert.equal(result.code, 0, errors);
  assert.equal(result.signal, null);
});
