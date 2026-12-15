import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAIService } from '../ai/connection.mjs';

// Local fixtures exercise the connection contract, not a real model's quality.
const MODEL = 'local-text:27b';
const NEXT_MODEL = 'local-text:32b';
const SOURCE = 'The moon reflects sunlight.';

async function directory(t) {
  const path = await mkdtemp(join(tmpdir(), 'recall-connection-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

async function ollama(t) {
  const requests = [];
  const state = { models: [{ name: MODEL }, { name: NEXT_MODEL }], probe: { ok: true } };
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
    const data = body?.messages ? JSON.parse(body.messages.at(-1).content) : null;
    requests.push({ path: req.url, method: req.method, headers: req.headers, body, data });
    let content;
    if (req.url === '/api/tags') content = { models: state.models };
    else {
      let answer;
      if (data.task === 'connection_test') answer = state.probe;
      else if (data.task === 'extract_rubric') answer = { points: [{ point: 'The moon reflects sunlight.', sourceQuote: SOURCE }] };
      else if (data.task === 'assess_recall') answer = { points: [{ id: 'p1', status: 'present', evidence: SOURCE, explanation: 'The meaning is retained.' }] };
      else if (data.task === 'generate_cards') answer = { title: 'Moon', cards: [{ question: 'Why is the moon bright?', answer: SOURCE, sourceQuote: '' }] };
      else if (data.task === 'generate_blurt') answer = { title: 'Moon', source: SOURCE };
      else throw new Error(`Unexpected fixture task: ${data.task}`);
      const message = { role: 'assistant', content: JSON.stringify(answer) };
      content = req.url.endsWith('/chat/completions') ? { choices: [{ message, finish_reason: 'stop' }] }
        : { message, done: true, done_reason: 'stop' };
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(content));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  return { url: `http://127.0.0.1:${server.address().port}`, state, requests };
}

test('model discovery works before configuration, uses exact installed names, and filters remote entries', async t => {
  const root = await directory(t);
  const { url, state, requests } = await ollama(t);
  state.models = [
    { name: MODEL, size: 1234, details: { family: 'local-family' } },
    { name: 'remote:cloud' }, { name: 'remote:27b-cloud' },
    { name: 'remote-alias', remote_model: 'remote-model' },
    { name: 'another-remote', remote_host: 'https://cloud.invalid' },
    { name: 'bad\nname' }, null, { model: NEXT_MODEL }, { name: NEXT_MODEL },
  ];
  const settingsFile = join(root, 'ai-settings.json');
  const service = createAIService({ env: {}, settingsFile });
  assert.equal(service.info().configured, false);
  assert.equal(requests.length, 0, 'startup does not probe or download anything');
  assert.deepEqual(await service.listModels({ url: `${url}/api/chat/` }), { models: [
    { name: MODEL, size: 1234, family: 'local-family' }, { name: NEXT_MODEL },
  ] });
  assert.equal(requests[0].path, '/api/tags');
  assert.equal(requests[0].method, 'GET');
  assert.equal(service.settings().saved, false);
  await assert.rejects(readFile(settingsFile), { code: 'ENOENT' });
});

test('a successful structured probe atomically saves normalized settings and survives restart over environment values', async t => {
  const root = await directory(t);
  const { url, requests } = await ollama(t);
  const env = { RECALL_DATA_DIR: root, RECALL_AI_CONTEXT_LENGTH: '8192', RECALL_AI_THINK: 'false' };
  const service = createAIService({ env });
  const result = await service.connect({ url: `${url}/api`, model: MODEL });
  assert.deepEqual(result.settings, { provider: 'ollama', url, model: MODEL, saved: true, error: '' });
  assert.equal(result.text.configured, true);
  assert.equal(result.model, MODEL);
  assert.equal(result.provider, 'ollama');
  assert.ok(Number.isFinite(Date.parse(result.checkedAt)));
  assert.ok(Number.isInteger(result.latencyMs) && result.latencyMs >= 0);
  assert.equal(requests[1].data.task, 'connection_test');
  assert.equal(requests[1].body.options.num_ctx, 8192);
  assert.equal(requests[1].body.think, false);
  const saved = JSON.parse(await readFile(join(root, 'ai-settings.json'), 'utf8'));
  assert.deepEqual(saved, { version: 1, url, model: MODEL });
  assert.deepEqual(await readdir(root), ['ai-settings.json'], 'no temporary settings survive success');
  const restarted = createAIService({ env: { ...env, RECALL_AI_PROVIDER: 'openai-compatible',
    RECALL_AI_MODEL: 'environment-model', RECALL_AI_URL: 'http://127.0.0.1:1234/v1' } });
  assert.deepEqual(restarted.settings(), result.settings);
  assert.equal(requests.length, 2, 'loading saved settings requires no inference call');
  await restarted.checkConnection();
  assert.equal(requests.at(-1).body.model, MODEL);
  assert.equal(requests.at(-1).body.options.num_ctx, 8192);
});

test('the service forwards existing compatible-server assessment until an Ollama connection is saved', async t => {
  const root = await directory(t);
  const { url, requests } = await ollama(t);
  const service = createAIService({ env: {
    RECALL_DATA_DIR: root, RECALL_AI_PROVIDER: 'openai-compatible', RECALL_AI_MODEL: 'existing-model',
    RECALL_AI_URL: `${url}/v1`, RECALL_AI_API_KEY: 'compatible-secret',
  } });
  assert.equal(service.settings().provider, 'openai-compatible');
  assert.equal((await service.assessBlurt({ source: SOURCE, userAnswer: SOURCE })).verdict, 'correct');
  assert.equal(requests[0].path, '/v1/chat/completions');
  assert.equal(requests[0].headers.authorization, 'Bearer compatible-secret');
  await service.connect({ url, model: MODEL });
  for (const request of requests.slice(2)) assert.equal(request.headers.authorization, undefined,
    'a compatible-server token must not move to an Ollama connection');
  const publicData = JSON.stringify({ settings: service.settings(), info: service.info() });
  assert.equal(publicData.includes('compatible-secret'), false);
  assert.equal((await readFile(join(root, 'ai-settings.json'), 'utf8')).includes('compatible-secret'), false);
});

test('an Ollama token is retained only for the exact original base URL, including after restart', async t => {
  const root = await directory(t);
  const first = await ollama(t);
  const second = await ollama(t);
  const env = { RECALL_DATA_DIR: root, RECALL_AI_PROVIDER: 'ollama', RECALL_AI_URL: `${first.url}/api`,
    RECALL_AI_MODEL: MODEL, RECALL_AI_API_KEY: 'original-local-token' };
  const service = createAIService({ env });
  await service.connect({ url: first.url, model: MODEL });
  assert.ok(first.requests.every(request => request.headers.authorization === 'Bearer original-local-token'));
  await service.connect({ url: second.url, model: NEXT_MODEL });
  assert.ok(second.requests.every(request => request.headers.authorization === undefined));
  const restarted = createAIService({ env });
  await restarted.checkConnection();
  assert.equal(second.requests.at(-1).headers.authorization, undefined);
  assert.equal(restarted.settings().url, second.url);
  assert.equal(JSON.stringify(restarted.settings()).includes('original-local-token'), false);
});

test('a missing selected model does not probe, replace the settings file, or change the active client', async t => {
  const root = await directory(t);
  const { url, requests } = await ollama(t);
  const service = createAIService({ env: { RECALL_DATA_DIR: root } });
  await service.connect({ url, model: MODEL });
  const before = await readFile(join(root, 'ai-settings.json'), 'utf8');
  await assert.rejects(service.connect({ url, model: 'not-installed:27b' }), error => error.code === 'AI_MODEL_NOT_FOUND');
  assert.equal(requests.filter(request => request.data?.task === 'connection_test').length, 1);
  assert.equal(service.info().model, MODEL);
  assert.equal(await readFile(join(root, 'ai-settings.json'), 'utf8'), before);
});

test('a failed structured probe leaves the previous persisted and active configuration intact', async t => {
  const root = await directory(t);
  const { url, state } = await ollama(t);
  const service = createAIService({ env: { RECALL_DATA_DIR: root } });
  await service.connect({ url, model: MODEL });
  const before = await readFile(join(root, 'ai-settings.json'), 'utf8');
  state.probe = { ok: false };
  await assert.rejects(service.connect({ url, model: NEXT_MODEL }), error => error.code === 'AI_INVALID_RESPONSE');
  assert.equal(service.info().model, MODEL);
  assert.equal(await readFile(join(root, 'ai-settings.json'), 'utf8'), before);
  assert.equal(createAIService({ env: { RECALL_DATA_DIR: root } }).info().model, MODEL);
});

test('an atomic-save failure preserves the old file and client and removes temporary files', async t => {
  const root = await directory(t);
  const { url } = await ollama(t);
  const settingsFile = join(root, 'ai-settings.json');
  const service = createAIService({ env: {}, settingsFile });
  await service.connect({ url, model: MODEL });
  const before = await readFile(settingsFile, 'utf8');
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (source, target) => {
    if (target === settingsFile) throw Object.assign(new Error('private-filesystem-detail'), { code: 'EACCES' });
    return rename(source, target);
  });
  await assert.rejects(service.connect({ url, model: NEXT_MODEL }), error => {
    assert.equal(error.code, 'AI_SETTINGS_SAVE_FAILED');
    assert.equal(error.statusCode, 500);
    assert.equal(error.message.includes('private-filesystem-detail'), false);
    return true;
  });
  assert.equal(service.info().model, MODEL);
  assert.equal(await readFile(settingsFile, 'utf8'), before);
  assert.deepEqual(await readdir(root), ['ai-settings.json']);
});

test('cancellation during the probe preserves previous settings even if the provider ignores its signal', async t => {
  const root = await directory(t);
  const settingsFile = join(root, 'ai-settings.json');
  const url = 'http://127.0.0.1:11434';
  const previous = JSON.stringify({ version: 1, url, model: MODEL });
  await writeFile(settingsFile, previous);
  const controller = new AbortController();
  let requests = 0;
  const service = createAIService({ env: {}, settingsFile, fetchImpl: async address => {
    requests++;
    if (address.endsWith('/api/tags')) return Response.json({ models: [{ name: NEXT_MODEL }] });
    controller.abort();
    return new Promise(() => {});
  } });
  await assert.rejects(service.connect({ url, model: NEXT_MODEL }, { signal: controller.signal }), error => error.code === 'AI_CANCELLED');
  assert.equal(service.info().model, MODEL);
  assert.equal(await readFile(settingsFile, 'utf8'), previous);
  await assert.rejects(service.connect({ url, model: NEXT_MODEL }, { signal: controller.signal }), error => error.code === 'AI_CANCELLED');
  assert.equal(requests, 2, 'an already-cancelled connection makes no requests');
});

test('corrupt saved settings are preserved, reported without contents, and recover only after a successful connection', async t => {
  const root = await directory(t);
  const { url, requests } = await ollama(t);
  const settingsFile = join(root, 'ai-settings.json');
  const corrupt = '{"url":"http://secret:private@localhost","broken":';
  await writeFile(settingsFile, corrupt);
  const service = createAIService({ env: { RECALL_AI_MODEL: 'environment-fallback' }, settingsFile });
  assert.equal(service.info().configured, false);
  assert.match(service.settings().error, /existing settings file has been kept/i);
  assert.equal(JSON.stringify(service.settings()).includes('secret:private'), false);
  await assert.rejects(service.generateBlurt({ topic: 'Moon' }), error => error.code === 'AI_SETTINGS_INVALID');
  assert.equal(requests.length, 0);
  assert.equal(await readFile(settingsFile, 'utf8'), corrupt);
  await service.connect({ url, model: MODEL });
  assert.equal(service.settings().error, '');
  assert.equal(service.info().configured, true);
  assert.equal(JSON.parse(await readFile(settingsFile, 'utf8')).model, MODEL);
});

test('unsafe addresses and invalid models are rejected before network use, and invalid environment URLs stay private', async t => {
  const root = await directory(t);
  let requests = 0;
  const service = createAIService({ env: { RECALL_DATA_DIR: root, RECALL_AI_MODEL: MODEL,
    RECALL_AI_URL: 'http://user:private-token@localhost/?secret=private-query' },
  fetchImpl: async () => { requests++; return Response.json({ models: [] }); } });
  assert.equal(service.settings().url, '');
  assert.equal(JSON.stringify(service.settings()).includes('private'), false);
  for (const url of ['https://example.com', 'http://8.8.8.8', 'http://169.254.169.254',
    'http://172.32.0.1', 'http://localhost.example.com', 'http://user:secret@localhost',
    'http://localhost/?token=secret', 'file:///tmp/model', 'http://localhost/#secret']) {
    await assert.rejects(service.listModels({ url }), error => error.statusCode === 400);
  }
  for (const model of ['remote:cloud', 'remote:27b-cloud', 'bad\nname', '']) {
    await assert.rejects(service.connect({ url: 'http://127.0.0.1:11434', model }), error => error.statusCode === 400);
  }
  assert.equal(requests, 0);
  for (const url of ['http://127.0.0.1:11434', 'http://localhost:11434', 'http://[::1]:11434',
    'http://10.1.2.3:11434', 'http://172.16.1.2:11434', 'http://192.168.1.50:11434']) {
    assert.deepEqual(await service.listModels({ url }), { models: [] });
  }
});

test('model-list errors, malformed JSON, oversized responses, and redirects cannot leak provider details', async t => {
  const root = await directory(t);
  let mode = 'error';
  const service = createAIService({ env: { RECALL_DATA_DIR: root }, fetchImpl: async (url, options) => {
    assert.equal(options.redirect, 'error');
    if (mode === 'error') return new Response('private-provider-detail', { status: 503 });
    if (mode === 'redirect') throw new TypeError('redirect to private-provider-detail');
    if (mode === 'length') return new Response('{}', { headers: { 'Content-Length': String(1024 * 1024) } });
    if (mode === 'chunked') return new Response('x'.repeat(600 * 1024));
    if (mode === 'shape') return Response.json({ notModels: 'private-provider-detail' });
    return new Response('invalid-json private-provider-detail');
  } });
  for (mode of ['error', 'redirect', 'length', 'chunked', 'shape', 'json']) {
    await assert.rejects(service.listModels({ url: 'http://127.0.0.1:11434' }), error => {
      assert.ok(error.statusCode >= 500);
      assert.equal(error.message.includes('private-provider-detail'), false);
      return true;
    });
  }
  assert.equal(service.settings().saved, false);
});

test('discovery has a deadline even when fetching ignores abort', async t => {
  const root = await directory(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const service = createAIService({ env: { RECALL_DATA_DIR: root }, fetchImpl: () => new Promise(() => {}) });
  const pending = assert.rejects(service.listModels({ url: 'http://127.0.0.1:11434' }),
    error => error.statusCode === 504 && error.code === 'AI_TIMEOUT');
  t.mock.timers.tick(10_000);
  await pending;
});

test('the discovery deadline also bounds a model-list body that never finishes', async t => {
  const root = await directory(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stream = new ReadableStream({ pull: () => new Promise(() => {}) });
  const service = createAIService({ env: { RECALL_DATA_DIR: root }, fetchImpl: async () => new Response(stream) });
  const pending = assert.rejects(service.listModels({ url: 'http://127.0.0.1:11434' }), error => error.code === 'AI_TIMEOUT');
  await Promise.resolve();
  await Promise.resolve();
  t.mock.timers.tick(10_000);
  await pending;
});

test('assessment and generation methods use the newly connected model', async t => {
  const root = await directory(t);
  const { url, requests } = await ollama(t);
  const service = createAIService({ env: { RECALL_DATA_DIR: root, RECALL_AI_URL: url, RECALL_AI_MODEL: MODEL } });
  assert.equal((await service.generateBlurt({ topic: 'Moon' })).model, MODEL);
  await service.connect({ url, model: NEXT_MODEL });
  const changedAt = requests.length;
  assert.equal((await service.generateCards({ topic: 'Moon', count: 1 })).model, NEXT_MODEL);
  assert.equal((await service.generateBlurt({ topic: 'Moon' })).model, NEXT_MODEL);
  assert.equal((await service.assessCard({ question: 'Why is the moon bright?', referenceAnswer: SOURCE, userAnswer: SOURCE })).verdict, 'correct');
  assert.equal((await service.assessBlurt({ source: SOURCE, userAnswer: SOURCE })).verdict, 'correct');
  assert.ok(requests.slice(changedAt).every(request => request.body.model === NEXT_MODEL));
});
