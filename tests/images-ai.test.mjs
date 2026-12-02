import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { createImageAI } from '../ai/images.mjs';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aDc0AAAAASUVORK5CYII=', 'base64');

async function fixture(t, { mode = 'normal', pending = 0 } = {}) {
  const calls = [], prompts = new Map();
  let counter = 0;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
    const url = new URL(req.url, 'http://local');
    calls.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body });
    res.setHeader('Content-Type', 'application/json');
    if (url.pathname === '/prompt') {
      if (mode === 'rejected') { res.end(JSON.stringify({ error: { message: 'private server details' }, node_errors: { '4': { error: 'missing checkpoint' } } })); return; }
      const id = `prompt-${++counter}`;
      prompts.set(id, { polls: 0 });
      res.end(JSON.stringify({ prompt_id: id, number: counter, node_errors: {} }));
      return;
    }
    if (url.pathname.startsWith('/history/')) {
      const id = url.pathname.split('/').pop();
      const state = prompts.get(id);
      if (!state) { res.writeHead(404); res.end('{}'); return; }
      state.polls += 1;
      if (mode === 'pending' || state.polls <= pending) { res.end('{}'); return; }
      if (mode === 'execution-error') { res.end(JSON.stringify({ [id]: { status: { status_str: 'error', completed: false } } })); return; }
      const output = { filename: mode === 'traversal' ? '../secret.png' : `${id}.png`, subfolder: '', type: 'output' };
      res.end(JSON.stringify({ [id]: { status: { status_str: 'success', completed: true }, outputs: { [mode === 'foreign-node' ? '42' : '9']: { images: [output] } } } }));
      return;
    }
    if (url.pathname === '/view') {
      if (mode === 'redirect') { res.writeHead(302, { Location: 'https://example.com/hidden' }); res.end(); return; }
      res.setHeader('Content-Type', 'image/png');
      if (mode === 'oversized') res.setHeader('Content-Length', 20 * 1024 * 1024);
      res.end(mode === 'bad-image' ? Buffer.from('<html>not an image</html>') : PNG);
      return;
    }
    res.writeHead(404); res.end('{}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const root = await mkdtemp(join(tmpdir(), 'recall-image-test-'));
  const env = {
    RECALL_COMFY_URL: `http://127.0.0.1:${server.address().port}`,
    RECALL_IMAGE_CHECKPOINT: 'installed-sdxl.safetensors',
    RECALL_IMAGE_POLL_MS: '10',
  };
  const ai = createImageAI({ env, dataDir: root });
  t.after(async () => {
    ai.close();
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  return { ai, env, root, calls, prompts };
}

async function finished(ai, id, milliseconds = 4000) {
  const deadline = Date.now() + milliseconds;
  for (;;) {
    const job = ai.getJob(id);
    if (job.status === 'complete' || job.status === 'failed') return job;
    if (Date.now() > deadline) throw new Error('Image job did not settle');
    await pause(10);
  }
}

test('ComfyUI creates sequential canonical images and persistent complete packs', async t => {
  const { ai, root, calls } = await fixture(t, { pending: 1 });
  assert.equal(ai.info().configured, true);
  const queued = await ai.startPack({ objectIds: ['key', 'lemon'] });
  assert.equal(queued.status, 'queued');
  const job = await finished(ai, queued.id);
  assert.equal(job.status, 'complete');
  assert.equal(job.completed, 2);
  const packs = await ai.listPacks();
  assert.equal(packs.length, 1);
  assert.equal(packs[0].id, job.packId);
  assert.deepEqual(packs[0].objects.map(object => object.id), ['key', 'lemon']);
  assert.deepEqual(packs[0].objects[0].aliases, ['keys']);
  assert.equal(packs[0].objects[0].imageUrl, `/api/images/${packs[0].objects[0].imageId}`);
  assert.deepEqual((await ai.getImage(packs[0].objects[0].imageId)).body, PNG);
  const posts = calls.filter(call => call.path === '/prompt');
  assert.equal(posts.length, 2);
  assert.equal(posts[0].body.prompt['4'].inputs.ckpt_name, 'installed-sdxl.safetensors');
  assert.equal(posts[0].body.prompt['5'].inputs.batch_size, 1);
  assert.match(posts[0].body.prompt['6'].inputs.text, /one key/);
  assert.match(posts[1].body.prompt['6'].inputs.text, /one lemon/);
  assert.ok(calls.findIndex(call => call.path === '/view') < calls.findIndex(call => call === posts[1]), 'the previous image finishes before the next prompt is queued');
  assert.ok(calls.filter(call => call.path === '/view').every(call => call.query.type === 'output'));
  const restarted = createImageAI({ env: {}, dataDir: root });
  assert.equal(restarted.info().configured, false);
  assert.deepEqual((await restarted.getImage(packs[0].objects[1].imageId)).body, PNG, 'saved images are available without regenerating or reconfiguring a model');
  assert.deepEqual(await restarted.listPacks(), packs);
});

test('only configured local model addresses and canonical distinct objects are accepted', async t => {
  const unavailable = createImageAI({ env: {} });
  assert.equal(unavailable.info().configured, false);
  await assert.rejects(unavailable.startPack({ objectIds: ['key'] }), { statusCode: 503 });
  for (const address of ['https://example.com', 'http://192.168.1.2:8188/?key=secret', 'http://user:password@localhost:8188', 'file:///tmp/model', 'http://172.32.0.1:8188']) {
    assert.equal(createImageAI({ env: { RECALL_COMFY_URL: address, RECALL_IMAGE_CHECKPOINT: 'model.safetensors' } }).info().configured, false, address);
  }
  for (const address of ['http://localhost:8188', 'http://127.0.0.1:8188', 'http://192.168.1.2:8188', 'http://10.0.0.2:8188', 'http://172.16.0.2:8188', 'http://[::1]:8188']) {
    assert.equal(createImageAI({ env: { RECALL_COMFY_URL: address, RECALL_IMAGE_CHECKPOINT: 'model.safetensors' } }).info().configured, true, address);
  }
  const { ai, calls } = await fixture(t);
  for (const objectIds of [[], ['key', 'key'], ['not-in-catalogue'], ['../../secret'], Array(17).fill('key')]) {
    await assert.rejects(ai.startPack({ objectIds }), { statusCode: 400 });
  }
  await assert.rejects(ai.startPack(null), { statusCode: 400 });
  assert.equal(calls.length, 0);
  assert.equal(await ai.getImage('../../secret'), null);
  assert.equal(ai.getJob('not-a-job'), null);
});

test('an active job rejects overlapping generation and shutdown aborts only owned work', async t => {
  const { ai, calls, root } = await fixture(t, { mode: 'pending' });
  const job = await ai.startPack({ objectIds: ['key'] });
  await assert.rejects(ai.startPack({ objectIds: ['lemon'] }), { statusCode: 409 });
  const until = Date.now() + 2000;
  while (!calls.some(call => call.path.startsWith('/history/')) && Date.now() < until) await pause(10);
  ai.close();
  assert.equal((await finished(ai, job.id)).status, 'failed');
  await assert.rejects(ai.startPack({ objectIds: ['lemon'] }), { statusCode: 503 });
  assert.equal(await ai.listPacks().then(packs => packs.length), 0);
  assert.ok(!calls.some(call => ['/interrupt', '/queue', '/free'].includes(call.path)));
  assert.deepEqual(await readdir(join(root, 'kim-packs')), []);
});

for (const mode of ['rejected', 'execution-error', 'traversal', 'foreign-node', 'bad-image', 'oversized', 'redirect']) {
  test(`invalid ${mode} output never publishes an image pack`, async t => {
    const { ai, root, calls } = await fixture(t, { mode });
    const queued = await ai.startPack({ objectIds: ['key'] });
    const job = await finished(ai, queued.id);
    assert.equal(job.status, 'failed');
    assert.ok(job.error);
    assert.ok(!job.error.includes('private server details'));
    assert.deepEqual(await ai.listPacks(), []);
    if (mode === 'traversal' || mode === 'foreign-node') assert.equal(calls.filter(call => call.path === '/view').length, 0);
    assert.deepEqual(await readdir(join(root, 'kim-packs')), []);
  });
}

test('polling has a bounded deadline even while ComfyUI keeps a prompt queued', async t => {
  const { env, root } = await fixture(t, { mode: 'pending' });
  const ai = createImageAI({ env: { ...env, RECALL_IMAGE_TIMEOUT_MS: '1000' }, dataDir: root });
  t.after(() => ai.close());
  const queued = await ai.startPack({ objectIds: ['key'] });
  const job = await finished(ai, queued.id, 3000);
  assert.equal(job.status, 'failed');
  assert.match(job.error, /timed out/);
  assert.deepEqual(await ai.listPacks(), []);
});

test('saved manifests and image paths cannot redirect reads through symbolic links', async t => {
  const { ai, root } = await fixture(t);
  const queued = await ai.startPack({ objectIds: ['key'] });
  assert.equal((await finished(ai, queued.id)).status, 'complete');
  const [pack] = await ai.listPacks();
  const item = pack.objects[0];
  const path = join(root, 'kim-packs', pack.id, `${item.imageId}.png`);
  const outside = join(root, 'not-a-pack-image.png');
  await writeFile(outside, await readFile(path));
  await rm(path);
  try {
    await symlink(outside, path);
  } catch (error) {
    if (process.platform === 'win32' && ['EPERM', 'EACCES'].includes(error.code)) {
      t.skip('This Windows account cannot create a test symbolic link.');
      return;
    }
    throw error;
  }
  assert.equal(await ai.getImage(item.imageId), null);
  assert.deepEqual(await ai.listPacks(), []);
});
