import type { PaylorConfig } from './config.js';
import {
  buildStkPayload,
  createPaymentStatusToken,
  extractMpesaReceipt,
  extractStatus,
  extractTransactionId,
  paylorAuthHeaders,
  resolveProviderTransactionId,
  signatureHeader,
  transactionQueryUrl,
  verifyPaymentStatusToken,
  verifyWebhookSignature,
  type NormalizedStatus,
} from './paylor.js';
import type { PaymentStore } from './store.js';

const PHONE_PATTERN = /^254\d{9}$/;
const REFERENCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const MAX_BODY_BYTES = 16_384;
const PAYMENT_DESCRIPTION = 'Limit Booster processing fee';

export type ApiResponse = {
  status: number;
  body: Record<string, unknown>;
  headers: Record<string, string>;
};

type PaymentRequest = {
  method: string;
  pathname: string;
  headers: Record<string, string | undefined>;
  rawBody: Buffer;
  config: PaylorConfig;
  store?: PaymentStore;
  fetchImpl?: typeof fetch;
};

function jsonResponse(status: number, body: Record<string, unknown>, extra: Record<string, string> = {}): ApiResponse {
  return {
    status,
    body,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extra,
    },
  };
}

function corsHeaders(config: PaylorConfig, origin: string | undefined): Record<string, string> | null {
  if (!origin) return {};
  if (origin !== config.frontendOrigin) return null;
  return {
    'Access-Control-Allow-Origin': config.frontendOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Payment-Status-Token',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

function readAmount(value: unknown, config: PaylorConfig): number | null {
  if (typeof value === 'string' && !/^\d+$/.test(value.trim())) return null;
  const amount = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
  if (!Number.isFinite(amount) || !Number.isInteger(amount)) return null;
  if (amount < config.minAmount || amount > config.maxAmount) return null;
  return amount;
}

function validateStkBody(body: unknown, config: PaylorConfig): { phone: string; amount: number; reference: string } | { error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'Payment request must be a JSON object.' };
  const record = body as Record<string, unknown>;
  const phone = typeof record.phone === 'string' ? record.phone.trim() : '';
  if (!PHONE_PATTERN.test(phone)) return { error: 'Phone must be in 254XXXXXXXXX format.' };
  const amount = readAmount(record.amount, config);
  if (amount === null) return { error: `Amount must be a whole number between ${config.minAmount} and ${config.maxAmount}.` };
  const reference = typeof record.reference === 'string' ? record.reference.trim() : '';
  if (!REFERENCE_PATTERN.test(reference)) return { error: 'Payment reference is missing or invalid.' };
  return { phone, amount, reference };
}

function safeProviderMessage(payload: unknown, secrets: string[]): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const record = payload as Record<string, unknown>;
  const nested = (value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown>
      : null;
  const data = nested(record.data);
  const error = nested(record.error);
  const candidates = [
    record.message,
    record.error,
    record.detail,
    record.error_description,
    error?.message,
    error?.detail,
    data?.message,
    data?.error,
  ];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const trimmed = candidate.trim().slice(0, 200);
    if (trimmed && !secrets.some((secret) => secret && trimmed.includes(secret))) return trimmed;
  }
  return undefined;
}

async function readProviderJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

async function reconcileTransaction(
  transactionId: string,
  config: PaylorConfig,
  store: PaymentStore | undefined,
  fetchImpl: typeof fetch,
): Promise<ApiResponse> {
  const known = store ? await store.getById(transactionId) : null;
  if (store && !known) return jsonResponse(404, { error: 'Unknown transaction.' });

  let response: Response;
  try {
    response = await fetchImpl(transactionQueryUrl(transactionId), {
      method: 'GET',
      headers: paylorAuthHeaders(config.apiKey),
    });
  } catch {
    return jsonResponse(502, { error: 'Payment provider could not be reached.' });
  }

  const payload = await readProviderJson(response);
  if (!response.ok) {
    return jsonResponse(502, {
      error: 'Payment provider rejected the status request.',
      providerStatus: response.status,
      providerMessage: safeProviderMessage(payload, [config.apiKey, config.webhookSecret]),
      retryable: response.status === 404 ||
        response.status === 408 ||
        response.status === 425 ||
        response.status === 429 ||
        response.status >= 500,
    });
  }

  const resolvedId = resolveProviderTransactionId(payload, transactionId);
  if (!resolvedId) {
    return jsonResponse(502, { error: 'Payment provider returned a different transaction id.' });
  }

  const providerRecord = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null;
  const nested = providerRecord?.transaction && typeof providerRecord.transaction === 'object'
    ? (providerRecord.transaction as Record<string, unknown>)
    : providerRecord?.data && typeof providerRecord.data === 'object'
      ? (providerRecord.data as Record<string, unknown>)
      : null;
  const providerReference = providerRecord?.reference ?? nested?.reference;
  if (known && typeof providerReference === 'string' && providerReference !== known.reference) {
    return jsonResponse(502, { error: 'Payment provider reference did not match this transaction.' });
  }
  const providerAmount = providerRecord?.amount ?? nested?.amount;
  if (known && typeof providerAmount === 'number' && providerAmount !== known.amount) {
    return jsonResponse(502, { error: 'Payment provider amount did not match this transaction.' });
  }

  const status = extractStatus(payload);
  if (!status) return jsonResponse(502, { error: 'Payment provider returned an unrecognized status.' });

  const receipt = extractMpesaReceipt(payload);
  const updated = known && store
    ? await store.update(transactionId, {
        status,
        mpesaReceipt: receipt ?? known.mpesaReceipt,
      })
    : null;

  return jsonResponse(200, {
    transactionId,
    status: updated?.status ?? status,
    mpesaReceipt: updated?.mpesaReceipt ?? receipt ?? known?.mpesaReceipt ?? null,
    ...(!store ? { statusToken: createPaymentStatusToken(transactionId, statusTokenSecret(config)) } : {}),
  });
}

function statusTokenSecret(config: PaylorConfig): string {
  return config.webhookSecret || config.apiKey;
}

function isValidStatusToken(transactionId: string, token: string | undefined, config: PaylorConfig): boolean {
  if (!token) return false;
  const secrets = new Set([statusTokenSecret(config), config.apiKey]);
  return Array.from(secrets).some((secret) => verifyPaymentStatusToken(transactionId, token, secret));
}

export async function handlePaymentRequest(input: PaymentRequest): Promise<ApiResponse | null> {
  const method = input.method.toUpperCase();
  const pathname = input.pathname;
  const isStk = pathname === '/api/stk-push';
  const isWebhook = pathname === '/api/webhook' || pathname === '/api/paylor/callback';
  const transactionMatch = pathname.match(/^\/api\/transactions\/([A-Za-z0-9_-]{1,128})$/);
  if (!isStk && !isWebhook && !transactionMatch) return null;

  const origin = input.headers.origin;
  if (!isWebhook) {
    const cors = corsHeaders(input.config, origin);
    if (!cors) return jsonResponse(403, { error: 'Origin is not allowed.' });
    if (method === 'OPTIONS') return jsonResponse(204, {}, cors);
    if (method === 'POST' && isStk) return postStk(input, cors);
    if (method === 'GET' && transactionMatch) {
      const transactionId = transactionMatch[1];
      const statusToken = input.headers['x-payment-status-token']?.trim() ||
        input.headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
      if (!input.store && !isValidStatusToken(transactionId, statusToken, input.config)) {
        return jsonResponse(401, { error: 'Payment status token is missing or expired.' }, cors);
      }
      return reconcileTransaction(transactionId, input.config, input.store, input.fetchImpl ?? fetch).then((result) => ({
        ...result,
        headers: { ...result.headers, ...cors },
      }));
    }
    return jsonResponse(405, { error: 'Method not allowed.' }, cors);
  }

  if (method !== 'POST') return jsonResponse(405, { error: 'Method not allowed.' });
  return postWebhook(input);
}

async function postStk(input: PaymentRequest, cors: Record<string, string>): Promise<ApiResponse> {
  if (input.rawBody.length > MAX_BODY_BYTES) return jsonResponse(413, { error: 'Payment request is too large.' }, cors);
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.rawBody.toString('utf8')) as unknown;
  } catch {
    return jsonResponse(400, { error: 'Payment request must be valid JSON.' }, cors);
  }

  const validated = validateStkBody(parsed, input.config);
  if ('error' in validated) return jsonResponse(400, { error: validated.error }, cors);

  const existing = input.store ? await input.store.getByReference(validated.reference) : null;
  if (existing) {
    if (existing.phone !== validated.phone || existing.amount !== validated.amount) {
      return jsonResponse(409, { error: 'Payment reference has already been used.' }, cors);
    }
    return jsonResponse(200, {
      transactionId: existing.transactionId,
      status: existing.status,
      statusToken: createPaymentStatusToken(existing.transactionId, statusTokenSecret(input.config)),
    }, cors);
  }

  const payload = buildStkPayload({
    phone: validated.phone,
    amount: validated.amount,
    reference: validated.reference,
    channelId: input.config.channelId,
    description: PAYMENT_DESCRIPTION,
    callbackUrl: input.config.callbackUrl,
  });

  const fetchImpl = input.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(input.config.stkPushUrl, {
      method: 'POST',
      headers: paylorAuthHeaders(input.config.apiKey, validated.reference),
      body: JSON.stringify(payload),
    });
  } catch {
    return jsonResponse(502, { error: 'Payment provider could not be reached.' }, cors);
  }

  const providerBody = await readProviderJson(response);
  if (!response.ok) {
    return jsonResponse(502, {
      error: 'Payment provider rejected the STK request.',
      providerStatus: response.status,
      providerMessage: safeProviderMessage(providerBody, [input.config.apiKey, input.config.webhookSecret]),
    }, cors);
  }

  const transactionId = extractTransactionId(providerBody);
  if (!transactionId) {
    return jsonResponse(502, { error: 'Payment provider response did not include a transaction id.' }, cors);
  }

  const status: NormalizedStatus = 'PENDING';
  await input.store?.save({
    transactionId,
    reference: validated.reference,
    amount: validated.amount,
    phone: validated.phone,
    status,
    mpesaReceipt: null,
  });

  return jsonResponse(200, {
    transactionId,
    status,
    statusToken: createPaymentStatusToken(transactionId, statusTokenSecret(input.config)),
  }, cors);
}

async function postWebhook(input: PaymentRequest): Promise<ApiResponse> {
  if (input.rawBody.length > MAX_BODY_BYTES) return jsonResponse(413, { error: 'Callback body is too large.' });
  const verdict = verifyWebhookSignature(input.rawBody, signatureHeader(input.headers), input.config.webhookSecret);
  if (verdict === 'missing') return jsonResponse(401, { error: 'Webhook signature is missing.' });
  if (verdict === 'malformed') return jsonResponse(400, { error: 'Webhook signature is malformed.' });
  if (verdict === 'invalid') return jsonResponse(401, { error: 'Webhook signature is invalid.' });

  let parsed: unknown;
  try {
    parsed = JSON.parse(input.rawBody.toString('utf8')) as unknown;
  } catch {
    return jsonResponse(400, { error: 'Callback body must be valid JSON.' });
  }

  const transactionId = extractTransactionId(parsed);
  if (!transactionId) return jsonResponse(400, { error: 'Callback did not include a transaction id.' });
  if (input.store && !await input.store.getById(transactionId)) return jsonResponse(404, { error: 'Unknown transaction.' });

  const verified = await reconcileTransaction(transactionId, input.config, input.store, input.fetchImpl ?? fetch);
  if (verified.status !== 200) return verified;

  return jsonResponse(200, {
    received: true,
    transactionId,
    status: verified.body.status,
    mpesaReceipt: verified.body.mpesaReceipt ?? null,
  });
}

export { validateStkBody };
