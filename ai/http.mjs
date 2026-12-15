import { createAIService } from './connection.mjs';
import { createImageAI } from './images.mjs';

const MAX_BODY = 128 * 1024;

function failure(message, statusCode) {
  return Object.assign(new Error(message), { statusCode });
}

function checkWrite(req) {
  if (req.headers['x-recall-request'] !== '1') throw failure('Use Recall to make this request.', 403);
  if (req.headers['sec-fetch-site'] === 'cross-site') throw failure('Cross-site requests are not allowed.', 403);
  if (req.headers.origin) {
    let origin;
    try { origin = new URL(req.headers.origin); } catch { throw failure('Invalid request origin.', 403); }
    if (!['http:', 'https:'].includes(origin.protocol) || origin.host !== req.headers.host) {
      throw failure('Cross-site requests are not allowed.', 403);
    }
  }
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
    throw failure('Send a JSON request.', 415);
  }
}

function readJSON(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    let failed = false;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY) {
        if (!failed) { failed = true; chunks.length = 0; reject(failure('This request is too large.', 413)); }
      } else if (!failed) chunks.push(chunk);
    });
    req.once('error', () => reject(failure('The request was interrupted.', 400)));
    req.once('aborted', () => reject(failure('The request was interrupted.', 400)));
    req.once('end', () => {
      if (failed) return;
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
        resolve(body);
      } catch { reject(failure('The request must contain a JSON object.', 400)); }
    });
  });
}

/** Only connection setup accepts a validated local URL; practice uses the saved service. */
export function createAIRoutes({ textAI = createAIService(), imageAI = createImageAI() } = {}) {
  let assessing = false;
  let closed = false;
  const controllers = new Set();
  const json = (req, res, respond, status, body, headers = {}) => respond(req, res, status, JSON.stringify(body), {
    'Content-Type': 'application/json; charset=utf-8', ...headers,
  });
  return {
    close() {
      if (closed) return;
      closed = true;
      for (const controller of controllers) controller.abort();
      imageAI.close?.();
    },
    async handle(req, res, path, respond) {
      const send = (status, body, headers) => json(req, res, respond, status, body, headers);
      const get = req.method === 'GET' || req.method === 'HEAD';
      const card = path === '/api/ai/assess-card';
      const blurt = path === '/api/ai/assess-blurt';
      const generateCards = path === '/api/ai/generate-cards';
      const generateBlurt = path === '/api/ai/generate-blurt';
      const models = path === '/api/ai/models';
      const connect = path === '/api/ai/connect';
      const settings = path === '/api/ai/settings';
      const packs = path === '/api/images/packs';
      const job = path.match(/^\/api\/images\/jobs\/([a-zA-Z0-9_-]{1,128})$/);
      const image = path.match(/^\/api\/images\/([a-zA-Z0-9_-]{1,128})$/);
      const isRead = path === '/api/ai/status' || settings || packs || job || image;
      const isWrite = card || blurt || generateCards || generateBlurt || models || connect || packs;
      if (!isRead && !isWrite) { send(404, { error: 'Not found.' }); return; }
      if (!(get && isRead) && !(req.method === 'POST' && isWrite)) {
        send(405, { error: 'Method not allowed.' }, { Allow: isRead ? (isWrite ? 'GET, HEAD, POST' : 'GET, HEAD') : 'POST' });
        req.resume(); return;
      }
      try {
        if (get) {
          if (path === '/api/ai/status') { send(200, { text: textAI.info(), images: imageAI.info(), assessing }); return; }
          if (settings) { send(200, { settings: textAI.settings() }); return; }
          if (packs) { send(200, { packs: await imageAI.listPacks() }); return; }
          if (job) {
            const result = await imageAI.getJob(job[1]);
            send(result ? 200 : 404, result ? { job: result } : { error: 'That generation job is no longer available.' }); return;
          }
          const result = await imageAI.getImage(image[1]);
          if (!result) { send(404, { error: 'This image is unavailable.' }); return; }
          respond(req, res, 200, result.body, { 'Content-Type': result.type, 'Cache-Control': 'private, max-age=86400' }); return;
        }
        checkWrite(req);
        const input = await readJSON(req);
        if (closed) throw failure('Recall is shutting down. Your work has not been changed.', 503);
        if (packs) { send(202, { job: await imageAI.startPack({ objectIds: input.objectIds }) }); return; }
        if (assessing) throw failure('Another local AI request is running. Please try again when it finishes.', 429);
        assessing = true;
        const controller = new AbortController();
        controllers.add(controller);
        const disconnected = () => { if (!res.writableEnded) controller.abort(); };
        res.once('close', disconnected);
        try {
          const options = { signal: controller.signal };
          if (models) {
            send(200, await textAI.listModels({ url: input.url }, options));
          } else if (connect) {
            send(200, await textAI.connect({ url: input.url, model: input.model }, options));
          } else if (generateCards || generateBlurt) {
            const generationInput = { topic: input.topic, source: input.source, difficulty: input.difficulty };
            if (generateCards) generationInput.count = input.count;
            const generation = generateCards
              ? await textAI.generateCards(generationInput, options)
              : await textAI.generateBlurt(generationInput, options);
            send(200, { generation });
          } else {
            const assessment = card
              ? await textAI.assessCard({ question: input.question, referenceAnswer: input.referenceAnswer, userAnswer: input.userAnswer }, options)
              : await textAI.assessBlurt({ source: input.source, userAnswer: input.userAnswer }, options);
            send(200, { assessment });
          }
        } finally {
          assessing = false;
          controllers.delete(controller);
          res.removeListener('close', disconnected);
        }
      } catch (error) {
        const safe = Number.isInteger(error.statusCode) && error.statusCode >= 400 && error.statusCode <= 599;
        send(safe ? error.statusCode : 500, { error: safe ? error.message : 'The local AI request could not be completed. Your work has not been changed.' });
        req.resume();
      }
    },
  };
}
