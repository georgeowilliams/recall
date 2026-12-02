/**
 * Recall: dependency-free learning and persistence rules.
 *
 * State v1:
 *   cards: [{ id, question, answer, box: 1..5, dueAt: ISO,
 *             createdAt: ISO, reviewCount: integer, lastReviewedAt?: ISO }]
 *   sessions: [{ id, kind: 'kim'|'review'|'blurt', at: ISO, title,
 *                correct?: number, total?: number, objectCount?: number,
 *                observationSeconds?: number, recall?: string,
 *                source?: string, keyPoints?: string[], minutes?: number,
 *                reviews?: ReviewRecord[], assessment?: Assessment,
 *                assessmentMethod?: 'manual'|'ai', imagePackId?: string,
 *                objectIds?: string[] }]
 *   settings: { objectCount: 1..OBJECTS.length, observationSeconds: 1..600,
 *               kimImagePackId?: string, excludedImageIds?: string[] }
 *
 * Review records distinguish manual grades from accepted local-AI assessments.
 * A review session records a queue, including partially completed queues,
 * while the individual card's schedule should be persisted after every grade.
 * A Kim score records the correct objects only; extras are reported separately.
 * Kim averages are per-round percentages, not a general memory ability score.
 * Blurt sessions are deliberately excluded from automatic accuracy metrics.
 *
 * Saved practice records remain in the browser. Optional AI assessment sends
 * the selected source and response to the configured local service via Node.
 * Invalid stored data is preserved and writes are blocked for this module
 * instance, so a fresh fallback state
 * cannot silently overwrite the user's original data.
 */

export const STORAGE_KEY = 'recall.memory.v1';
export const REVIEW_INTERVALS = Object.freeze([1, 3, 7, 14, 30]);

export const OBJECTS = [
  { id: 'apple', name: 'apple', emoji: '🍎', aliases: ['apples'] },
  { id: 'key', name: 'key', emoji: '🔑', aliases: ['keys'] },
  { id: 'candle', name: 'candle', emoji: '🕯️', aliases: ['candles'] },
  { id: 'compass', name: 'compass', emoji: '🧭', aliases: ['compasses'] },
  { id: 'bicycle', name: 'bicycle', emoji: '🚲', aliases: ['bike', 'bikes', 'bicycles'] },
  { id: 'umbrella', name: 'umbrella', emoji: '☂️', aliases: ['umbrellas'] },
  { id: 'camera', name: 'camera', emoji: '📷', aliases: ['cameras'] },
  { id: 'lemon', name: 'lemon', emoji: '🍋', aliases: ['lemons'] },
  { id: 'book', name: 'book', emoji: '📕', aliases: ['books'] },
  { id: 'bell', name: 'bell', emoji: '🔔', aliases: ['bells'] },
  { id: 'scissors', name: 'scissors', emoji: '✂️', aliases: ['scissor', 'pair of scissors'] },
  { id: 'watch', name: 'watch', emoji: '⌚', aliases: ['watches', 'wristwatch', 'wrist watch'] },
  { id: 'glasses', name: 'glasses', emoji: '👓', aliases: ['spectacles', 'eyeglasses', 'eye glasses'] },
  { id: 'guitar', name: 'guitar', emoji: '🎸', aliases: ['guitars'] },
  { id: 'balloon', name: 'balloon', emoji: '🎈', aliases: ['balloons'] },
  { id: 'pencil', name: 'pencil', emoji: '✏️', aliases: ['pencils'] },
  { id: 'spoon', name: 'spoon', emoji: '🥄', aliases: ['spoons'] },
  { id: 'hammer', name: 'hammer', emoji: '🔨', aliases: ['hammers'] },
  { id: 'flower', name: 'flower', emoji: '🌸', aliases: ['flowers', 'blossom'] },
  { id: 'shell', name: 'shell', emoji: '🐚', aliases: ['shells', 'seashell', 'sea shell'] },
  { id: 'cup', name: 'cup', emoji: '☕', aliases: ['cups', 'mug', 'coffee', 'coffee cup'] },
  { id: 'hat', name: 'hat', emoji: '🎩', aliases: ['hats', 'top hat'] },
  { id: 'carrot', name: 'carrot', emoji: '🥕', aliases: ['carrots'] },
  { id: 'rocket', name: 'rocket', emoji: '🚀', aliases: ['rockets', 'spaceship'] },
  { id: 'anchor', name: 'anchor', emoji: '⚓', aliases: ['anchors'] },
  { id: 'crown', name: 'crown', emoji: '👑', aliases: ['crowns'] },
  { id: 'dice', name: 'dice', emoji: '🎲', aliases: ['die', 'game die'] },
  { id: 'leaf', name: 'leaf', emoji: '🍁', aliases: ['leaves', 'maple leaf'] },
  { id: 'drum', name: 'drum', emoji: '🥁', aliases: ['drums'] },
  { id: 'lock', name: 'lock', emoji: '🔒', aliases: ['locks', 'padlock', 'pad lock'] },
  { id: 'basket', name: 'basket', emoji: '🧺', aliases: ['baskets'] },
  { id: 'sock', name: 'sock', emoji: '🧦', aliases: ['socks', 'pair of socks'] },
  { id: 'star', name: 'star', emoji: '⭐', aliases: ['stars'] },
  { id: 'pear', name: 'pear', emoji: '🍐', aliases: ['pears'] },
  { id: 'ball', name: 'ball', emoji: '⚽', aliases: ['balls', 'football', 'soccer ball'] },
  { id: 'phone', name: 'phone', emoji: '📱', aliases: ['phones', 'mobile', 'mobile phone', 'cellphone', 'cell phone', 'telephone'] },
  { id: 'cherry', name: 'cherry', emoji: '🍒', aliases: ['cherries'] },
  { id: 'paintbrush', name: 'paintbrush', emoji: '🖌️', aliases: ['paint brush', 'brush', 'paintbrushes'] },
  { id: 'magnet', name: 'magnet', emoji: '🧲', aliases: ['magnets'] },
  { id: 'telescope', name: 'telescope', emoji: '🔭', aliases: ['telescopes'] },
  { id: 'gift', name: 'gift', emoji: '🎁', aliases: ['gifts', 'present', 'presents'] },
  { id: 'violin', name: 'violin', emoji: '🎻', aliases: ['violins', 'fiddle'] },
  { id: 'bread', name: 'bread', emoji: '🍞', aliases: ['loaf', 'loaf of bread'] },
  { id: 'tent', name: 'tent', emoji: '⛺', aliases: ['tents'] },
  { id: 'ticket', name: 'ticket', emoji: '🎟️', aliases: ['tickets'] },
  { id: 'ring', name: 'ring', emoji: '💍', aliases: ['rings', 'diamond ring'] },
  { id: 'battery', name: 'battery', emoji: '🔋', aliases: ['batteries'] },
  { id: 'ruler', name: 'ruler', emoji: '📏', aliases: ['rulers'] },
  { id: 'bucket', name: 'bucket', emoji: '🪣', aliases: ['buckets', 'pail'] },
  { id: 'toothbrush', name: 'toothbrush', emoji: '🪥', aliases: ['tooth brush', 'toothbrushes'] },
];

export const STARTER_CARDS = [
  { question: 'What is retrieval practice?', answer: 'Trying to bring information to mind without looking at the answer or source.' },
  { question: 'What does spaced review mean?', answer: 'Returning to information on separate occasions over time, rather than doing all the review at once.' },
  { question: 'What should follow a recall attempt?', answer: 'Check the original source or answer, correct mistakes, and identify important gaps.' },
  { question: 'What does Kim’s game directly practise?', answer: 'Deliberately observing a set of objects and recalling those objects or their details after they are hidden.' },
  { question: 'How does a memory palace organise information?', answer: 'It associates items with familiar locations, which you mentally revisit to retrieve the items.' },
  { question: 'What is a useful way to check delayed recall?', answer: 'Try recalling the material the next day before looking at it again, then check accuracy against the source.' },
];

export const SAMPLE_PASSAGES = [
  {
    id: 'sample-review',
    title: 'A better way to review',
    text: 'A useful review begins with an attempt to remember. After reading a short section, close it and explain its main idea in your own words. Add an example and describe how the ideas connect. Then reopen the source and check what you wrote. Correct errors and choose a few important gaps to revisit. Return to those questions on another day. If an answer comes back reliably, leave a longer gap before its next review. If you miss it, review it sooner. The goal is accurate recall of material that matters to you. A higher score on one exercise does not establish improvement in every kind of memory.',
    points: [
      'Attempt recall with the source closed.',
      'Explain the main idea, an example, and connections.',
      'Check the source and correct mistakes.',
      'Return to important gaps on another day.',
      'Adjust review intervals based on recall.',
      'Measure the particular memory task you care about.',
    ],
  },
  {
    id: 'sample-garden',
    title: 'The courtyard garden · fictional sample',
    text: 'On Saturday morning, Mara helped her neighbour turn an unused courtyard into a small garden. They placed three wooden planters against the sunny northern wall. Tomatoes went into the largest planter, herbs into the middle one, and flowers into the smallest. A blue watering can stayed beside the back door so it would be easy to find. They agreed to check the soil each morning before watering. At the shady end of the courtyard, they left space for a bench. Before going home, Mara drew a simple plan of the garden and gave a copy to her neighbour.',
    points: [
      'Mara and her neighbour worked on Saturday morning.',
      'Three wooden planters were placed by the sunny northern wall.',
      'The largest planter held tomatoes, the middle herbs, and the smallest flowers.',
      'A blue watering can stayed beside the back door.',
      'They would check the soil each morning before watering.',
      'They reserved the shady end for a bench and made a simple garden plan.',
    ],
  },
  {
    id: 'sample-museum',
    title: 'The museum delivery · fictional sample',
    text: 'The town museum expected a new exhibit on Thursday. Three crates arrived at ten in the morning, but only two belonged to the museum. The narrow crate contained a brass telescope, and the square crate held a collection of maps. The third crate was meant for the theatre next door. Ellis called the driver, who returned before lunch to collect it. While waiting, the curator checked the telescope for damage and placed the maps in the upstairs archive. The exhibit would open on Sunday, with a short talk about how travellers once found their way across unfamiliar places.',
    points: [
      'Three crates arrived on Thursday at ten in the morning.',
      'Only two crates belonged to the museum.',
      'The narrow crate held a brass telescope and the square crate held maps.',
      'The third crate was intended for the theatre next door.',
      'Ellis called the driver, who returned before lunch.',
      'The maps went to the upstairs archive; the exhibit would open on Sunday.',
    ],
  },
];

let fallbackID = 0;
const blockedStorage = new WeakMap();

export function uid() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  fallbackID += 1;
  return `recall-${Date.now().toString(36)}-${fallbackID.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function dateValue(value = new Date()) {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new TypeError('A valid date is required.');
  return date;
}

export function localDateKey(value = new Date()) {
  const date = dateValue(value);
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Preserve local wall-clock time across daylight-saving changes. */
export function addLocalDays(value, days) {
  if (!Number.isInteger(days)) throw new TypeError('Days must be an integer.');
  const date = dateValue(value);
  date.setDate(date.getDate() + days);
  return date;
}

export function createState(now = new Date()) {
  const iso = dateValue(now).toISOString();
  return {
    version: 1,
    cards: STARTER_CARDS.map(card => ({ ...card, id: uid(), box: 1, dueAt: iso, createdAt: iso, reviewCount: 0 })),
    sessions: [],
    settings: { objectCount: 8, observationSeconds: 30, kimImagePackId: '', excludedImageIds: [] },
  };
}

function normalize(value) {
  return String(value)
    .normalize('NFKC')
    .toLocaleLowerCase('en')
    .replace(/[’']/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .trim()
    .replace(/^(?:a|an|the)\s+/, '')
    .replace(/\s+/g, ' ');
}

export function scoreRecall(objects, text) {
  if (!Array.isArray(objects)) throw new TypeError('Objects must be an array.');
  const presented = [...new Map(objects.map(object => [object.id, object])).values()];
  const aliases = new Map();
  for (const object of presented) {
    for (const term of [object.name, ...(object.aliases || [])]) {
      const key = normalize(term);
      if (aliases.has(key) && aliases.get(key).id !== object.id) {
        throw new TypeError(`Ambiguous object name: ${term}`);
      }
      aliases.set(key, object);
    }
  }
  const attempts = [...new Set(String(text ?? '').split(/[,;\n\r]+/).map(normalize).filter(Boolean))];
  const rememberedIDs = new Set();
  const extras = [];
  for (const attempt of attempts) {
    const match = aliases.get(attempt);
    if (match) rememberedIDs.add(match.id);
    else extras.push(attempt);
  }
  const correct = presented.filter(object => rememberedIDs.has(object.id));
  const missed = presented.filter(object => !rememberedIDs.has(object.id));
  return { correct, missed, extras, total: presented.length, score: correct.length };
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validDate(value) {
  return typeof value === 'string' && value.trim() !== '' && Number.isFinite(new Date(value).getTime());
}

function validCard(card) {
  return isRecord(card)
    && typeof card.id === 'string' && card.id.length > 0
    && typeof card.question === 'string' && card.question.trim().length > 0
    && typeof card.answer === 'string' && card.answer.trim().length > 0
    && Number.isInteger(card.box) && card.box >= 1 && card.box <= 5
    && validDate(card.dueAt) && validDate(card.createdAt)
    && Number.isInteger(card.reviewCount) && card.reviewCount >= 0
    && (card.lastReviewedAt === undefined || validDate(card.lastReviewedAt));
}

export function nextCard(card, remembered, now = new Date()) {
  if (!validCard(card)) throw new TypeError('Cannot schedule an invalid card.');
  if (typeof remembered !== 'boolean') throw new TypeError('Recall must be graded as true or false.');
  const current = dateValue(now);
  const box = remembered ? Math.min(5, card.box + 1) : 1;
  return {
    ...card,
    box,
    dueAt: addLocalDays(current, REVIEW_INTERVALS[box - 1]).toISOString(),
    lastReviewedAt: current.toISOString(),
    reviewCount: card.reviewCount + 1,
  };
}

export function dueCards(state, now = new Date()) {
  const timestamp = dateValue(now).getTime();
  return state.cards
    .filter(card => validCard(card) && new Date(card.dueAt).getTime() <= timestamp)
    .sort((a, b) => new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime());
}

function boundedText(value, maximum, allowEmpty = false) {
  return typeof value === 'string' && value.length <= maximum
    && (allowEmpty || value.trim().length > 0);
}

function validAssessmentDate(value) {
  return boundedText(value, 64)
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && validDate(value);
}

/** A status summary is ordinary code; the model cannot choose a schedule. */
function verdictForPoints(points) {
  const statuses = points.map(point => point.status);
  if (statuses.includes('uncertain')) return 'uncertain';
  if (statuses.includes('contradicted')) return 'incorrect';
  if (statuses.every(status => status === 'present')) return 'correct';
  return statuses.some(status => status === 'present' || status === 'partial') ? 'partial' : 'incorrect';
}

/**
 * Validate optional AI feedback before displaying or saving it. Context checks
 * ground quotes in the exact submitted text; they cannot establish whether a
 * model's interpretation of that text is correct.
 */
export function validAssessment(result, { source, userAnswer, kind } = {}) {
  if ((source !== undefined && typeof source !== 'string')
    || (userAnswer !== undefined && typeof userAnswer !== 'string')
    || (kind !== undefined && !['card', 'blurt'].includes(kind))) return false;
  if (!isRecord(result)
    || !['card', 'blurt'].includes(result.kind)
    || (kind !== undefined && result.kind !== kind)
    || !boundedText(result.model, 256)
    || !boundedText(result.provider, 64)
    || result.rubricVersion !== '1'
    || !validAssessmentDate(result.at)
    || !['correct', 'partial', 'incorrect', 'uncertain'].includes(result.verdict)
    || !boundedText(result.summary, 4000)
    || !Array.isArray(result.points) || result.points.length < 1 || result.points.length > 12) return false;
  const ids = new Set();
  for (const point of result.points) {
    if (!isRecord(point)
      || !boundedText(point.id, 100) || ids.has(point.id)
      || !boundedText(point.point, 2000)
      || !boundedText(point.sourceQuote, 4000)
      || !['present', 'partial', 'missing', 'contradicted', 'uncertain'].includes(point.status)
      || !boundedText(point.evidence, 15000, true)
      || !boundedText(point.explanation, 4000)
      || (source !== undefined && !source.includes(point.sourceQuote))
      || (point.evidence && userAnswer !== undefined && !userAnswer.includes(point.evidence))
      || (['present', 'partial', 'contradicted'].includes(point.status) && !point.evidence.trim())
      || (point.status === 'missing' && point.evidence !== '')) return false;
    ids.add(point.id);
  }
  return result.verdict === verdictForPoints(result.points);
}

function validReviewRecord(review) {
  if (!isRecord(review)
    || !boundedText(review.cardId, 256)
    || typeof review.question !== 'string' || !review.question.trim()
    || typeof review.referenceAnswer !== 'string' || !review.referenceAnswer.trim()
    || typeof review.userAnswer !== 'string'
    || typeof review.remembered !== 'boolean'
    || !['manual', 'ai'].includes(review.method)
    || !validAssessmentDate(review.at)) return false;
  if (review.assessment !== undefined && !validAssessment(review.assessment, {
    source: review.referenceAnswer, userAnswer: review.userAnswer, kind: 'card',
  })) return false;
  if (review.method === 'ai') {
    return review.assessment !== undefined && review.userAnswer.trim().length > 0
      && review.assessment.verdict !== 'uncertain'
      && review.remembered === (review.assessment.verdict === 'correct');
  }
  return true;
}

function validSession(session) {
  if (!isRecord(session)
    || typeof session.id !== 'string' || !session.id
    || !['kim', 'review', 'blurt'].includes(session.kind)
    || !validDate(session.at)
    || typeof session.title !== 'string') return false;
  for (const key of ['correct', 'total', 'objectCount']) {
    if (session[key] !== undefined && (!Number.isInteger(session[key]) || session[key] < 0)) return false;
  }
  if (session.correct !== undefined && session.total !== undefined && session.correct > session.total) return false;
  for (const key of ['observationSeconds', 'minutes']) {
    if (session[key] !== undefined && (!Number.isFinite(session[key]) || session[key] < 0)) return false;
  }
  for (const key of ['recall', 'source']) {
    if (session[key] !== undefined && typeof session[key] !== 'string') return false;
  }
  if (session.keyPoints !== undefined && (!Array.isArray(session.keyPoints) || session.keyPoints.some(point => typeof point !== 'string'))) return false;
  if (session.reviews !== undefined) {
    if (session.kind !== 'review' || !Array.isArray(session.reviews)
      || !session.reviews.every(validReviewRecord)
      || new Set(session.reviews.map(review => review.cardId)).size !== session.reviews.length
      || session.total !== session.reviews.length
      || session.correct !== session.reviews.filter(review => review.remembered).length) return false;
  }
  if (session.assessmentMethod !== undefined
    && (session.kind !== 'blurt' || !['manual', 'ai'].includes(session.assessmentMethod))) return false;
  if (session.assessment !== undefined) {
    if (session.kind !== 'blurt' || !['manual', 'ai'].includes(session.assessmentMethod)
      || typeof session.source !== 'string' || typeof session.recall !== 'string'
      || !validAssessment(session.assessment, { source: session.source, userAnswer: session.recall, kind: 'blurt' })) return false;
  }
  if (session.assessmentMethod === 'ai' && session.assessment === undefined) return false;
  if (session.imagePackId !== undefined
    && (session.kind !== 'kim' || !boundedText(session.imagePackId, 256))) return false;
  if (session.objectIds !== undefined) {
    const canonical = new Set(OBJECTS.map(object => object.id));
    if (session.kind !== 'kim' || !Array.isArray(session.objectIds)
      || session.objectIds.length !== session.total
      || new Set(session.objectIds).size !== session.objectIds.length
      || session.objectIds.some(id => !canonical.has(id))) return false;
  }
  return true;
}

export function validateState(state) {
  if (!isRecord(state) || state.version !== 1 || !Array.isArray(state.cards) || !Array.isArray(state.sessions)) return false;
  if (!state.cards.every(validCard) || !state.sessions.every(validSession)) return false;
  if (new Set(state.cards.map(card => card.id)).size !== state.cards.length) return false;
  if (new Set(state.sessions.map(session => session.id)).size !== state.sessions.length) return false;
  return isRecord(state.settings)
    && Number.isInteger(state.settings.objectCount) && state.settings.objectCount >= 1 && state.settings.objectCount <= OBJECTS.length
    && Number.isInteger(state.settings.observationSeconds) && state.settings.observationSeconds >= 1 && state.settings.observationSeconds <= 600
    && (state.settings.kimImagePackId === undefined || state.settings.kimImagePackId === '' || boundedText(state.settings.kimImagePackId, 256))
    && (state.settings.excludedImageIds === undefined || (Array.isArray(state.settings.excludedImageIds)
      && state.settings.excludedImageIds.length <= 1000
      && state.settings.excludedImageIds.every(id => boundedText(id, 256))
      && new Set(state.settings.excludedImageIds).size === state.settings.excludedImageIds.length));
}

export function metrics(state, now = new Date()) {
  const current = dateValue(now);
  const sessions = state.sessions.filter(validSession);
  const counts = new Map();
  for (const session of sessions) {
    const key = localDateKey(session.at);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const completedDays = new Set(counts.keys());
  let cursor = dateValue(current);
  let streak = 0;
  // A streak continues through yesterday until the user has a chance to practise today.
  if (!completedDays.has(localDateKey(cursor))) cursor = addLocalDays(cursor, -1);
  while (completedDays.has(localDateKey(cursor))) {
    streak += 1;
    cursor = addLocalDays(cursor, -1);
  }
  const kim = sessions.filter(session => session.kind === 'kim' && session.total > 0 && session.correct !== undefined);
  const reviews = sessions.filter(session => session.kind === 'review' && session.total > 0 && session.correct !== undefined);
  const reviewed = reviews.reduce((total, session) => total + session.total, 0);
  const recalled = reviews.reduce((total, session) => total + session.correct, 0);
  const reviewAICount = reviews.reduce((total, session) => total + (session.reviews?.filter(review => review.method === 'ai').length || 0), 0);
  const weekly = Array.from({ length: 7 }, (_, index) => {
    const date = addLocalDays(current, index - 6);
    const key = localDateKey(date);
    return { date: key, day: date.toLocaleDateString('en', { weekday: 'short' }), count: counts.get(key) || 0 };
  });
  return {
    sessions: sessions.length,
    streak,
    daysPractised: completedDays.size,
    kimAverage: kim.length ? Math.round(kim.reduce((sum, session) => sum + session.correct / session.total, 0) / kim.length * 100) : null,
    reviewAccuracy: reviewed ? Math.round(recalled / reviewed * 100) : null,
    reviewAICount,
    reviewManualCount: reviewed - reviewAICount,
    blurtCount: sessions.filter(session => session.kind === 'blurt').length,
    weekly,
  };
}

function defaultStorage() {
  // Even accessing localStorage can throw when browser storage is disabled.
  try { return globalThis.localStorage; } catch { return null; }
}

function canRememberStorage(storage) {
  return storage !== null && (typeof storage === 'object' || typeof storage === 'function');
}

export function loadState(storage = defaultStorage()) {
  const fresh = () => createState();
  if (!storage || typeof storage.getItem !== 'function') {
    return { state: fresh(), error: 'Storage is unavailable. Practice is paused because results cannot be saved.' };
  }
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (raw === null) return { state: fresh(), error: null };
    let parsed;
    try { parsed = JSON.parse(raw); } catch { throw new Error('invalid'); }
    if (!validateState(parsed)) throw new Error('invalid');
    return { state: parsed, error: null };
  } catch (error) {
    const message = error.message === 'invalid'
      ? 'Your saved data could not be read. It has been preserved, and saving is paused to protect it.'
      : 'Storage could not be read. Your existing data has not been changed; saving is paused.';
    if (canRememberStorage(storage)) blockedStorage.set(storage, message);
    return { state: fresh(), error: message };
  }
}

export function saveState(state, storage = defaultStorage()) {
  if (!validateState(state)) return { ok: false, error: 'Changes could not be saved because the data is invalid.' };
  if (!storage || typeof storage.setItem !== 'function') {
    return { ok: false, error: 'Storage is unavailable. Practice is paused because results cannot be saved.' };
  }
  if (canRememberStorage(storage) && blockedStorage.has(storage)) {
    return { ok: false, error: blockedStorage.get(storage) };
  }
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(state));
    return { ok: true, error: null };
  } catch {
    return { ok: false, error: 'Your changes could not be saved on this device. Keep this page open and try again.' };
  }
}
