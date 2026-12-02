import { randomInt, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { OBJECTS } from '../public/engine.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_JSON_BYTES = 1024 * 1024;
const EXTENSIONS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
const CATALOGUE = new Map(OBJECTS.map(object => [object.id, object]));
const DEFAULT_DATA_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'data');
const SAVE_NODE = '9';

function failure(message, statusCode = 502) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function localURL(value) {
  const url = new URL(value);
  const hostname = url.hostname.toLowerCase();
  const parts = hostname.split('.');
  const ipv4 = parts.length === 4 && parts.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255);
  const localIPv4 = ipv4 && (parts[0] === '127' || parts[0] === '10'
    || (parts[0] === '192' && parts[1] === '168')
    || (parts[0] === '172' && Number(parts[1]) >= 16 && Number(parts[1]) <= 31));
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash
      || !(localIPv4 || hostname === 'localhost' || hostname === '[::1]')) {
    throw failure('ComfyUI must use a localhost or private-network HTTP address, without credentials or query parameters.', 503);
  }
  return url.href.replace(/\/$/, '');
}

function integerOption(value, fallback, minimum, maximum, name) {
  if (value === undefined || value === '') return fallback;
  if (!/^\d+$/.test(String(value)) || Number(value) < minimum || Number(value) > maximum) {
    throw failure(`${name} must be a whole number from ${minimum} to ${maximum}.`, 503);
  }
  return Number(value);
}

function configuration(env) {
  const checkpoint = env.RECALL_IMAGE_CHECKPOINT?.trim() || '';
  if (!checkpoint) return { configured: false, reason: 'Set RECALL_IMAGE_CHECKPOINT to an installed SDXL checkpoint to enable image generation.', checkpoint: '' };
  try {
    if (checkpoint.length > 240 || /[\\/\u0000-\u001f\u007f]/u.test(checkpoint) || checkpoint === '.' || checkpoint === '..') {
      throw failure('RECALL_IMAGE_CHECKPOINT must be an installed checkpoint filename, without a directory path.', 503);
    }
    if (env.RECALL_IMAGE_WORKFLOW) {
      throw failure('This version uses the built-in SDXL workflow. Remove RECALL_IMAGE_WORKFLOW and set RECALL_IMAGE_CHECKPOINT.', 503);
    }
    return {
      configured: true, reason: '', checkpoint,
      baseURL: localURL(env.RECALL_COMFY_URL || 'http://127.0.0.1:8188'),
      imageTimeout: integerOption(env.RECALL_IMAGE_TIMEOUT_MS, 300_000, 1000, 1_800_000, 'RECALL_IMAGE_TIMEOUT_MS'),
      requestTimeout: integerOption(env.RECALL_IMAGE_REQUEST_TIMEOUT_MS, 30_000, 1000, 120_000, 'RECALL_IMAGE_REQUEST_TIMEOUT_MS'),
      pollInterval: integerOption(env.RECALL_IMAGE_POLL_MS, 1000, 10, 5000, 'RECALL_IMAGE_POLL_MS'),
    };
  } catch (error) {
    return { configured: false, checkpoint, reason: error.statusCode ? error.message : 'RECALL_COMFY_URL must be a valid local HTTP address.' };
  }
}

function imageType(bytes) {
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      && bytes.subarray(12, 16).toString('ascii') === 'IHDR') return 'image/png';
  if (bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes.length >= 16 && bytes.subarray(0, 4).toString('ascii') === 'RIFF'
      && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
}

function imagePrompt(object) {
  const subject = {
    glasses: 'one pair of eyeglasses', scissors: 'one pair of scissors', dice: 'one six-sided playing die',
    cherry: 'one cherry', sock: 'one sock', star: 'one simple five-pointed star ornament',
  }[object.id] || `one ${object.name}`;
  return `A clear studio photograph of ${subject}, the only object in the image. Familiar, unmistakable everyday shape. Entire object visible, centred, large in frame. Plain pale ivory background, soft even light. No lettering, no labels, no captions, no borders, no extra objects. A simple visual memory exercise.`;
}

function workflow(checkpoint, prompt, seed, prefix) {
  // Standard local SDXL checkpoint graph. No API/partner/custom nodes or tools.
  return {
    '3': { class_type: 'KSampler', inputs: { seed, steps: 20, cfg: 6, sampler_name: 'euler', scheduler: 'normal', denoise: 1, model: ['4', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0] } },
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: checkpoint } },
    '5': { class_type: 'EmptyLatentImage', inputs: { width: 768, height: 768, batch_size: 1 } },
    '6': { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['4', 1] } },
    '7': { class_type: 'CLIPTextEncode', inputs: { text: 'text, labels, letters, watermark, caption, collage, multiple objects, duplicate objects, cropped object, clutter, distorted shape, ambiguous object', clip: ['4', 1] } },
    '8': { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
    '9': { class_type: 'SaveImage', inputs: { filename_prefix: prefix, images: ['8', 0] } },
  };
}

async function boundedBody(response, maximum) {
  const declared = response.headers.get('content-length');
  if (declared && /^\d+$/.test(declared) && Number(declared) > maximum) {
    await response.body?.cancel();
    throw failure('ComfyUI returned an output that is too large.');
  }
  if (!response.body) throw failure('ComfyUI returned an empty response.');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximum) {
        await reader.cancel();
        throw failure('ComfyUI returned an output that is too large.');
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

async function regularDirectory(path, create = false) {
  if (create) await mkdir(path, { recursive: true });
  try {
    const entry = await lstat(path);
    return entry.isDirectory() && !entry.isSymbolicLink();
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function safeRead(path, maximum, headerOnly = false) {
  const entry = await lstat(path);
  if (!entry.isFile() || entry.isSymbolicLink() || entry.size > maximum || entry.size === 0) {
    throw failure('The saved image pack is unavailable.', 404);
  }
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const opened = await file.stat();
    if (!opened.isFile() || opened.size > maximum || opened.size === 0) throw failure('The saved image pack is unavailable.', 404);
    if (headerOnly) {
      const buffer = Buffer.alloc(32);
      const { bytesRead } = await file.read(buffer, 0, 32, 0);
      return buffer.subarray(0, bytesRead);
    }
    const bytes = await file.readFile();
    if (bytes.length > maximum) throw failure('The saved image pack is unavailable.', 404);
    return bytes;
  } finally {
    await file.close();
  }
}

function checkedManifest(value, folder) {
  if (!value || value.version !== 1 || value.id !== folder || !UUID.test(value.id)
      || value.provider !== 'comfyui' || typeof value.checkpoint !== 'string' || value.checkpoint.length > 240
      || typeof value.createdAt !== 'string' || !Number.isFinite(Date.parse(value.createdAt))
      || !Array.isArray(value.objects) || !value.objects.length || value.objects.length > 16) return null;
  const seen = new Set(), images = new Set(), objects = [];
  for (const item of value.objects) {
    const canonical = CATALOGUE.get(item?.id);
    if (!canonical || seen.has(item.id) || !UUID.test(item.imageId) || images.has(item.imageId)
        || !Object.hasOwn(EXTENSIONS, item.type) || typeof item.prompt !== 'string' || item.prompt.length > 2000
        || !Number.isSafeInteger(item.seed) || item.seed < 0 || item.seed >= 2 ** 32) return null;
    seen.add(item.id); images.add(item.imageId);
    objects.push({ ...canonical, aliases: [...canonical.aliases], imageId: item.imageId,
      imageUrl: `/api/images/${item.imageId}`, type: item.type, prompt: item.prompt, seed: item.seed });
  }
  return { version: 1, id: value.id, createdAt: value.createdAt, provider: 'comfyui', checkpoint: value.checkpoint, objects };
}

/** Optional local image generation; practice records never pass through this service. */
export function createImageAI({ env = process.env, fetchImpl = globalThis.fetch, dataDir } = {}) {
  const config = configuration(env);
  const dataRoot = resolve(dataDir || env.RECALL_DATA_DIR || DEFAULT_DATA_DIR);
  const packRoot = join(dataRoot, 'kim-packs');
  const jobs = new Map();
  let imageIndex = new Map();
  let activeJob = null;
  let closed = false;
  const shutdown = new AbortController();

  function info() {
    return { configured: config.configured && !closed, reason: closed ? 'The image service has stopped.' : config.reason,
      provider: 'comfyui', checkpoint: config.checkpoint, workflow: 'sdxl', maxObjects: 16 };
  }

  async function request(path, { method = 'GET', body, deadline = Date.now() + config.requestTimeout, image = false } = {}) {
    const remaining = Math.min(config.requestTimeout, deadline - Date.now());
    if (shutdown.signal.aborted) throw failure('Image generation stopped.', 503);
    if (remaining <= 0) throw failure('ComfyUI image generation timed out. Try a smaller pack or check the local queue.', 504);
    const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(Math.max(1, remaining))]);
    try {
      const result = await fetchImpl(`${config.baseURL}/${path}`, {
        method, redirect: 'error', signal,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!result.ok) {
        await result.body?.cancel();
        throw failure(`ComfyUI could not complete the request (HTTP ${result.status}). Check the local server and installed checkpoint.`);
      }
      const bytes = await boundedBody(result, image ? MAX_IMAGE_BYTES : MAX_JSON_BYTES);
      if (image) {
        const type = imageType(bytes);
        const declared = result.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
        if (!type || (declared && declared !== 'application/octet-stream' && declared !== type)) {
          throw failure('ComfyUI did not return a supported PNG, JPEG or WebP image.');
        }
        return { body: bytes, type };
      }
      const parsed = JSON.parse(bytes.toString('utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid response');
      return parsed;
    } catch (error) {
      if (shutdown.signal.aborted) throw failure('Image generation stopped.', 503);
      if (signal.aborted) throw failure('ComfyUI image generation timed out. Check the local queue and try again.', 504);
      if (error.statusCode) throw error;
      throw failure('Could not read a valid response from local ComfyUI. Check that it is running and reachable.', 503);
    }
  }

  async function generateImage(object, packId) {
    const deadline = Date.now() + config.imageTimeout;
    const imageId = randomUUID(), seed = randomInt(0, 2 ** 32), prompt = imagePrompt(object);
    const queued = await request('prompt', { method: 'POST', deadline, body: {
      client_id: `recall-${packId}`, prompt: workflow(config.checkpoint, prompt, seed, `recall_${packId}_${imageId}`),
    } });
    if (typeof queued.prompt_id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(queued.prompt_id)
        || queued.error || (queued.node_errors && Object.keys(queued.node_errors).length)) {
      throw failure('ComfyUI rejected the SDXL workflow. Check that the configured checkpoint is installed.');
    }
    for (;;) {
      const history = await request(`history/${encodeURIComponent(queued.prompt_id)}`, { deadline });
      const entry = Object.hasOwn(history, queued.prompt_id) ? history[queued.prompt_id] : null;
      if (entry?.status?.status_str === 'error' || entry?.status?.messages?.some?.(item => item?.[0] === 'execution_error' || item?.[0] === 'execution_interrupted')) {
        throw failure('ComfyUI could not generate this image. Check the model and its local execution log.');
      }
      const outputs = entry?.outputs?.[SAVE_NODE]?.images;
      if (outputs !== undefined) {
        const item = Array.isArray(outputs) && outputs.length === 1 ? outputs[0] : null;
        const subfolder = item?.subfolder || '';
        if (!item || typeof item.filename !== 'string' || !/^[A-Za-z0-9_. -]{1,240}$/.test(item.filename)
            || item.filename === '.' || item.filename === '..' || item.type !== 'output'
            || typeof subfolder !== 'string' || subfolder.length > 240
            || (subfolder && subfolder.split('/').some(part => !/^[A-Za-z0-9_. -]+$/.test(part) || part === '.' || part === '..'))) {
          throw failure('ComfyUI returned an unexpected image location.');
        }
        const query = new URLSearchParams({ filename: item.filename, subfolder, type: 'output' });
        const result = await request(`view?${query}`, { deadline, image: true });
        return { imageId, seed, prompt, ...result };
      }
      if (entry?.status?.completed) throw failure('ComfyUI completed without the expected image output.');
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw failure('ComfyUI image generation timed out. Check the local queue and try again.', 504);
      await pause(Math.min(config.pollInterval, remaining), undefined, { signal: shutdown.signal });
    }
  }

  async function listPacks() {
    if (!await regularDirectory(dataRoot) || !await regularDirectory(packRoot)) return [];
    const packs = [], nextIndex = new Map();
    const folders = await readdir(packRoot, { withFileTypes: true });
    for (const folder of folders) {
      if (!folder.isDirectory() || folder.isSymbolicLink() || !UUID.test(folder.name)) continue;
      const directory = join(packRoot, folder.name);
      try {
        const manifest = checkedManifest(JSON.parse((await safeRead(join(directory, 'manifest.json'), MAX_JSON_BYTES)).toString('utf8')), folder.name);
        if (!manifest || manifest.objects.some(item => nextIndex.has(item.imageId))) continue;
        for (const object of manifest.objects) {
          const path = join(directory, `${object.imageId}.${EXTENSIONS[object.type]}`);
          if (imageType(await safeRead(path, MAX_IMAGE_BYTES, true)) !== object.type) throw new Error('Invalid image');
        }
        for (const object of manifest.objects) nextIndex.set(object.imageId, { packId: manifest.id, type: object.type });
        packs.push(manifest);
      } catch {
        // An incomplete or externally modified pack never becomes an answer key.
      }
    }
    imageIndex = nextIndex;
    return packs.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  async function getImage(id) {
    if (typeof id !== 'string' || !UUID.test(id)) return null;
    if (!imageIndex.has(id)) await listPacks();
    const image = imageIndex.get(id);
    if (!image) return null;
    try {
      const directory = join(packRoot, image.packId);
      if (!await regularDirectory(dataRoot) || !await regularDirectory(packRoot) || !await regularDirectory(directory)) return null;
      const body = await safeRead(join(directory, `${id}.${EXTENSIONS[image.type]}`), MAX_IMAGE_BYTES);
      if (imageType(body) !== image.type) return null;
      return { body, type: image.type };
    } catch {
      return null;
    }
  }

  async function runJob(job, objectIds) {
    const staging = join(packRoot, `.pending-${job.id}`);
    let created = false;
    let failed = false;
    try {
      job.status = 'running';
      if (!await regularDirectory(dataRoot, true) || !await regularDirectory(packRoot, true)) {
        throw failure('The image data directory must be a real directory, not a symbolic link.', 503);
      }
      await mkdir(staging);
      created = true;
      const pack = { version: 1, id: randomUUID(), createdAt: new Date().toISOString(), provider: 'comfyui', checkpoint: config.checkpoint, objects: [] };
      for (const objectId of objectIds) {
        if (shutdown.signal.aborted) throw failure('Image generation stopped.', 503);
        const object = CATALOGUE.get(objectId);
        const { body, type, imageId, prompt, seed } = await generateImage(object, pack.id);
        if (shutdown.signal.aborted) throw failure('Image generation stopped.', 503);
        await writeFile(join(staging, `${imageId}.${EXTENSIONS[type]}`), body, { flag: 'wx' });
        pack.objects.push({ ...object, aliases: [...object.aliases], imageId, imageUrl: `/api/images/${imageId}`, type, prompt, seed });
        job.completed += 1;
      }
      if (shutdown.signal.aborted) throw failure('Image generation stopped.', 503);
      await writeFile(join(staging, 'manifest.json'), JSON.stringify(pack, null, 2), { flag: 'wx' });
      await rename(staging, join(packRoot, pack.id));
      created = false;
      for (const object of pack.objects) imageIndex.set(object.imageId, { packId: pack.id, type: object.type });
      job.packId = pack.id;
      job.status = 'complete';
    } catch (error) {
      failed = true;
      job.error = shutdown.signal.aborted ? 'Image generation stopped.' : error.statusCode ? error.message : 'The image pack could not be saved. Check the local data directory and available space.';
    } finally {
      if (created) await rm(staging, { recursive: true, force: true }).catch(() => {});
      activeJob = null;
      if (failed) job.status = 'failed';
    }
  }

  async function startPack(input = {}) {
    if (!config.configured || closed) throw failure(info().reason, 503);
    const objectIds = input?.objectIds;
    if (!Array.isArray(objectIds) || !objectIds.length || objectIds.length > 16
        || objectIds.some(id => typeof id !== 'string' || !CATALOGUE.has(id))
        || new Set(objectIds).size !== objectIds.length) {
      throw failure('Choose 1 to 16 different objects from the Recall catalogue.', 400);
    }
    if (activeJob) throw failure('An image pack is already being generated. Wait for it to finish before starting another.', 409);
    const job = { id: randomUUID(), status: 'queued', completed: 0, total: objectIds.length, createdAt: new Date().toISOString() };
    jobs.set(job.id, job);
    activeJob = job.id;
    while (jobs.size > 30) jobs.delete(jobs.keys().next().value);
    const initial = { ...job };
    void runJob(job, [...objectIds]);
    return initial;
  }

  function getJob(id) {
    return typeof id === 'string' && jobs.has(id) ? { ...jobs.get(id) } : null;
  }

  function close() {
    closed = true;
    shutdown.abort();
  }

  return { info, listPacks, startPack, getJob, getImage, close };
}
