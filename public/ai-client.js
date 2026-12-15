import { validAssessment } from './engine.js';

export async function api(path, { body, signal, timeout = 150000 } = {}) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, timeout);
  try {
    const response = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json', 'X-Recall-Request': '1' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    let result;
    try { result = await response.json(); } catch { throw new Error('Local AI needs the Recall Node server. Your work is still here.'); }
    if (!response.ok) throw Object.assign(new Error(result.error || 'The local service could not complete this request.'), {status:response.status});
    return result;
  } catch (error) {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    if (controller.signal.aborted) throw new Error('The local service took too long. Your work is still here; you can try again.');
    if (error instanceof TypeError) throw new Error('Could not reach the Recall server. Keep this page open and try again.');
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

export async function assess(kind, input, signal) {
  const { assessment } = await api(`/api/ai/assess-${kind}`, { body: input, signal, timeout: 330000 });
  if (!validAssessment(assessment, {
    kind: kind === 'card' ? 'card' : 'blurt',
    source: kind === 'card' ? input.referenceAnswer : input.source,
    userAnswer: input.userAnswer,
  })) throw new Error('The model returned an assessment that could not be checked. Use your own assessment or try again.');
  return assessment;
}

const boundedText = (value, maximum, empty = false) => typeof value === 'string'
  && value.length <= maximum && (empty || Boolean(value.trim()));

/** Check a draft before the interface offers it for editing or saving. */
export function validGeneration(value, kind, input = {}) {
  const source = typeof input?.source === 'string' ? input.source : '';
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.kind !== kind
      || !boundedText(value.title, 120) || !boundedText(value.model, 200)
      || !['ollama', 'openai-compatible'].includes(value.provider)
      || typeof value.at !== 'string' || !Number.isFinite(Date.parse(value.at))
      || value.grounding !== (source.trim() ? 'source' : 'topic')) return false;
  if (kind === 'blurt') return boundedText(value.source, 6000);
  if (kind !== 'cards' || !Array.isArray(value.cards)
      || value.cards.length !== (input?.count ?? 5) || value.cards.length < 1 || value.cards.length > 10) return false;
  const questions = new Set();
  for (const card of value.cards) {
    if (!card || typeof card !== 'object' || Array.isArray(card) || !boundedText(card.question, 1000)
        || !boundedText(card.answer, 8000) || !boundedText(card.sourceQuote, 1600, true)
        || (value.grounding === 'source' ? !card.sourceQuote.trim() || !source.includes(card.sourceQuote) : card.sourceQuote !== '')
        || questions.has(card.question.trim().replace(/\s+/gu, ' ').toLowerCase())) return false;
    questions.add(card.question.trim().replace(/\s+/gu, ' ').toLowerCase());
  }
  return true;
}

export async function generate(kind, input, signal) {
  if (!['cards', 'blurt'].includes(kind)) throw new Error('Choose cards or a passage to generate.');
  const { generation } = await api(`/api/ai/generate-${kind}`, { body: input, signal, timeout: 330000 });
  if (!validGeneration(generation, kind, input)) {
    throw new Error('The model returned a draft that could not be checked. Your existing work is unchanged; try again.');
  }
  return generation;
}

export async function preloadImages(objects, signal) {
  return Promise.all(objects.map(object => new Promise((resolve, reject) => {
    if (!/^\/api\/images\/[a-zA-Z0-9_-]{1,128}$/.test(object.imageUrl || '')) {
      reject(new Error('This image pack contains an invalid image address.')); return;
    }
    const image = new Image();
    let finished = false;
    const done = error => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      image.onload = image.onerror = null;
      if (error) reject(error); else resolve();
    };
    const abort = () => { done(new DOMException('Cancelled', 'AbortError')); image.src = ''; };
    const timer = setTimeout(() => done(new Error('Some images could not load. No round was started. Try again or choose simple objects.')), 20000);
    if (signal?.aborted) { abort(); return; }
    signal?.addEventListener('abort', abort, { once: true });
    image.onerror = () => done(new Error('Some images are unavailable. No round was started. Try another pack or choose simple objects.'));
    image.onload = () => image.decode().then(() => done()).catch(() => done(new Error('An image could not be decoded. Try another pack.')));
    image.src = object.imageUrl;
  })));
}
