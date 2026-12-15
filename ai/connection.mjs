import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTextAI, localURL } from './text.mjs';

const DEFAULT_URL = 'http://127.0.0.1:11434';
const DEFAULT_DATA_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'data');
const DISCOVERY_TIMEOUT_MS = 10_000;
const RESPONSE_LIMIT = 512 * 1024;
const SETTINGS_LIMIT = 16 * 1024;
const CLOUD_MODEL = /(?:^|[-:/])cloud(?:$|[-:/])/i;
const SETTINGS_ERROR = 'Saved local AI settings are invalid or unreadable. Reconnect in Local AI to replace them. The existing settings file has been kept.';

class ConnectionError extends Error {
  constructor(message, statusCode, code) {
    super(message);
    this.name = 'ConnectionError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

const failure = (message, statusCode = 502, code = 'AI_INVALID_RESPONSE') => new ConnectionError(message, statusCode, code);

function normalizedURL(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 2048 || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw failure('Enter the local Ollama server address, for example http://127.0.0.1:11434.', 400, 'AI_INVALID_INPUT');
  }
  try {
    const url = new URL(localURL(value.trim(), 'ollama'));
    url.pathname = url.pathname.replace(/\/api\/chat$/, '') || '/';
    return url.href.replace(/\/$/, '');
  } catch {
    throw failure('Ollama must use a localhost or private-network HTTP address, without credentials, a query, or a fragment.', 400, 'AI_INVALID_INPUT');
  }
}

function validModel(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 200
    && !/[\s\u0000-\u001f\u007f]/u.test(value) && !CLOUD_MODEL.test(value);
}

function checkSignal(signal) {
  if (signal !== undefined && !(signal instanceof AbortSignal)) {
    throw failure('An invalid cancellation signal was supplied.', 400, 'AI_INVALID_INPUT');
  }
  if (signal?.aborted) throw failure('Connection cancelled. Your previous settings are unchanged.', 503, 'AI_CANCELLED');
}

function abortable(promise, signal) {
  const pending = Promise.resolve(promise);
  if (signal.aborted) {
    pending.catch(() => {});
    return Promise.reject(signal.reason);
  }
  return new Promise((resolve, reject) => {
    const aborted = () => { signal.removeEventListener('abort', aborted); reject(signal.reason); };
    signal.addEventListener('abort', aborted, { once: true });
    pending.then(value => { signal.removeEventListener('abort', aborted); resolve(value); },
      error => { signal.removeEventListener('abort', aborted); reject(error); });
  });
}

async function responseJSON(response, signal) {
  const invalid = () => failure('Ollama returned an invalid model list. Check the server address and try again.');
  if (Number(response.headers?.get('content-length')) > RESPONSE_LIMIT) {
    void response.body?.cancel().catch(() => {});
    throw invalid();
  }
  const reader = response.body?.getReader();
  if (!reader) throw invalid();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await abortable(reader.read(), signal);
      if (done) break;
      size += value.byteLength;
      if (size > RESPONSE_LIMIT) throw invalid();
      chunks.push(Buffer.from(value));
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw invalid(); }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function readSettings(path) {
  let entry;
  try { entry = fs.lstatSync(path); } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  if (!entry.isFile() || entry.isSymbolicLink() || entry.size === 0 || entry.size > SETTINGS_LIMIT) throw new Error('Invalid settings file.');
  const value = JSON.parse(fs.readFileSync(path, 'utf8'));
  if (!value || Array.isArray(value) || Object.keys(value).sort().join('|') !== 'model|url|version'
      || value.version !== 1 || !validModel(value.model)) throw new Error('Invalid settings.');
  return { version: 1, url: normalizedURL(value.url), model: value.model };
}

/** One active text client, with connection changes committed only after a live probe. */
export function createAIService({ env = process.env, fetchImpl = globalThis.fetch, settingsFile } = {}) {
  const baseEnv = { ...env };
  const path = resolve(settingsFile || join(baseEnv.RECALL_DATA_DIR || DEFAULT_DATA_DIR, 'ai-settings.json'));
  const originalProvider = baseEnv.RECALL_AI_PROVIDER || 'ollama';
  let originalOllamaURL = '';
  if (originalProvider === 'ollama') {
    try { originalOllamaURL = normalizedURL(baseEnv.RECALL_AI_URL || DEFAULT_URL); } catch { /* Invalid environment configuration is reported by the text client. */ }
  }

  function candidateEnv(url, model) {
    const candidate = { ...baseEnv, RECALL_AI_PROVIDER: 'ollama', RECALL_AI_URL: url, RECALL_AI_MODEL: model };
    // A token belongs to its original service, never to a new browser-selected address.
    if (originalProvider !== 'ollama' || originalOllamaURL !== url) delete candidate.RECALL_AI_API_KEY;
    return candidate;
  }

  let activeEnv = baseEnv;
  let saved = false;
  let settingsError = '';
  try {
    const stored = readSettings(path);
    if (stored) { activeEnv = candidateEnv(stored.url, stored.model); saved = true; }
  } catch {
    settingsError = SETTINGS_ERROR;
  }
  let active = createTextAI({ env: activeEnv, fetchImpl });

  function info() {
    const value = active.info();
    return settingsError ? { ...value, configured: false, reason: settingsError } : value;
  }

  function settings() {
    const current = info();
    let url = '';
    try {
      if (current.provider === 'ollama') url = normalizedURL(activeEnv.RECALL_AI_URL || DEFAULT_URL);
      else if (current.provider === 'openai-compatible') {
        const parsed = new URL(localURL(activeEnv.RECALL_AI_URL || 'http://127.0.0.1:1234/v1', 'openai-compatible'));
        parsed.pathname = parsed.pathname.replace(/\/chat\/completions$/, '') || '/';
        url = parsed.href.replace(/\/$/, '');
      }
    } catch { /* Never expose an invalid environment URL containing credentials. */ }
    return { provider: current.provider, url, model: current.model, saved, error: settingsError };
  }

  async function listModels(input, { signal } = {}) {
    checkSignal(signal);
    const url = normalizedURL(input?.url);
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), DISCOVERY_TIMEOUT_MS);
    const activeSignal = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
    try {
      const apiKey = candidateEnv(url, '').RECALL_AI_API_KEY;
      if (apiKey && (typeof apiKey !== 'string' || apiKey.length > 4096 || /[\r\n]/u.test(apiKey))) {
        throw failure('RECALL_AI_API_KEY must be a single-line value.', 400, 'AI_INVALID_INPUT');
      }
      const response = await abortable(fetchImpl(`${url}/api/tags`, {
        method: 'GET', redirect: 'error', signal: activeSignal,
        headers: { Accept: 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
      }), activeSignal);
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        throw failure(response.status === 503
          ? 'Ollama is busy or unavailable. Wait for the current request to finish, then try again.'
          : 'The server did not return its Ollama model list. Check the address and that Ollama is running.',
        response.status === 503 ? 503 : 502, 'AI_PROVIDER_ERROR');
      }
      const result = await responseJSON(response, activeSignal);
      if (!result || !Array.isArray(result.models) || result.models.length > 2048) {
        throw failure('Ollama returned an invalid model list. Check the server address and try again.');
      }
      const models = new Map();
      for (const item of result.models) {
        const name = item?.name || item?.model;
        if (!validModel(name) || item.remote_model || item.remote_host) continue;
        const model = { name };
        if (Number.isSafeInteger(item.size) && item.size >= 0) model.size = item.size;
        const family = item.details?.family;
        if (typeof family === 'string' && family.length <= 100 && !/[\u0000-\u001f\u007f]/u.test(family)) model.family = family;
        models.set(name, model);
      }
      return { models: [...models.values()].sort((a, b) => a.name.localeCompare(b.name)) };
    } catch (error) {
      if (timeout.signal.aborted) throw failure('Ollama took too long to return its model list. Check the server and try again.', 504, 'AI_TIMEOUT');
      checkSignal(signal);
      if (error instanceof ConnectionError) throw error;
      throw failure('Could not reach Ollama. Check the server address and that Ollama is running.', 503, 'AI_UNAVAILABLE');
    } finally {
      clearTimeout(timer);
    }
  }

  async function connect(input, { signal } = {}) {
    checkSignal(signal);
    const url = normalizedURL(input?.url);
    const model = typeof input?.model === 'string' ? input.model.trim() : '';
    if (!validModel(model)) throw failure('Choose the exact name of a locally installed model.', 400, 'AI_INVALID_INPUT');
    const nextEnv = candidateEnv(url, model);
    const next = createTextAI({ env: nextEnv, fetchImpl });
    if (!next.info().configured) throw failure(next.info().reason, 400, 'AI_INVALID_CONFIGURATION');
    const { models } = await listModels({ url }, { signal });
    if (!models.some(item => item.name === model)) {
      throw failure('That local model is not installed on this Ollama server. Refresh the model list and select its exact name.', 400, 'AI_MODEL_NOT_FOUND');
    }
    const probe = await next.checkConnection({ signal });
    checkSignal(signal);
    const temporary = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
    let committed = false;
    try {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      checkSignal(signal);
      await writeFile(temporary, `${JSON.stringify({ version: 1, url, model }, null, 2)}\n`, { flag: 'wx', mode: 0o600, signal });
      checkSignal(signal);
      // The small rename and client swap share a synchronous commit point: cancellation
      // cannot leave a new file paired with the previous in-memory connection.
      fs.renameSync(temporary, path);
      active = next;
      activeEnv = nextEnv;
      saved = true;
      settingsError = '';
      committed = true;
      return { settings: settings(), text: info(), ...probe };
    } catch (error) {
      checkSignal(signal);
      if (error instanceof ConnectionError) throw error;
      throw failure('Ollama responded, but Recall could not save the connection. Check that its data directory is writable. Your previous settings are unchanged.', 500, 'AI_SETTINGS_SAVE_FAILED');
    } finally {
      if (!committed) await rm(temporary, { force: true }).catch(() => {});
    }
  }

  const forward = name => async (...args) => {
    if (settingsError) throw failure(settingsError, 503, 'AI_SETTINGS_INVALID');
    return active[name](...args);
  };

  return {
    info, settings, listModels, connect,
    checkConnection: forward('checkConnection'),
    assessCard: forward('assessCard'),
    assessBlurt: forward('assessBlurt'),
    generateCards: forward('generateCards'),
    generateBlurt: forward('generateBlurt'),
  };
}
