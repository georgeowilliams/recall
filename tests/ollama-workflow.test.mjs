import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAIService } from '../ai/connection.mjs';
import { createRecallServer } from '../server.mjs';

// Native Ollama protocol fixture: this tests the integrated application flow,
// not the knowledge, accuracy, or latency of an actual installed Qwen model.
test('a saved Ollama connection generates material, assesses edited references, and survives restart', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'recall-ollama-workflow-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const tasks = [];
  const model = 'fixture-qwen:local';
  const ollama = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'GET' && req.url === '/api/tags') {
      res.end(JSON.stringify({ models: [{ name: model, size: 42, details: { family: 'fixture' } }] }));
      return;
    }
    assert.equal(req.url, '/api/chat');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    assert.equal(payload.model, model);
    assert.equal(payload.stream, false);
    assert.equal(payload.think, false);
    assert.equal(payload.format.type, 'object');
    const input = JSON.parse(payload.messages.at(-1).content);
    tasks.push(input);
    let content;
    if (input.task === 'connection_test') content = { ok: true };
    else if (input.task === 'generate_cards') content = {
      title: 'The courtyard', cards: [
        { question: 'How many planters were there?', answer: 'Three wooden planters.', sourceQuote: '' },
        { question: 'Where were the planters?', answer: 'By the northern wall.', sourceQuote: '' },
      ],
    };
    else if (input.task === 'generate_blurt') content = {
      title: 'The courtyard', source: 'Mara placed three wooden planters by the northern wall.',
    };
    else if (input.task === 'extract_rubric') content = {
      points: [{ point: 'Recall the supplied fact.', sourceQuote: input.referenceText }],
    };
    else if (input.task === 'assess_recall') content = {
      points: [{ id: 'p1', status: 'present', evidence: input.userAnswer, explanation: 'The reference fact was recalled.' }],
    };
    else throw new Error(`Unexpected fixture task: ${input.task}`);
    res.end(JSON.stringify({ message: { role: 'assistant', content: JSON.stringify(content) }, done: true, done_reason: 'stop' }));
  });
  ollama.listen(0, '127.0.0.1');
  await once(ollama, 'listening');
  t.after(() => new Promise(resolve => { ollama.closeAllConnections(); ollama.close(resolve); }));
  const url = `http://127.0.0.1:${ollama.address().port}`;
  const settingsFile = join(directory, 'ai-settings.json');
  const service = createAIService({ env: {}, settingsFile });
  const server = createRecallServer({ textAI: service, imageAI: {
    info: () => ({ configured: false }), listPacks: async () => [], close() {},
  } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (path, body) => {
    const response = await fetch(base + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Recall-Request': '1', Origin: base },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    return result;
  };
  assert.equal(service.info().configured, false);
  const connected = await post('/api/ai/connect', { url, model });
  assert.equal(connected.text.configured, true);
  assert.equal(connected.settings.saved, true);
  assert.equal(JSON.parse(await readFile(settingsFile, 'utf8')).model, model);
  const { generation: cards } = await post('/api/ai/generate-cards', { topic: 'A fictional courtyard', count: 2 });
  assert.equal(cards.cards.length, 2);
  const editedReference = 'Four wooden planters.';
  const { assessment: cardAssessment } = await post('/api/ai/assess-card', {
    question: cards.cards[0].question, referenceAnswer: editedReference, userAnswer: editedReference,
  });
  assert.equal(cardAssessment.verdict, 'correct');
  assert.equal(cardAssessment.points[0].sourceQuote, editedReference);
  const { generation: passage } = await post('/api/ai/generate-blurt', { topic: 'A fictional courtyard' });
  assert.equal(passage.kind, 'blurt');
  const { assessment: blurtAssessment } = await post('/api/ai/assess-blurt', { source: passage.source, userAnswer: passage.source });
  assert.equal(blurtAssessment.verdict, 'correct');
  const restarted = createAIService({ env: {}, settingsFile });
  assert.equal(restarted.info().model, model);
  assert.equal(restarted.settings().saved, true);
  assert.equal((await restarted.generateBlurt({ topic: 'A fictional courtyard' })).model, model);
  assert.ok(tasks.some(task => task.task === 'connection_test'));
  assert.equal(tasks.find(task => task.task === 'extract_rubric').referenceText, editedReference);
});
