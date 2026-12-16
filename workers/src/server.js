import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createWorkerHandler } from './index.js';
import { jsonResponse } from './utils/http.js';

const MAX_REQUEST_BODY_BYTES = 64 * 1024;

function readRawBody(req, maxBytes = MAX_REQUEST_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        const err = new Error('Request body exceeds allowed size.');
        err.code = 'body-too-large';
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(chunks.length > 0 ? Buffer.concat(chunks) : null);
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function toWebHeaders(nodeHeaders) {
  const headers = new Headers();
  for (const [key, value] of Object.entries(nodeHeaders || {})) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        headers.append(key, String(item));
      }
    } else {
      headers.set(key, String(value));
    }
  }
  return headers;
}

/**
 * Node HTTP request listener wrapping the Fetch-based JoDe backend handler
 * so it can run directly on Render (or any Node 20+ host) without altering
 * Cloudflare Worker compatibility.
 */
export function createNodeRequestListener({
  workerHandler = createWorkerHandler(),
  env = process.env,
} = {}) {
  return async (req, res) => {
    try {
      const method = (req.method || 'GET').toUpperCase();
      const rawProto = req.headers['x-forwarded-proto'];
      const proto =
        typeof rawProto === 'string' && rawProto.trim()
          ? rawProto.split(',')[0].trim()
          : 'http';
      const host = req.headers.host || 'localhost';
      const url = new URL(req.url || '/', `${proto}://${host}`);

      let bodyBytes = null;
      if (method !== 'GET' && method !== 'HEAD') {
        try {
          bodyBytes = await readRawBody(req);
        } catch (bodyErr) {
          const tooLarge = bodyErr?.code === 'body-too-large';
          const errResp = jsonResponse(tooLarge ? 413 : 400, {
            ok: false,
            error: {
              code: tooLarge ? 'payload-too-large' : 'invalid-body',
              message: tooLarge
                ? 'Request body exceeds allowed size.'
                : 'Unable to read request body.',
            },
          });
          res.statusCode = errResp.status;
          errResp.headers.forEach((v, k) => res.setHeader(k, v));
          res.end(Buffer.from(await errResp.arrayBuffer()));
          return;
        }
      }

      const webRequest = new Request(url.toString(), {
        method,
        headers: toWebHeaders(req.headers),
        body: bodyBytes && bodyBytes.length > 0 ? bodyBytes : undefined,
      });

      const webResponse = await workerHandler.fetch(webRequest, env);
      res.statusCode = webResponse.status;
      webResponse.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });
      const responseBuffer = Buffer.from(await webResponse.arrayBuffer());
      res.end(responseBuffer);
    } catch {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(
        JSON.stringify({
          ok: false,
          error: {
            code: 'internal-error',
            message: 'Internal server error.',
          },
        })
      );
    }
  };
}

export function startNodeServer({
  port = Number(process.env.PORT) || 10000,
  host = '0.0.0.0',
  env = process.env,
  workerHandler = createWorkerHandler(),
} = {}) {
  const server = http.createServer(
    createNodeRequestListener({ workerHandler, env })
  );
  return new Promise((resolve) => {
    server.listen(port, host, () => {
      resolve(server);
    });
  });
}

// Automatically start HTTP listener when executed directly (`node src/server.js`)
const isDirectMain =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  Boolean(process.argv[1]) &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isDirectMain) {
  startNodeServer().then((server) => {
    const addr = server.address();
    const listeningPort =
      addr && typeof addr === 'object' ? addr.port : process.env.PORT || 10000;
    console.log(`JoDe backend listening on 0.0.0.0:${listeningPort}`);
  });
}
