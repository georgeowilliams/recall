import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { lstat, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAIRoutes } from './ai/http.mjs';

const DEFAULT_PUBLIC_DIR = join(dirname(fileURLToPath(import.meta.url)), 'public');
const ASSETS = new Map([
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/index.html', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/app.js', { file: 'app.js', type: 'text/javascript; charset=utf-8' }],
  ['/engine.js', { file: 'engine.js', type: 'text/javascript; charset=utf-8' }],
  ['/ai-client.js', { file: 'ai-client.js', type: 'text/javascript; charset=utf-8' }],
  ['/styles.css', { file: 'styles.css', type: 'text/css; charset=utf-8' }],
  ['/icon.svg', { file: 'icon.svg', type: 'image/svg+xml; charset=utf-8' }],
  ['/favicon.ico', { file: 'icon.svg', type: 'image/svg+xml; charset=utf-8' }],
]);

const SECURITY_HEADERS = {
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'self'",
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'SAMEORIGIN',
};

/** Resolve the documented environment variables without accepting partial numbers. */
export function resolveConfig(env = process.env) {
  const host = env.HOST ?? '127.0.0.1';
  const suppliedPort = env.PORT ?? '3000';
  if (typeof host !== 'string' || !host || host.length > 253
      || /[\s/\\?#\u0000-\u001f\u007f]/u.test(host)) {
    throw new TypeError('HOST must be a hostname or IP address without spaces or a URL scheme.');
  }
  if (!['string', 'number'].includes(typeof suppliedPort)
      || !/^\d+$/.test(String(suppliedPort))) {
    throw new TypeError('PORT must be a whole number from 0 to 65535.');
  }
  const port = Number(suppliedPort);
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) {
    throw new RangeError('PORT must be a whole number from 0 to 65535.');
  }
  return { host, port };
}

function response(req, res, status, body, headers = {}) {
  if (res.destroyed || res.writableEnded) return;
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': bytes.length,
    ...headers,
  });
  res.end(req.method === 'HEAD' ? undefined : bytes);
}

function requestPath(target) {
  if (typeof target !== 'string' || !target.startsWith('/') || target.startsWith('//')) {
    throw new URIError('Unsupported request target.');
  }
  const path = decodeURIComponent(target.split('?', 1)[0]);
  if (/[\\#\u0000-\u001f\u007f]/u.test(path)
      || path.split('/').some(part => part === '.' || part === '..')) {
    throw new URIError('Unsupported request path.');
  }
  return path;
}

function matchesETag(header, etag) {
  return typeof header === 'string' && header.split(',').some(value => {
    const candidate = value.trim();
    return candidate === '*' || candidate.replace(/^W\//, '') === etag;
  });
}

/** Create an unbound server. Only the named public assets are exposed. */
export function createRecallServer({ publicDir = DEFAULT_PUBLIC_DIR, textAI, imageAI } = {}) {
  const directory = resolve(publicDir);
  const ai = createAIRoutes({ textAI, imageAI });
  const server = createServer(async (req, res) => {
    let path;
    try {
      path = requestPath(req.url);
    } catch {
      response(req, res, 400, 'Bad request.\n');
      return;
    }

    if (path.startsWith('/api/')) {
      await ai.handle(req, res, path, response);
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      response(req, res, 405, 'Method not allowed.\n', { Allow: 'GET, HEAD' });
      req.resume();
      return;
    }

    if (path === '/healthz') {
      response(req, res, 200, JSON.stringify({ ok: true, app: 'recall' }), {
        'Content-Type': 'application/json; charset=utf-8',
      });
      return;
    }

    const asset = ASSETS.get(path);
    if (!asset) {
      response(req, res, 404, 'Not found.\n');
      return;
    }

    try {
      // The request path never becomes a filesystem path. These leaf names are
      // hard-coded above; directories and symbolic links are not served.
      const filename = join(directory, asset.file);
      if (!(await lstat(filename)).isFile()) {
        response(req, res, 404, 'Not found.\n');
        return;
      }
      const body = await readFile(filename);
      const etag = `"${createHash('sha256').update(body).digest('hex')}"`;
      const headers = {
        'Content-Type': asset.type,
        'Cache-Control': 'no-cache',
        ETag: etag,
      };
      if (matchesETag(req.headers['if-none-match'], etag)) {
        if (!res.destroyed && !res.writableEnded) {
          res.writeHead(304, { ...SECURITY_HEADERS, ...headers });
          res.end();
        }
        return;
      }
      response(req, res, 200, body, headers);
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
        response(req, res, 404, 'Not found.\n');
      } else {
        // Keep filesystem paths and other internal error details off the wire.
        response(req, res, 500, 'The app could not be loaded. Please try again.\n');
      }
    }
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 15_000;
  server.keepAliveTimeout = 5_000;
  const close = server.close.bind(server);
  server.close = (...args) => { ai.close(); return close(...args); };
  server.once('close', () => ai.close());
  return server;
}

/** Start a server without installing process-level signal handlers. */
export async function startServer(config = resolveConfig()) {
  const { host, port } = resolveConfig({ HOST: config.host, PORT: config.port });
  const server = createRecallServer({ publicDir: config.publicDir, textAI: config.textAI, imageAI: config.imageAI });
  return new Promise((fulfil, reject) => {
    function failed(error) { reject(error); }
    server.once('error', failed);
    server.listen(port, host, () => {
      server.removeListener('error', failed);
      fulfil(server);
    });
  });
}

async function runCLI() {
  try {
    const config = resolveConfig();
    const server = await startServer(config);
    const boundPort = server.address().port;
    const displayHost = config.host.includes(':') ? `[${config.host}]` : config.host;
    console.log(`Recall is running at http://${displayHost}:${boundPort}`);
    console.log('Press Ctrl+C to stop.');

    let stopping = false;
    function stop() {
      if (stopping) return;
      stopping = true;
      const timeout = setTimeout(() => {
        server.closeAllConnections();
        process.exit(0);
      }, 5_000);
      timeout.unref();
      server.close(error => {
        clearTimeout(timeout);
        if (error) {
          console.error('Recall could not close cleanly.');
          process.exitCode = 1;
        }
      });
    }
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  } catch (error) {
    if (error.code === 'EADDRINUSE') {
      console.error('Recall could not start: this port is already in use. Set PORT to another value.');
    } else if (error.code === 'EACCES') {
      console.error('Recall could not start: permission to listen on this address or port was denied.');
    } else if (error instanceof TypeError || error instanceof RangeError) {
      console.error(`Recall could not start: ${error.message}`);
    } else {
      console.error('Recall could not start. Check HOST and PORT, then try again.');
    }
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runCLI();
}
