import type { IncomingMessage, ServerResponse } from 'node:http';
import { handlePaymentRequest } from './api';
import { readPaylorConfig } from './config';
import { createUpstashPaymentStore } from './upstashStore';

const MAX_BODY_BYTES = 16_384;

class BodyTooLargeError extends Error {}

async function readRawBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new BodyTooLargeError();
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

function headerMap(req: IncomingMessage): Record<string, string | undefined> {
  const headers: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === 'string') headers[key.toLowerCase()] = value;
    else if (Array.isArray(value)) headers[key.toLowerCase()] = value[0];
  }
  return headers;
}

function sendJson(res: ServerResponse, status: number, body: Record<string, unknown>): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

export function createVercelPaymentHandler() {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const loaded = readPaylorConfig();
    if ('error' in loaded) {
      console.error(loaded.error);
      sendJson(res, 500, { error: 'Payment provider is not configured.' });
      return;
    }

    let store;
    try {
      store = createUpstashPaymentStore();
    } catch (error) {
      console.error('Payment storage setup failed', error instanceof Error ? error.name : 'Error');
      sendJson(res, 500, { error: 'Payment storage is not configured.' });
      return;
    }

    let rawBody: Buffer;
    try {
      rawBody = await readRawBody(req);
    } catch (error) {
      if (error instanceof BodyTooLargeError) {
        sendJson(res, 413, { error: 'Payment request is too large.' });
        return;
      }
      console.error('Payment request body could not be read', error instanceof Error ? error.name : 'Error');
      sendJson(res, 400, { error: 'Payment request body could not be read.' });
      return;
    }

    try {
      const requestUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      const result = await handlePaymentRequest({
        method: req.method ?? 'GET',
        pathname: requestUrl.pathname,
        headers: headerMap(req),
        rawBody,
        config: loaded.config,
        store,
      });

      if (!result) {
        sendJson(res, 404, { error: 'Payment route not found.' });
        return;
      }

      res.statusCode = result.status;
      for (const [key, value] of Object.entries(result.headers)) res.setHeader(key, value);
      res.end(result.status === 204 ? '' : JSON.stringify(result.body));
    } catch (error) {
      console.error('Payment request failed', error instanceof Error ? error.name : 'Error');
      if (!res.headersSent) sendJson(res, 500, { error: 'Payment request could not be processed.' });
    }
  };
}
