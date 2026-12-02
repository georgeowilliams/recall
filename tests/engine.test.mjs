import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { OBJECTS, STORAGE_KEY, createState, scoreRecall, nextCard, dueCards, metrics, loadState, saveState, validateState, validAssessment } from '../public/engine.js';

// The timezone regression loads the same browser module in a fresh Node process.
const engineURL = new URL('../public/engine.js', import.meta.url).href;

function storage(initial = null) {
  let raw = initial;
  return {
    writes: 0,
    getItem(key) { assert.equal(key, STORAGE_KEY); return raw; },
    setItem(key, value) { assert.equal(key, STORAGE_KEY); this.writes++; raw = value; },
    peek() { return raw; },
  };
}

test('object names and aliases uniquely identify all objects', () => {
  assert.ok(OBJECTS.length >= 40);
  assert.equal(new Set(OBJECTS.map(item => item.id)).size, OBJECTS.length);
  for (const object of OBJECTS) {
    for (const alias of [object.name, ...object.aliases]) {
      const result = scoreRecall(OBJECTS, alias);
      assert.deepEqual(result.correct.map(item => item.id), [object.id]);
    }
  }
});

test('free recall accepts aliases, case, articles and separators; duplicates never inflate scores', () => {
  const objects = ['bicycle', 'apple', 'key'].map(id => OBJECTS.find(item => item.id === id));
  const result = scoreRecall(objects, 'The BIKE; a bicycle\nApples, apple!, a key, KEY; moon; moon');
  assert.equal(result.score, 3);
  assert.equal(result.total, 3);
  assert.deepEqual(result.missed, []);
  assert.deepEqual(result.extras, ['moon']);
});

test('free recall does not award substrings, misspellings or unpresented objects', () => {
  const result = scoreRecall([OBJECTS.find(item => item.id === 'apple')], 'pineapple, aple, key');
  assert.equal(result.score, 0);
  assert.deepEqual(result.extras, ['pineapple', 'aple', 'key']);
  assert.equal(result.missed.length, 1);
  assert.equal(scoreRecall([], '').total, 0);
});

test('starter state has real due cards and zero invented progress', () => {
  const now = new Date('2026-12-01T10:00:00Z');
  const state = createState(now);
  assert.ok(validateState(state));
  assert.equal(dueCards(state, now).length, state.cards.length);
  assert.equal(dueCards(state, new Date(now.getTime() - 1)).length, 0);
  assert.deepEqual(metrics(state, now), {
    sessions: 0, streak: 0, daysPractised: 0, kimAverage: null,
    reviewAccuracy: null, reviewAICount: 0, reviewManualCount: 0, blurtCount: 0,
    weekly: metrics(state, now).weekly,
  });
  assert.equal(metrics(state, now).weekly.length, 7);
  assert.ok(metrics(state, now).weekly.every(day => day.count === 0));
});

test('Leitner schedules use the NEW box, respect ceiling, reset misses and preserve input', () => {
  const now = new Date('2026-12-01T10:00:00Z');
  const original = createState(now).cards[0];
  const card = nextCard(original, true, now);
  assert.equal(card.box, 2);
  assert.equal(card.dueAt, '2026-12-04T10:00:00.000Z');
  assert.equal(original.box, 1);
  assert.equal(original.reviewCount, 0);
  assert.equal(card.reviewCount, 1);
  const ceiling = nextCard({ ...card, box: 5 }, true, now);
  assert.equal(ceiling.box, 5);
  assert.equal(ceiling.dueAt, '2026-12-31T10:00:00.000Z');
  const missed = nextCard(ceiling, false, now);
  assert.equal(missed.box, 1);
  assert.equal(missed.dueAt, '2026-12-02T10:00:00.000Z');
  assert.throws(() => nextCard(original, 'yes', now), TypeError);
  assert.throws(() => nextCard({ ...original, dueAt: 'yesterday' }, true, now), TypeError);
});

test('metrics keep self-reported reviews and Kim scores separate from blurting', () => {
  const state = createState();
  state.sessions = [
    { id: '1', kind: 'kim', at: '2026-12-01T10:00:00', title: 'Objects', correct: 4, total: 8 },
    { id: '2', kind: 'kim', at: '2026-12-01T11:00:00', title: 'Objects', correct: 10, total: 10 },
    { id: '3', kind: 'review', at: '2026-12-01T12:00:00', title: 'Review', correct: 1, total: 2 },
    { id: '4', kind: 'review', at: '2026-12-01T13:00:00', title: 'Review', correct: 2, total: 8 },
    { id: '5', kind: 'blurt', at: '2026-12-01T14:00:00', title: 'Recall', correct: 0, total: 6 },
  ];
  const result = metrics(state, new Date('2026-12-01T16:00:00'));
  assert.equal(result.kimAverage, 75);
  assert.equal(result.reviewAccuracy, 30);
  assert.equal(result.blurtCount, 1);
  assert.equal(result.sessions, 5);
  assert.equal(result.daysPractised, 1);
});

test('round-trip persistence preserves actual cards and sessions', () => {
  const store = storage();
  const { state, error } = loadState(store);
  assert.equal(error, null);
  state.cards[0] = nextCard(state.cards[0], true);
  state.sessions.push({ id: 'completed', kind: 'blurt', at: new Date().toISOString(), title: 'My notes', recall: 'What I remembered', source: 'What I read', keyPoints: ['A point'] });
  assert.deepEqual(saveState(state, store), { ok: true, error: null });
  assert.deepEqual(loadState(store), { state, error: null });
});

test('malformed or future-version storage is preserved, including when fallback is saved', () => {
  for (const raw of ['{broken', JSON.stringify({ version: 2, cards: [], sessions: [] }), JSON.stringify({ ...createState(), cards: [{ id: 'broken' }] })]) {
    const store = storage(raw);
    const loaded = loadState(store);
    assert.ok(loaded.error.includes('preserved'));
    assert.ok(validateState(loaded.state));
    assert.equal(saveState(loaded.state, store).ok, false);
    assert.equal(store.peek(), raw);
    assert.equal(store.writes, 0);
  }
});

test('invalid dates, duplicate identifiers and invalid scores cannot be persisted', () => {
  const state = createState();
  state.cards[0].dueAt = 'invalid';
  assert.equal(saveState(state, storage()).ok, false);
  const dup = createState();
  dup.cards.push(dup.cards[0]);
  assert.equal(validateState(dup), false);
  const invalidScore = createState();
  invalidScore.sessions.push({ id: 'bad', kind: 'kim', at: new Date().toISOString(), title: 'Bad', correct: 9, total: 8 });
  assert.equal(validateState(invalidScore), false);
});

test('unavailable and full storage return visible errors rather than success', () => {
  assert.ok(loadState(null).error);
  assert.equal(saveState(createState(), null).ok, false);
  const unreadable = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('must not write'); } };
  const loaded = loadState(unreadable);
  assert.ok(loaded.error);
  assert.equal(saveState(loaded.state, unreadable).ok, false);
  assert.equal(saveState(createState(), { setItem() { throw new Error('quota'); } }).ok, false);
});

test('local dates, streaks and review intervals are correct across Auckland midnight and DST', () => {
  const code = `
    const { createState, metrics, nextCard, localDateKey, addLocalDays } = await import(${JSON.stringify(engineURL)});
    const state = createState(new Date('2026-11-30T12:00:00Z'));
    state.sessions = [
      { id: 'one', kind: 'kim', at: '2026-11-29T12:00:00Z', title: 'Nov 30 locally', correct: 4, total: 8 },
      { id: 'two', kind: 'kim', at: '2026-11-30T12:00:00Z', title: 'Dec 1 locally', correct: 6, total: 8 },
    ];
    const today = metrics(state, new Date('2026-12-01T12:00:00Z'));
    const gap = metrics(state, new Date('2026-12-02T12:00:00Z'));
    const beforeDST = new Date('2026-09-26T10:00:00+12:00');
    const due = nextCard(state.cards[0], false, beforeDST);
    process.stdout.write(JSON.stringify({
      local: localDateKey('2026-11-30T12:00:00Z'),
      streak: today.streak, broken: gap.streak,
      last: today.weekly.at(-1), previous: today.weekly.at(-2),
      hour: new Date(due.dueAt).getHours(),
      elapsedHours: (new Date(due.dueAt) - beforeDST) / 3600000,
      previousDay: localDateKey(addLocalDays(new Date('2026-12-01T12:00:00Z'), -1))
    }));
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, TZ: 'Pacific/Auckland' }, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const data = JSON.parse(result.stdout);
  assert.equal(data.local, '2026-12-01');
  assert.equal(data.streak, 2);
  assert.equal(data.broken, 0);
  assert.equal(data.last.date, '2026-12-02');
  assert.equal(data.last.count, 0);
  assert.equal(data.previous.date, '2026-12-01');
  assert.equal(data.previous.count, 1);
  assert.equal(data.hour, 10);
  assert.equal(data.elapsedHours, 23);
  assert.equal(data.previousDay, '2026-12-01');
});


const assessmentSource = 'The key is brass. The cup is blue.';
const assessmentAnswer = 'A brass key and a blue cup.';
const assessmentAt = '2026-12-03T01:00:00.000Z';
function assessment(kind = 'card') {
  return {
    kind, model: 'local-model', provider: 'ollama', rubricVersion: '1', at: assessmentAt,
    verdict: 'correct', summary: 'Both object details were recalled.',
    points: [
      { id: 'key-colour', point: 'The key is brass.', sourceQuote: 'The key is brass.', status: 'present', evidence: 'brass key', explanation: 'The correct material is present.' },
      { id: 'cup-colour', point: 'The cup is blue.', sourceQuote: 'The cup is blue.', status: 'present', evidence: 'blue cup', explanation: 'The correct colour is present.' },
    ],
  };
}
function reviewRecord(cardId, method = 'ai') {
  return { cardId, question: 'Describe the key and cup.', referenceAnswer: assessmentSource,
    userAnswer: assessmentAnswer, remembered: true, method, assessment: assessment(), at: assessmentAt };
}

function enrichedState() {
  const state = createState(new Date(assessmentAt));
  state.settings.kimImagePackId = 'pack-one';
  state.settings.excludedImageIds = ['pack-one/ambiguous-cup'];
  state.sessions = [
    { id: 'pictures', kind: 'kim', at: assessmentAt, title: 'Objects', total: 2, correct: 1,
      objectCount: 2, imagePackId: 'pack-one', objectIds: ['key', 'cup'] },
    { id: 'new-review', kind: 'review', at: assessmentAt, title: 'Review', total: 2, correct: 1,
      reviews: [reviewRecord(state.cards[0].id), { ...reviewRecord(state.cards[1].id, 'manual'), remembered: false }] },
    { id: 'new-blurt', kind: 'blurt', at: assessmentAt, title: 'Objects passage', source: assessmentSource,
      recall: assessmentAnswer, keyPoints: ['The key is brass.'], assessment: assessment('blurt'), assessmentMethod: 'ai' },
  ];
  return state;
}

test('optional AI and image records round-trip without changing the v1 storage format', () => {
  const old = createState(new Date(assessmentAt));
  delete old.settings.kimImagePackId;
  delete old.settings.excludedImageIds;
  old.sessions.push({ id: 'old-review', kind: 'review', at: assessmentAt, title: 'Manual review', correct: 2, total: 3 });
  const legacyStore = storage(JSON.stringify(old));
  assert.deepEqual(loadState(legacyStore), { state: old, error: null });
  assert.equal(saveState(old, legacyStore).ok, true);
  assert.deepEqual(JSON.parse(legacyStore.peek()), old);

  const state = enrichedState();
  const store = storage();
  assert.equal(state.version, 1);
  assert.equal(STORAGE_KEY, 'recall.memory.v1');
  assert.equal(saveState(state, store).ok, true);
  assert.deepEqual(loadState(store), { state, error: null });
  const totals = metrics({ ...state, sessions: [...state.sessions, ...old.sessions] }, new Date(assessmentAt));
  assert.equal(totals.reviewAICount, 1);
  assert.equal(totals.reviewManualCount, 4);
  assert.equal(totals.reviewAccuracy, 60);
  assert.equal(totals.blurtCount, 1);
});

test('assessment evidence must be grounded and its verdict must agree with all criteria', () => {
  const context = { source: assessmentSource, userAnswer: assessmentAnswer, kind: 'card' };
  assert.equal(validAssessment(assessment(), context), true);
  const invalid = [
    value => { value.points[1].id = value.points[0].id; },
    value => { value.points[0].evidence = 'gold key'; },
    value => { value.points[0].sourceQuote = 'The key is gold.'; },
    value => { value.points[0].status = 'contradicted'; },
    value => { value.points[0].status = 'uncertain'; },
    value => { value.points[0].status = 'present'; value.points[0].evidence = ''; },
    value => { value.points[0].status = 'missing'; value.verdict = 'partial'; },
    value => { value.points.push({ ...value.points[0], id: 'extra', status: 'excellent' }); },
    value => { value.kind = 'blurt'; },
    value => { value.rubricVersion = 'future'; },
    value => { value.at = 'yesterday'; },
    value => { value.summary = 'x'.repeat(4001); },
    value => { value.points = Array.from({ length: 13 }, (_, i) => ({ ...value.points[0], id: String(i) })); },
  ];
  for (const change of invalid) {
    const value = assessment();
    change(value);
    assert.equal(validAssessment(value, context), false);
  }
  const contradiction = assessment();
  contradiction.points[0].status = 'contradicted';
  contradiction.points[0].evidence = 'gold key';
  contradiction.verdict = 'incorrect';
  assert.equal(validAssessment(contradiction, { ...context, userAnswer: 'A gold key and a blue cup.' }), true);
});

test('AI review grades cannot advance uncertain or contradicted answers and manual overrides remain explicit', () => {
  const state = enrichedState();
  const record = state.sessions[1].reviews[0];
  record.assessment.points[0].status = 'uncertain';
  record.assessment.verdict = 'uncertain';
  assert.equal(validateState(state), false);
  record.method = 'manual';
  assert.equal(validateState(state), true);
  record.method = 'ai';
  record.assessment.points[0].status = 'contradicted';
  record.assessment.points[0].evidence = 'gold key';
  record.userAnswer = 'A gold key and a blue cup.';
  record.assessment.verdict = 'incorrect';
  assert.equal(validateState(state), false);
  record.remembered = false;
  state.sessions[1].correct = 0;
  assert.equal(validateState(state), true);
  state.sessions[1].total++;
  assert.equal(validateState(state), false);
  state.sessions[1].total--;
  state.sessions[1].reviews[1].cardId = record.cardId;
  assert.equal(validateState(state), false);
});

test('new provenance and image fields reject inconsistent values without restricting legacy source text', () => {
  const invalid = [
    state => { state.sessions[0].objectIds = ['key', 'key']; },
    state => { state.sessions[0].objectIds = ['key', 'invented']; },
    state => { state.sessions[0].objectIds = ['key']; },
    state => { state.sessions[0].imagePackId = 42; },
    state => { state.sessions[2].assessmentMethod = 'automatic'; },
    state => { delete state.sessions[2].assessment; },
    state => { state.sessions[2].recall = 'An entirely different recollection.'; },
    state => { delete state.sessions[1].reviews[0].assessment; },
    state => { state.settings.excludedImageIds = ['same', 'same']; },
    state => { state.settings.excludedImageIds = Array.from({ length: 1001 }, (_, i) => `image-${i}`); },
    state => { state.settings.kimImagePackId = {}; },
  ];
  for (const change of invalid) {
    const state = enrichedState();
    change(state);
    assert.equal(validateState(state), false);
  }
  const legacy = createState();
  legacy.cards[0].answer = 'Long pre-existing answer. '.repeat(10000);
  legacy.sessions.push({ id: 'large-legacy-source', kind: 'blurt', at: assessmentAt, title: '', source: 's'.repeat(100000), recall: '' });
  assert.equal(validateState(legacy), true);
});

test('invalid saved AI feedback is preserved instead of replaced by a fresh state', () => {
  const state = enrichedState();
  state.sessions[2].assessment.points[0].evidence = 'A sentence never written by the user.';
  const raw = JSON.stringify(state);
  const store = storage(raw);
  const loaded = loadState(store);
  assert.ok(loaded.error.includes('preserved'));
  assert.equal(saveState(loaded.state, store).ok, false);
  assert.equal(store.peek(), raw);
  assert.equal(store.writes, 0);
});
