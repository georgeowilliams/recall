import test from 'node:test';
import assert from 'node:assert/strict';
import { api, generate, validGeneration } from '../public/ai-client.js';

const input = { topic: 'The courtyard', source: 'Three planters stood by the northern wall.', count: 1 };
const cards = {
  kind: 'cards', title: 'The courtyard', provider: 'ollama', model: 'local-fixture',
  at: '2026-12-15T00:00:00.000Z', grounding: 'source',
  cards: [{ question: 'How many planters were there?', answer: 'Three.', sourceQuote: 'Three planters' }],
};
const json = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });

test('the browser generation client sends the request marker and accepts a source-checked draft', async t => {
  let sent;
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    sent = { path, options };
    return json({ generation: cards });
  });
  assert.deepEqual(await generate('cards', input), cards);
  assert.equal(sent.path, '/api/ai/generate-cards');
  assert.equal(sent.options.method, 'POST');
  assert.equal(sent.options.headers['X-Recall-Request'], '1');
  assert.deepEqual(JSON.parse(sent.options.body), input);
  assert.ok(sent.options.signal instanceof AbortSignal);
});

test('malformed drafts, unsupported providers, wrong counts and invented notes excerpts cannot reach the preview', async t => {
  let response;
  t.mock.method(globalThis, 'fetch', async () => json({ generation: response }));
  for (const value of [
    null, {}, { ...cards, kind: 'blurt' }, { ...cards, provider: 'outside-service' },
    { ...cards, model: '' }, { ...cards, at: 'not-a-date' }, { ...cards, grounding: 'topic' },
    { ...cards, cards: [] }, { ...cards, cards: [...cards.cards, ...cards.cards] },
    { ...cards, cards: [{ ...cards.cards[0], sourceQuote: 'An invented detail' }] },
    { ...cards, cards: [{ ...cards.cards[0], answer: ' ' }] },
  ]) {
    response = value;
    assert.equal(validGeneration(value, 'cards', input), false);
    await assert.rejects(generate('cards', input), /draft that could not be checked/);
  }
  const doubled = { ...cards, cards: [...cards.cards, { ...cards.cards[0], question: cards.cards[0].question.toUpperCase() }] };
  assert.equal(validGeneration(doubled, 'cards', { ...input, count: 2 }), false);
  await assert.rejects(generate('unsupported', input), /Choose cards or a passage/);
});

test('topic-based passages and cards retain their draft provenance without fabricated citations', async t => {
  const passage = { kind: 'blurt', title: 'The courtyard', source: 'Mara placed three planters by the wall.',
    provider: 'ollama', model: 'local-fixture', at: cards.at, grounding: 'topic' };
  t.mock.method(globalThis, 'fetch', async () => json({ generation: passage }));
  assert.deepEqual(await generate('blurt', { topic: 'A fictional courtyard' }), passage);
  assert.equal(validGeneration({ ...passage, source: '' }, 'blurt', { topic: 'Courtyard' }), false);
  assert.equal(validGeneration({ ...passage, source: 'x'.repeat(6001) }, 'blurt', { topic: 'Courtyard' }), false);
  const topicCard = { ...cards, grounding: 'topic', cards: [{ ...cards.cards[0], sourceQuote: '' }] };
  assert.equal(validGeneration(topicCard, 'cards', { count: 1, topic: 'Courtyard' }), true);
  assert.equal(validGeneration({ ...topicCard, cards: cards.cards }, 'cards', { count: 1, topic: 'Courtyard' }), false);
});

test('busy, network, and cancellation errors stay explicit rather than becoming generated material', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ error: 'Another local AI request is running.' }), { status: 429 }));
  await assert.rejects(generate('cards', input), error => error.status === 429 && /request is running/.test(error.message));
  t.mock.restoreAll();
  t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('Network failed'); });
  await assert.rejects(generate('cards', input), /Could not reach the Recall server/);
  t.mock.restoreAll();
  t.mock.method(globalThis, 'fetch', async (_, options) => new Promise((resolve, reject) => {
    if (options.signal.aborted) reject(options.signal.reason);
    else options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
  }));
  const controller = new AbortController();
  const cancelled = generate('cards', input, controller.signal);
  controller.abort();
  await assert.rejects(cancelled, error => error.name === 'AbortError');
  await assert.rejects(api('/api/ai/models', { body: { url: 'http://127.0.0.1:11434' }, timeout: 5 }), /took too long/);
});
