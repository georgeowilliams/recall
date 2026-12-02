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
    try { result = await response.json(); } catch { throw new Error('Local AI needs the Recall Node server. Your answer is still here.'); }
    if (!response.ok) throw Object.assign(new Error(result.error || 'The local service could not complete this request.'), {status:response.status});
    return result;
  } catch (error) {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    if (controller.signal.aborted) throw new Error('The local service took too long. Your answer is still here; you can retry or self-check.');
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
