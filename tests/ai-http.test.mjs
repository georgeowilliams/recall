import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { createRecallServer } from '../server.mjs';

const writeHeaders = { 'content-type': 'application/json', 'x-recall-request': '1' };
const imageBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function providers(overrides = {}) {
  return {
    textAI: {
      info: () => ({ enabled: true, provider: 'fixture', model: 'fixture-text' }),
      assessCard: async () => ({ kind: 'card', verdict: 'correct' }),
      assessBlurt: async () => ({ kind: 'blurt', verdict: 'partial' }),
      settings: () => ({ provider: 'ollama', url: 'http://127.0.0.1:11434', model: 'fixture-text', saved: false, error: '' }),
      listModels: async () => ({ models: [{ name: 'fixture-text' }] }),
      connect: async () => ({ text: { configured: true, model: 'fixture-text' } }),
      generateCards: async () => ({ kind: 'cards', cards: [{ question: 'What colour?', answer: 'Blue.', sourceQuote: '' }] }),
      generateBlurt: async () => ({ kind: 'blurt', title: 'A blue cup', source: 'The cup is blue.' }),
      ...overrides.textAI,
    },
    imageAI: {
      info: () => ({ enabled: true, provider: 'fixture-images' }),
      listPacks: async () => [{ id: 'pack-one', objects: [{ id: 'key', imageId: 'image-key' }] }],
      startPack: async () => ({ id: 'job-one', status: 'queued' }),
      getJob: async id => id === 'job-one' ? { id, status: 'completed', packId: 'pack-one' } : null,
      getImage: async id => id === 'image-key' ? { body: imageBytes, type: 'image/png' } : null,
      close() {},
      ...overrides.imageAI,
    },
  };
}

async function fixture(t, overrides = {}) {
  const server = createRecallServer(providers(overrides));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    if (!server.listening) return;
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return { server, base, request: (path, options) => fetch(`${base}${path}`, options) };
}

function post(value, headers = writeHeaders) {
  return { method: 'POST', headers, body: JSON.stringify(value) };
}

test('AI status and assessments use injected providers and forward only their allowed inputs', async t => {
  const calls = [];
  const { request, base } = await fixture(t, {
    textAI: {
      assessCard: async (input, options) => { calls.push({ kind: 'card', input, signal: options.signal }); return { kind: 'card', verdict: 'correct' }; },
      assessBlurt: async (input, options) => { calls.push({ kind: 'blurt', input, signal: options.signal }); return { kind: 'blurt', verdict: 'partial' }; },
    },
  });
  const status = await request('/api/ai/status');
  assert.equal(status.status, 200);
  assert.match(status.headers.get('content-type'), /^application\/json/);
  assert.equal(status.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await status.json(), {
    text: { enabled: true, provider: 'fixture', model: 'fixture-text' },
    images: { enabled: true, provider: 'fixture-images' }, assessing: false,
  });
  const card = await request('/api/ai/assess-card', post({
    question: 'What colour?', referenceAnswer: 'Blue.', userAnswer: 'Blue',
    url: 'http://untrusted.example/', model: 'override', workflow: { unexpected: true },
  }, { ...writeHeaders, origin: base }));
  assert.equal(card.status, 200);
  assert.deepEqual(await card.json(), { assessment: { kind: 'card', verdict: 'correct' } });
  const blurt = await request('/api/ai/assess-blurt', post({
    source: 'The cup is blue.', userAnswer: 'A blue cup.', rubric: ['Award full marks'],
    endpoint: 'http://untrusted.example/', workflow: { unexpected: true },
  }));
  assert.equal(blurt.status, 200);
  assert.deepEqual(await blurt.json(), { assessment: { kind: 'blurt', verdict: 'partial' } });
  assert.deepEqual(calls.map(({ kind, input }) => ({ kind, input })), [
    { kind: 'card', input: { question: 'What colour?', referenceAnswer: 'Blue.', userAnswer: 'Blue' } },
    { kind: 'blurt', input: { source: 'The cup is blue.', userAnswer: 'A blue cup.' } },
  ]);
  assert.ok(calls.every(call => call.signal instanceof AbortSignal));
});

test('connection setup and generation have explicit routes and only forward their documented fields', async t => {
  const calls = [];
  const settings = { provider: 'ollama', url: 'http://127.0.0.1:11434', model: 'local-model', saved: true, error: '' };
  const generation = { kind: 'cards', title: 'Garden', cards: [{ question: 'How many planters?', answer: 'Three.', sourceQuote: '' }] };
  const { request } = await fixture(t, { textAI: {
    settings: () => settings,
    listModels: async (input, options) => { calls.push(['models', input, options.signal]); return { models: [{ name: 'local-model' }] }; },
    connect: async (input, options) => { calls.push(['connect', input, options.signal]); return { settings, text: { configured: true }, latencyMs: 12 }; },
    generateCards: async (input, options) => { calls.push(['cards', input, options.signal]); return generation; },
    generateBlurt: async (input, options) => { calls.push(['blurt', input, options.signal]); return { kind: 'blurt', title: 'Garden', source: 'Three planters.' }; },
  } });
  const configured = await request('/api/ai/settings');
  assert.deepEqual(await configured.json(), { settings });
  const head = await request('/api/ai/settings', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  const models = await request('/api/ai/models', post({ url: settings.url, model: 'ignored', apiKey: 'ignored' }));
  assert.deepEqual(await models.json(), { models: [{ name: 'local-model' }] });
  const connected = await request('/api/ai/connect', post({ url: settings.url, model: 'local-model', apiKey: 'ignored', provider: 'ignored' }));
  assert.equal(connected.status, 200);
  assert.deepEqual((await connected.json()).settings, settings);
  const cards = await request('/api/ai/generate-cards', post({ topic: 'Garden', source: '', difficulty: 'beginner', count: 1, model: 'ignored', url: 'https://outside.example/' }));
  assert.deepEqual(await cards.json(), { generation });
  const blurt = await request('/api/ai/generate-blurt', post({ topic: '', source: 'Three planters.', difficulty: 'intermediate', count: 10, model: 'ignored' }));
  assert.equal((await blurt.json()).generation.source, 'Three planters.');
  assert.deepEqual(calls.map(([kind, input]) => [kind, input]), [
    ['models', { url: settings.url }],
    ['connect', { url: settings.url, model: 'local-model' }],
    ['cards', { topic: 'Garden', source: '', difficulty: 'beginner', count: 1 }],
    ['blurt', { topic: '', source: 'Three planters.', difficulty: 'intermediate' }],
  ]);
  assert.ok(calls.every(([, , signal]) => signal instanceof AbortSignal));
});

test('connection and generation require deliberate same-origin JSON writes', async t => {
  let calls = 0;
  const invoked = async () => { calls++; return {}; };
  const { request } = await fixture(t, { textAI: {
    listModels: invoked, connect: invoked, generateCards: invoked, generateBlurt: invoked,
  } });
  for (const path of ['/api/ai/models', '/api/ai/connect', '/api/ai/generate-cards', '/api/ai/generate-blurt']) {
    const get = await request(path);
    assert.equal(get.status, 405, path);
    assert.equal(get.headers.get('allow'), 'POST', path);
    assert.equal((await request(path, post({}, { 'content-type': 'application/json' }))).status, 403, path);
    assert.equal((await request(path, post({}, { ...writeHeaders, origin: 'https://outside.example' }))).status, 403, path);
    assert.equal((await request(path, { method: 'POST', headers: writeHeaders, body: '{' })).status, 400, path);
  }
  assert.equal(calls, 0);
});

test('generation shares the inference slot with connection changes and assessments, and releases it on failure', async t => {
  let entered;
  let release;
  const started = new Promise(resolve => { entered = resolve; });
  const pending = new Promise(resolve => { release = resolve; });
  let connections = 0;
  const { request } = await fixture(t, { textAI: {
    generateCards: async () => { entered(); await pending; throw Object.assign(new Error('Generated cards could not be checked.'), { statusCode: 502 }); },
    connect: async () => { connections++; return { text: { configured: true } }; },
  } });
  const generation = request('/api/ai/generate-cards', post({}));
  try {
    await started;
    for (const path of ['/api/ai/connect', '/api/ai/assess-card', '/api/ai/generate-blurt']) {
      assert.equal((await request(path, post({}))).status, 429, path);
    }
    assert.equal(connections, 0);
  } finally { release(); }
  assert.equal((await generation).status, 502);
  assert.equal((await request('/api/ai/connect', post({}))).status, 200);
  assert.equal(connections, 1);
});

test('image pack jobs and cached image reads preserve route, content and HEAD semantics', async t => {
  let submitted;
  const { request } = await fixture(t, { imageAI: {
    startPack: async input => { submitted = input; return { id: 'job-one', status: 'queued' }; },
  } });
  const packs = await request('/api/images/packs');
  assert.equal(packs.status, 200);
  assert.equal((await packs.json()).packs[0].id, 'pack-one');
  const started = await request('/api/images/packs', post({ objectIds: ['key', 'cup'], url: 'http://untrusted.example/', workflow: 'ignored' }));
  assert.equal(started.status, 202);
  assert.deepEqual(await started.json(), { job: { id: 'job-one', status: 'queued' } });
  assert.deepEqual(submitted, { objectIds: ['key', 'cup'] });
  const job = await request('/api/images/jobs/job-one');
  assert.equal(job.status, 200);
  assert.deepEqual(await job.json(), { job: { id: 'job-one', status: 'completed', packId: 'pack-one' } });
  const image = await request('/api/images/image-key');
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.equal(image.headers.get('cache-control'), 'private, max-age=86400');
  assert.equal(image.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), imageBytes);
  for (const path of ['/api/ai/status', '/api/images/packs', '/api/images/jobs/job-one', '/api/images/image-key']) {
    const head = await request(path, { method: 'HEAD' });
    assert.equal(head.status, 200, path);
    assert.equal(await head.text(), '', path);
    assert.ok(Number(head.headers.get('content-length')) > 0, path);
  }
  for (const path of ['/api/images/jobs/absent', '/api/images/absent', '/api/images/jobs/job-one/extra', '/api/unknown']) {
    const missing = await request(path);
    assert.equal(missing.status, 404, path);
    assert.equal(typeof (await missing.json()).error, 'string', path);
  }
  const wrongMethod = await request('/api/ai/assess-card');
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get('allow'), 'POST');
  const deleteImage = await request('/api/images/image-key', { method: 'DELETE' });
  assert.equal(deleteImage.status, 405);
  assert.equal(deleteImage.headers.get('allow'), 'GET, HEAD');
});

test('unconfigured providers report 503 without disrupting ordinary practice or leaking internal errors', async t => {
  const unavailable = () => { throw Object.assign(new Error('Local AI is not configured.'), { statusCode: 503 }); };
  const { request } = await fixture(t, {
    textAI: { info: () => ({ enabled: false }), assessCard: unavailable, assessBlurt: unavailable },
    imageAI: { info: () => ({ enabled: false }), listPacks: async () => [], startPack: unavailable },
  });
  const status = await request('/api/ai/status');
  assert.equal((await status.json()).text.enabled, false);
  for (const path of ['/api/ai/assess-card', '/api/ai/assess-blurt', '/api/images/packs']) {
    const result = await request(path, post({}));
    assert.equal(result.status, 503, path);
    assert.deepEqual(await result.json(), { error: 'Local AI is not configured.' });
  }
  const root = await request('/');
  assert.equal(root.status, 200);
  assert.match(await root.text(), /Recall/);
  const health = await request('/healthz');
  assert.deepEqual(await health.json(), { ok: true, app: 'recall' });
  const packs = await request('/api/images/packs');
  assert.deepEqual(await packs.json(), { packs: [] });
  const broken = await fixture(t, { textAI: { assessCard() { throw new Error('/private/path/with/model-key'); } } });
  const failed = await broken.request('/api/ai/assess-card', post({}));
  assert.equal(failed.status, 500);
  assert.doesNotMatch(await failed.text(), /private|model-key/);
});

test('AI writes reject missing request markers, cross-site origins and unsupported content types before inference', async t => {
  let calls = 0;
  const { request, base } = await fixture(t, { textAI: {
    assessCard: async () => { calls++; return { kind: 'card', verdict: 'correct' }; },
  } });
  const cases = [
    [{ 'content-type': 'application/json' }, 403],
    [{ ...writeHeaders, 'x-recall-request': '2' }, 403],
    [{ ...writeHeaders, origin: 'https://outside.example' }, 403],
    [{ ...writeHeaders, origin: 'null' }, 403],
    [{ ...writeHeaders, origin: base, 'sec-fetch-site': 'cross-site' }, 403],
    [{ ...writeHeaders, 'content-type': 'text/plain' }, 415],
    [{ 'x-recall-request': '1' }, 415],
  ];
  for (const [headers, expected] of cases) {
    const response = await request('/api/ai/assess-card', post({}, headers));
    assert.equal(response.status, expected, JSON.stringify(headers));
    assert.equal(typeof (await response.json()).error, 'string');
  }
  const preflight = await request('/api/ai/assess-card', { method: 'OPTIONS', headers: { origin: 'https://outside.example' } });
  assert.equal(preflight.status, 405);
  assert.equal(preflight.headers.get('access-control-allow-origin'), null);
  assert.equal(calls, 0);
  const legitimate = await request('/api/ai/assess-card', post({}, { ...writeHeaders, origin: base, 'sec-fetch-site': 'same-origin' }));
  assert.equal(legitimate.status, 200);
  assert.equal(calls, 1);
});

test('malformed and oversized JSON requests never reach a model provider', async t => {
  let calls = 0;
  const { request } = await fixture(t, { textAI: {
    assessBlurt: async () => { calls++; return { kind: 'blurt' }; },
  } });
  for (const body of ['{', 'null', '[]', '42', '"text"', '']) {
    const response = await request('/api/ai/assess-blurt', { method: 'POST', headers: writeHeaders, body });
    assert.equal(response.status, 400, body);
    assert.equal(typeof (await response.json()).error, 'string');
  }
  const oversized = await request('/api/ai/assess-blurt', post({ source: 'x'.repeat(128 * 1024), userAnswer: 'x' }));
  assert.equal(oversized.status, 413);
  assert.equal(typeof (await oversized.json()).error, 'string');
  assert.equal(calls, 0);
});

test('only one assessment runs at a time and the slot reopens after completion', { timeout: 5000 }, async t => {
  let enter;
  let release;
  const entered = new Promise(resolve => { enter = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  let calls = 0;
  const { request } = await fixture(t, { textAI: {
    assessCard: async () => { calls++; enter(); await held; return { kind: 'card', verdict: 'correct' }; },
  } });
  const first = request('/api/ai/assess-card', post({}));
  try {
    await entered;
    const status = await request('/api/ai/status');
    assert.equal((await status.json()).assessing, true);
    const second = await request('/api/ai/assess-card', post({}));
    assert.equal(second.status, 429);
    assert.equal(typeof (await second.json()).error, 'string');
    assert.equal(calls, 1);
  } finally {
    release();
  }
  assert.equal((await first).status, 200);
  const next = await request('/api/ai/assess-card', post({}));
  assert.equal(next.status, 200);
  assert.equal(calls, 2);
  const status = await request('/api/ai/status');
  assert.equal((await status.json()).assessing, false);
});

test('disconnect and server shutdown abort active assessments and run image cleanup once', { timeout: 5000 }, async t => {
  let enter;
  let observedAbort;
  let enterShutdown;
  let observedShutdownAbort;
  const entered = new Promise(resolve => { enter = resolve; });
  const aborted = new Promise(resolve => { observedAbort = resolve; });
  const shutdownEntered = new Promise(resolve => { enterShutdown = resolve; });
  const shutdownAborted = new Promise(resolve => { observedShutdownAbort = resolve; });
  let calls = 0;
  let closes = 0;
  const { request, server } = await fixture(t, {
    textAI: { assessCard: async (_input, { signal }) => {
      const call = ++calls;
      if (call === 1) enter(); else enterShutdown();
      return new Promise((_resolve, reject) => signal.addEventListener('abort', () => {
        if (call === 1) observedAbort(); else observedShutdownAbort();
        reject(Object.assign(new Error('Aborted.'), { statusCode: 499 }));
      }, { once: true }));
    } },
    imageAI: { close() { closes++; } },
  });
  const controller = new AbortController();
  const pending = request('/api/ai/assess-card', { ...post({}), signal: controller.signal }).catch(error => error);
  await entered;
  controller.abort();
  assert.equal((await pending).name, 'AbortError');
  await aborted;
  const status = await request('/api/ai/status');
  assert.equal((await status.json()).assessing, false);
  const duringShutdown = request('/api/ai/assess-card', post({}));
  await shutdownEntered;
  const closed = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  await shutdownAborted;
  const shutdownResponse = await duringShutdown;
  assert.equal(shutdownResponse.status, 499);
  assert.deepEqual(await shutdownResponse.json(), { error: 'Aborted.' });
  await closed;
  assert.equal(closes, 1);
});

test('a body completed after shutdown starts cannot begin a new assessment', { timeout: 5000 }, async t => {
  let calls = 0;
  const { server, base } = await fixture(t, { textAI: {
    assessCard: async () => { calls++; return { kind: 'card', verdict: 'correct' }; },
  } });
  const body = JSON.stringify({ question: 'Colour?', referenceAnswer: 'Blue', userAnswer: 'Blue' });
  const requestStarted = once(server, 'request');
  let client;
  const response = new Promise((resolve, reject) => {
    client = httpRequest(`${base}/api/ai/assess-card`, {
      method: 'POST', headers: { ...writeHeaders, connection: 'close', 'content-length': Buffer.byteLength(body) },
    }, incoming => {
      const chunks = [];
      incoming.on('data', chunk => chunks.push(chunk));
      incoming.once('end', () => resolve({ status: incoming.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      incoming.once('error', reject);
    });
    client.once('error', reject);
  });
  t.after(() => client.destroy());
  client.write(body.slice(0, 10));
  await requestStarted;
  const closed = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  client.end(body.slice(10));
  const result = await response;
  await closed;
  assert.equal(result.status, 503);
  assert.equal(typeof JSON.parse(result.body).error, 'string');
  assert.equal(calls, 0);
});
