import type { Connect, Plugin } from 'vite';
import { handlePaymentRequest } from './api.js';
import { applyEnvFile, readPaylorConfig } from './config.js';
import { createPaymentStore, type PaymentStore } from './store.js';

const MAX_BODY_BYTES = 16_384;

function readRawBody(req: Connect.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('body-too-large'));
        req.destroy();
        return;
      }
      chunks.push(buffer);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function headerMap(req: Connect.IncomingMessage): Record<string, string | undefined> {
  const headers: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === 'string') headers[key.toLowerCase()] = value;
    else if (Array.isArray(value)) headers[key.toLowerCase()] = value[0];
  }
  return headers;
}

export function createPaylorMiddleware(store: PaymentStore): Connect.NextHandleFunction {
  let loggedConfiguration = false;
  return (req, res, next) => {
    const requestUrl = req.url ?? '';
    if (!requestUrl.startsWith('/api/')) {
      next();
      return;
    }

    void (async () => {
      const loaded = readPaylorConfig();
      if ('error' in loaded) {
        if (!loggedConfiguration) {
          console.error(loaded.error);
          loggedConfiguration = true;
        }
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.end(JSON.stringify({ error: 'Payment provider is not configured.' }));
        return;
      }

      const url = new URL(requestUrl, 'http://127.0.0.1');
      let rawBody: Buffer = Buffer.alloc(0);
      if (req.method === 'POST') {
        try {
          rawBody = await readRawBody(req);
        } catch {
          res.statusCode = 413;
          res.setHeader('Cache-Control', 'no-store');
          res.end(JSON.stringify({ error: 'Payment request is too large.' }));
          return;
        }
      }

      const result = await handlePaymentRequest({
        method: req.method ?? 'GET',
        pathname: url.pathname,
        headers: headerMap(req),
        rawBody,
        config: loaded.config,
        store,
      });
      if (!result) {
        next();
        return;
      }

      res.statusCode = result.status;
      for (const [key, value] of Object.entries(result.headers)) res.setHeader(key, value);
      res.end(result.status === 204 ? '' : JSON.stringify(result.body));
    })().catch((error: unknown) => {
      console.error('Payment request failed', error instanceof Error ? error.name : 'Error');
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader('Cache-Control', 'no-store');
        res.end(JSON.stringify({ error: 'Payment request could not be processed.' }));
      }
    });
  };
}

export function paylorApiPlugin(): Plugin {
  applyEnvFile();
  const store = createPaymentStore();
  const middleware = createPaylorMiddleware(store);
  return {
    name: 'paylor-api',
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}
