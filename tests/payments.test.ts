import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { normalizeMpesaPhone } from '../src/lib/mpesaPhone';
import { createPaymentReference, reducePaymentPoll } from '../src/lib/paymentFlow';
import { handlePaymentRequest } from '../src/server/api';
import { readPaylorConfig, type PaylorConfig } from '../src/server/config';
import {
  buildStkPayload,
  createPaymentStatusToken,
  extractTransactionId,
  normalizePaylorStatus,
  paylorAuthHeaders,
  verifyPaymentStatusToken,
  verifyWebhookSignature,
} from '../src/server/paylor';
import { createPaymentStore, type PaymentStore } from '../src/server/store';

const API_KEY = 'test-paylor-key';
const WEBHOOK_SECRET = 'test-webhook-secret';

function config(overrides: Partial<PaylorConfig> = {}): PaylorConfig {
  return {
    apiKey: API_KEY,
    channelId: 'PAYL-TEST',
    callbackUrl: 'https://merchant.example/api/paylor/callback',
    stkPushUrl: 'https://api.paylorke.com/api/v1/merchants/payments/stk-push',
    webhookSecret: WEBHOOK_SECRET,
    frontendOrigin: 'http://localhost:5173',
    minAmount: 1,
    maxAmount: 150_000,
    nodeEnv: 'test',
    ...overrides,
  };
}

function request(options: {
  method?: string;
  pathname: string;
  body?: unknown;
  rawBody?: Buffer;
  headers?: Record<string, string | undefined>;
  config?: PaylorConfig;
  store?: PaymentStore;
  fetchImpl?: typeof fetch;
  withoutStore?: boolean;
}) {
  const rawBody = options.rawBody ?? (options.body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(options.body)));
  return handlePaymentRequest({
    method: options.method ?? 'POST',
    pathname: options.pathname,
    headers: { origin: 'http://localhost:5173', ...options.headers },
    rawBody,
    config: options.config ?? config(),
    store: options.store ?? (options.withoutStore ? undefined : createPaymentStore()),
    fetchImpl: options.fetchImpl,
  });
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function sign(raw: Buffer, secret = WEBHOOK_SECRET) {
  return createHmac('sha256', secret).update(raw).digest('hex');
}

describe('Kenyan phone normalization', () => {
  it.each([
    ['0712345678', '254712345678'],
    ['712345678', '254712345678'],
    ['254712345678', '254712345678'],
    ['+254712345678', '254712345678'],
    ['+254 712 345 678', '254712345678'],
  ])('converts %s to %s', (input, expected) => {
    expect(normalizeMpesaPhone(input)).toBe(expected);
  });

  it('rejects numbers that are not Safaricom 07 mobiles', () => {
    expect(normalizeMpesaPhone('0112345678')).toBeNull();
    expect(normalizeMpesaPhone('254112345678')).toBeNull();
    expect(normalizeMpesaPhone('+25471234567')).toBeNull();
    expect(normalizeMpesaPhone('07123456789')).toBeNull();
  });
});

describe('payment payload validation', () => {
  it('rejects an invalid phone, amount, or reference before calling Paylor', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const cases = [
      { phone: '0712345678', amount: 100, reference: 'ORDER-100' },
      { phone: '254712345678', amount: 0, reference: 'ORDER-100' },
      { phone: '254712345678', amount: 150_001, reference: 'ORDER-100' },
      { phone: '254712345678', amount: '100kes', reference: 'ORDER-100' },
      { phone: '254712345678', amount: 100, reference: '' },
      { phone: '254712345678', amount: 100, reference: 'bad ref' },
    ];

    for (const body of cases) {
      const response = await request({ pathname: '/api/stk-push', body, fetchImpl });
      expect(response?.status).toBe(400);
      expect(fetchImpl).not.toHaveBeenCalled();
    }
  });
});

describe('STK request construction', () => {
  it('posts the Paylor payload with bearer auth and an idempotency key', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse({ transactionId: 'tx-100', status: 'SENT' }));
    const store = createPaymentStore();
    const response = await request({
      pathname: '/api/stk-push',
      body: { phone: '254712345678', amount: 250, reference: 'ORDER-250' },
      store,
      fetchImpl,
    });

    expect(response?.status).toBe(200);
    expect(response?.body).toMatchObject({ transactionId: 'tx-100', status: 'PENDING' });
    expect(typeof response?.body.statusToken).toBe('string');
    expect(response?.headers['Cache-Control']).toBe('no-store');
    expect(JSON.stringify(response?.body)).not.toContain(API_KEY);

    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://api.paylorke.com/api/v1/merchants/payments/stk-push');
    const headers = init?.headers as Record<string, string>;
    expect(headers).toMatchObject(paylorAuthHeaders(API_KEY, 'ORDER-250'));
    expect(headers.Authorization).toBe('Bearer test-paylor-key');
    expect(headers['Idempotency-Key']).toBe('ORDER-250');
    expect(JSON.parse(String(init?.body))).toEqual(buildStkPayload({
      phone: '254712345678',
      amount: 250,
      reference: 'ORDER-250',
      channelId: 'PAYL-TEST',
      description: 'Limit Booster processing fee',
      callbackUrl: 'https://merchant.example/api/paylor/callback',
    }));

    expect(store.getById('tx-100')).toMatchObject({
      transactionId: 'tx-100',
      reference: 'ORDER-250',
      amount: 250,
      phone: '254712345678',
      status: 'PENDING',
    });
  });

  it('reuses the existing transaction for a pending reference', async () => {
    const store = createPaymentStore();
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse({ transactionId: 'tx-reused', status: 'SENT' }));
    const body = { phone: '254712345678', amount: 250, reference: 'ORDER-REUSE' };
    const first = await request({ pathname: '/api/stk-push', body, store, fetchImpl });
    const second = await request({ pathname: '/api/stk-push', body, store, fetchImpl });

    expect(first?.status).toBe(200);
    expect(second?.status).toBe(200);
    expect(second?.body.transactionId).toBe('tx-reused');
    expect(typeof second?.body.statusToken).toBe('string');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('rejects reusing a payment reference for different payment details', async () => {
    const store = createPaymentStore();
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse({ transactionId: 'tx-reused', status: 'SENT' }));
    await request({
      pathname: '/api/stk-push',
      body: { phone: '254712345678', amount: 250, reference: 'ORDER-REUSE' },
      store,
      fetchImpl,
    });
    const response = await request({
      pathname: '/api/stk-push',
      body: { phone: '254712345678', amount: 350, reference: 'ORDER-REUSE' },
      store,
      fetchImpl,
    });

    expect(response?.status).toBe(409);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('omits the optional channel and callback when they are not configured', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse({ transactionId: 'tx-default', status: 'SENT' }));
    const response = await request({
      pathname: '/api/stk-push',
      body: { phone: '254712345678', amount: 250, reference: 'ORDER-DEFAULT' },
      config: config({ channelId: undefined, callbackUrl: undefined, webhookSecret: '' }),
      fetchImpl,
    });

    expect(response?.status).toBe(200);
    expect(JSON.parse(String(fetchImpl.mock.calls[0][1]?.body))).toEqual({
      phone: '254712345678',
      amount: 250,
      reference: 'ORDER-DEFAULT',
      description: 'Limit Booster processing fee',
    });
  });

  it('returns a provider error when Paylor rejects initiation', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse({ message: 'Channel is inactive' }, 422));
    const response = await request({
      pathname: '/api/stk-push',
      body: { phone: '254712345678', amount: 100, reference: 'ORDER-422' },
      fetchImpl,
    });
    expect(response?.status).toBe(502);
    expect(response?.body.error).toBe('Payment provider rejected the STK request.');
    expect(response?.body.providerStatus).toBe(422);
  });

  it('rejects a provider response that has no transaction id', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse({ status: 'SENT' }));
    const response = await request({
      pathname: '/api/stk-push',
      body: { phone: '254712345678', amount: 100, reference: 'ORDER-NOID' },
      fetchImpl,
    });
    expect(response?.status).toBe(502);
    expect(response?.body.error).toBe('Payment provider response did not include a transaction id.');
  });
});

describe('transaction id extraction and status mapping', () => {
  it('reads the transaction id from the documented provider fields', () => {
    expect(extractTransactionId({ transactionId: 'tx-a', id: 'other' })).toBe('tx-a');
    expect(extractTransactionId({ id: 'tx-b' })).toBe('tx-b');
    expect(extractTransactionId({ data: { id: 'tx-c' } })).toBe('tx-c');
    expect(extractTransactionId({ checkoutRequestId: 'tx-d' })).toBe('tx-d');
    expect(extractTransactionId({ paymentId: 'tx-e' })).toBe('tx-e');
    expect(extractTransactionId({ transaction: { id: 'tx-f' } })).toBe('tx-f');
    expect(extractTransactionId({ id: 'object-1', data: { transactionId: 'tx-g' } })).toBe('tx-g');
    expect(extractTransactionId({ status: 'COMPLETED' })).toBeNull();
  });

  it('normalizes provider statuses and maps every success alias to COMPLETED', () => {
    for (const status of ['COMPLETED', 'SUCCESSFUL', 'SUCCESS', 'PAID', 'APPROVED', 'AUTHORIZED', 'CONFIRMED']) {
      expect(normalizePaylorStatus(status)).toBe('COMPLETED');
    }
    expect(normalizePaylorStatus('SENT')).toBe('PENDING');
    expect(normalizePaylorStatus('failed')).toBe('FAILED');
    expect(normalizePaylorStatus('USER-CANCELLED')).toBe('USER_CANCELLED');
    expect(normalizePaylorStatus('cancelled')).toBe('CANCELLED');
    expect(normalizePaylorStatus('TIMED_OUT')).toBe('TIMEOUT');
    expect(normalizePaylorStatus('EXPIRED')).toBe('EXPIRED');
    expect(normalizePaylorStatus('INSUFFICIENT_FUNDS')).toBe('INSUFFICIENT_FUNDS');
    expect(normalizePaylorStatus('MYSTERY')).toBeNull();
  });
});

describe('stateless payment confirmation', () => {
  it('creates a short-lived status token bound to its transaction id', () => {
    const token = createPaymentStatusToken('tx-stateless', API_KEY, 1_700_000_000_000);
    expect(verifyPaymentStatusToken('tx-stateless', token, API_KEY, 1_700_000_001_000)).toBe(true);
    expect(verifyPaymentStatusToken('tx-other', token, API_KEY, 1_700_000_001_000)).toBe(false);
    expect(verifyPaymentStatusToken('tx-stateless', token, API_KEY, 1_700_000_000_000 + 24 * 60 * 60 * 1000 + 6 * 24 * 60 * 60 * 1000)).toBe(true);
    expect(verifyPaymentStatusToken('tx-stateless', token, API_KEY, 1_702_000_000_000)).toBe(false);
  });

  it('lets a client confirm without server-side storage, but requires the status token', async () => {
    const createFetch = vi.fn<typeof fetch>(async () => jsonResponse({ transactionId: 'tx-stateless', status: 'SENT' }));
    const created = await request({
      pathname: '/api/stk-push',
      body: { phone: '254712345678', amount: 100, reference: 'ORDER-STATELESS' },
      fetchImpl: createFetch,
      withoutStore: true,
    });
    const statusToken = created?.body.statusToken;
    expect(typeof statusToken).toBe('string');

    const noTokenFetch = vi.fn<typeof fetch>();
    const unauthorized = await request({
      method: 'GET',
      pathname: '/api/transactions/tx-stateless',
      fetchImpl: noTokenFetch,
      withoutStore: true,
    });
    expect(unauthorized?.status).toBe(401);
    expect(noTokenFetch).not.toHaveBeenCalled();

    const statusFetch = vi.fn<typeof fetch>(async () => jsonResponse({
      id: 'tx-stateless',
      status: 'COMPLETED',
      mpesaReceipt: 'ABC1234567',
    }));
    const confirmed = await request({
      method: 'GET',
      pathname: '/api/transactions/tx-stateless',
      headers: { 'x-payment-status-token': String(statusToken) },
      fetchImpl: statusFetch,
      withoutStore: true,
    });
    expect(confirmed?.body).toMatchObject({
      transactionId: 'tx-stateless',
      status: 'COMPLETED',
      mpesaReceipt: 'ABC1234567',
    });
  });

  it('renews an expired legacy token within its grace period', async () => {
    const oldToken = createPaymentStatusToken('tx-legacy-token', API_KEY, Date.now() - 25 * 60 * 60 * 1000);
    const statusFetch = vi.fn<typeof fetch>(async () => jsonResponse({ id: 'tx-legacy-token', status: 'COMPLETED' }));
    const response = await request({
      method: 'GET',
      pathname: '/api/transactions/tx-legacy-token',
      headers: { authorization: `Bearer ${oldToken}` },
      config: config({ webhookSecret: 'new-webhook-secret' }),
      fetchImpl: statusFetch,
      withoutStore: true,
    });
    expect(response?.status).toBe(200);
    expect(response?.body.status).toBe('COMPLETED');
    expect(typeof response?.body.statusToken).toBe('string');
    expect(verifyPaymentStatusToken('tx-legacy-token', String(response?.body.statusToken), 'new-webhook-secret')).toBe(true);
  });
});

describe('status verification', () => {
  async function seed(fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse({ transactionId: 'tx-1', status: 'SENT' }))) {
    const store = createPaymentStore();
    await request({
      pathname: '/api/stk-push',
      body: { phone: '254712345678', amount: 100, reference: 'ORDER-1' },
      store,
      fetchImpl,
    });
    return store;
  }

  it('queries Paylor with the server API key and records a completed receipt', async () => {
    const store = await seed();
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse({
      id: 'tx-1',
      reference: 'ORDER-1',
      amount: 100,
      status: 'SUCCESS',
      mpesaReceipt: 'RFL8S2K9P0',
    }));
    const response = await request({
      method: 'GET',
      pathname: '/api/transactions/tx-1',
      store,
      config: config({ stkPushUrl: 'https://other.example/custom/stk-push' }),
      fetchImpl,
    });

    expect(response?.status).toBe(200);
    expect(response?.body).toMatchObject({ transactionId: 'tx-1', status: 'COMPLETED', mpesaReceipt: 'RFL8S2K9P0' });
    const [, init] = fetchImpl.mock.calls[0];
    expect((init?.headers as Record<string, string>).Authorization).toBe(`Bearer ${API_KEY}`);
    expect(String(fetchImpl.mock.calls[0][0])).toBe('https://api.paylorke.com/api/v1/merchants/payments/transactions/tx-1');
    expect(store.getById('tx-1')).toMatchObject({ status: 'COMPLETED', mpesaReceipt: 'RFL8S2K9P0' });
  });

  it('accepts a status body that omits an id because the queried transaction is already known', async () => {
    const store = await seed();
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse({
      reference: 'ORDER-1',
      amount: 100,
      status: 'PAID',
      mpesaReceipt: 'ABC1234567',
    }));
    const response = await request({ method: 'GET', pathname: '/api/transactions/tx-1', store, fetchImpl });
    expect(response?.body.status).toBe('COMPLETED');
  });

  it('prefers the explicit transaction id over an unrelated response object id', async () => {
    const store = await seed();
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse({
      id: 'response-object-1',
      data: {
        transactionId: 'tx-1',
        status: 'AUTHORIZED',
        mpesaReceipt: 'ABC1234567',
      },
    }));
    const response = await request({ method: 'GET', pathname: '/api/transactions/tx-1', store, fetchImpl });
    expect(response?.status).toBe(200);
    expect(response?.body).toMatchObject({
      transactionId: 'tx-1',
      status: 'COMPLETED',
      mpesaReceipt: 'ABC1234567',
    });
  });

  it('rejects a provider transaction id that does not match the requested payment', async () => {
    const store = await seed();
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse({ id: 'tx-other', status: 'COMPLETED', reference: 'ORDER-1', amount: 100 }));
    const response = await request({ method: 'GET', pathname: '/api/transactions/tx-1', store, fetchImpl });
    expect(response?.status).toBe(502);
    expect(response?.body.error).toBe('Payment provider returned a different transaction id.');
    expect(store.getById('tx-1')?.status).toBe('PENDING');
    expect(store.getById('tx-1')?.mpesaReceipt).toBeNull();
  });

  it('surfaces a sanitized provider rejection and marks permanent errors non-retryable', async () => {
    const store = await seed();
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse({
      error: { message: 'Invalid API credentials' },
    }, 401));
    const response = await request({
      method: 'GET',
      pathname: '/api/transactions/tx-1',
      store,
      fetchImpl,
    });

    expect(response?.status).toBe(502);
    expect(response?.body).toMatchObject({
      error: 'Payment provider rejected the status request.',
      providerStatus: 401,
      providerMessage: 'Invalid API credentials',
      retryable: false,
    });
    expect(store.getById('tx-1')?.status).toBe('PENDING');
  });

  it.each([
    ['CANCELLED', 'CANCELLED'],
    ['USER_CANCELLED', 'USER_CANCELLED'],
    ['TIMEOUT', 'TIMEOUT'],
    ['EXPIRED', 'EXPIRED'],
  ])('records %s without marking the payment completed', async (providerStatus, expected) => {
    const store = await seed();
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse({
      id: 'tx-1',
      reference: 'ORDER-1',
      amount: 100,
      status: providerStatus,
    }));
    const response = await request({ method: 'GET', pathname: '/api/transactions/tx-1', store, fetchImpl });
    expect(response?.body.status).toBe(expected);
    expect(store.getById('tx-1')?.status).toBe(expected);
    expect(store.getById('tx-1')?.status).not.toBe('COMPLETED');
  });
});

describe('webhook signatures and completion', () => {
  it('rejects missing, malformed, and invalid signatures', async () => {
    const raw = Buffer.from(JSON.stringify({ transactionId: 'tx-1' }));
    const missing = await request({ pathname: '/api/paylor/callback', rawBody: raw, headers: { origin: undefined } });
    expect(missing?.status).toBe(401);

    const malformed = await request({
      pathname: '/api/webhook',
      rawBody: raw,
      headers: { origin: undefined, 'x-webhook-signature': 'sha256=not-hex' },
    });
    expect(malformed?.status).toBe(400);

    const invalid = await request({
      pathname: '/api/webhook',
      rawBody: raw,
      headers: { origin: undefined, 'x-paylor-signature': sign(raw, 'other-secret') },
    });
    expect(invalid?.status).toBe(401);
    expect(verifyWebhookSignature(raw, `sha256=${sign(raw)}`, WEBHOOK_SECRET)).toBe('ok');
    expect(verifyWebhookSignature(raw, sign(Buffer.from('different')), WEBHOOK_SECRET)).toBe('invalid');
  });

  it('verifies a signed callback against Paylor before completing a known payment', async () => {
    const store = createPaymentStore();
    await request({
      pathname: '/api/stk-push',
      body: { phone: '254712345678', amount: 350, reference: 'ORDER-350' },
      store,
      fetchImpl: vi.fn<typeof fetch>(async () => jsonResponse({ data: { id: 'tx-350' }, status: 'SENT' })),
    });

    const pendingBody = Buffer.from(JSON.stringify({
      event: 'payment.success',
      transaction: { id: 'tx-350', status: 'COMPLETED', mpesaReceipt: 'SHOULDNOTTRUST' },
    }));
    const pendingFetch = vi.fn<typeof fetch>(async () => jsonResponse({
      id: 'tx-350',
      reference: 'ORDER-350',
      amount: 350,
      status: 'PENDING',
    }));
    const pending = await request({
      pathname: '/api/paylor/callback',
      rawBody: pendingBody,
      headers: { origin: undefined, 'x-webhook-signature': `sha256=${sign(pendingBody)}` },
      store,
      fetchImpl: pendingFetch,
    });
    expect(pending?.status).toBe(200);
    expect(pending?.body).toMatchObject({ received: true, status: 'PENDING' });
    expect(store.getById('tx-350')?.status).toBe('PENDING');
    expect(store.getById('tx-350')?.mpesaReceipt).toBeNull();

    const completeBody = Buffer.from(JSON.stringify({ transaction: { id: 'tx-350', status: 'COMPLETED' } }));
    const completeFetch = vi.fn<typeof fetch>(async () => jsonResponse({
      id: 'tx-350',
      reference: 'ORDER-350',
      amount: 350,
      status: 'CONFIRMED',
      mpesaReceipt: 'RFL8S2K9P0',
    }));
    const completed = await request({
      pathname: '/api/webhook',
      rawBody: completeBody,
      headers: { origin: undefined, 'x-webhook-signature': sign(completeBody) },
      store,
      fetchImpl: completeFetch,
    });
    expect(completed?.body).toMatchObject({ received: true, transactionId: 'tx-350', status: 'COMPLETED', mpesaReceipt: 'RFL8S2K9P0' });
    expect(store.getById('tx-350')).toMatchObject({ status: 'COMPLETED', mpesaReceipt: 'RFL8S2K9P0' });
    expect(String(completeFetch.mock.calls[0][0])).toContain('/transactions/tx-350');
  });

  it('does not acknowledge a callback for a payment the app has not created', async () => {
    const raw = Buffer.from(JSON.stringify({ transactionId: 'tx-unknown' }));
    const fetchImpl = vi.fn<typeof fetch>();
    const response = await request({
      pathname: '/api/webhook',
      rawBody: raw,
      headers: { origin: undefined, 'x-webhook-signature': sign(raw) },
      fetchImpl,
    });
    expect(response?.status).toBe(404);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('checkout polling', () => {
  it('creates a unique reference and waits for a confirmed status', () => {
    const first = createPaymentReference(25_000, 1_700_000_000_000);
    const second = createPaymentReference(25_000, 1_700_000_000_000);
    expect(first).not.toBe(second);
    expect(first.startsWith(`LB${(25_000).toString(36)}-`)).toBe(true);
  });

  it('shows success only after completion, and keeps cancelled or timed-out payments unsuccessful', () => {
    expect(reducePaymentPoll({ httpOk: true, status: 'PENDING', attempt: 1 })).toBe('awaiting');
    expect(reducePaymentPoll({ httpOk: true, status: 'COMPLETED', attempt: 2 })).toBe('success');
    expect(reducePaymentPoll({ httpOk: true, status: 'CANCELLED', attempt: 3 })).toBe('cancelled');
    expect(reducePaymentPoll({ httpOk: true, status: 'USER_CANCELLED', attempt: 3 })).toBe('cancelled');
    expect(reducePaymentPoll({ httpOk: true, status: 'TIMEOUT', attempt: 4 })).toBe('timeout');
    expect(reducePaymentPoll({ httpOk: true, status: 'EXPIRED', attempt: 4 })).toBe('timeout');
    expect(reducePaymentPoll({ httpOk: true, status: 'PENDING', attempt: 40 })).toBe('timeout');
    expect(reducePaymentPoll({ httpOk: true, status: 'PENDING', attempt: 39 })).toBe('awaiting');
    expect(reducePaymentPoll({ httpOk: false, status: 'COMPLETED', attempt: 1 })).toBe('awaiting');
    expect(reducePaymentPoll({ httpOk: false, attempt: 1 })).toBe('awaiting');
    expect(reducePaymentPoll({ httpOk: true, status: 'UNKNOWN', attempt: 1 })).toBe('awaiting');
    expect(reducePaymentPoll({ httpOk: false, attempt: 40 })).toBe('network-error');
    expect(reducePaymentPoll({ httpOk: true, attempt: 40 })).toBe('network-error');
    expect(reducePaymentPoll({ httpOk: true, status: 'UNKNOWN', attempt: 40 })).toBe('network-error');
  });
});

describe('configuration guards', () => {
  it('allows the default channel and no callback configuration', () => {
    const result = readPaylorConfig({
      NODE_ENV: 'test',
      PAYLOR_API_KEY: API_KEY,
      FRONTEND_ORIGIN: 'http://localhost:5173',
    });

    expect(result).toMatchObject({
      config: {
        apiKey: API_KEY,
        frontendOrigin: 'http://localhost:5173',
        webhookSecret: '',
      },
    });
    if ('config' in result) {
      expect(result.config.channelId).toBeUndefined();
      expect(result.config.callbackUrl).toBeUndefined();
    }
  });

  it('requires a webhook secret only when a callback URL is configured', () => {
    const result = readPaylorConfig({
      NODE_ENV: 'test',
      PAYLOR_API_KEY: API_KEY,
      PAYLOR_CALLBACK_URL: 'https://merchant.example/api/paylor/callback',
      FRONTEND_ORIGIN: 'http://localhost:5173',
    });

    expect(result).toEqual({
      error: 'PAYLOR_WEBHOOK_SECRET is required when PAYLOR_CALLBACK_URL is set.',
    });
  });

  it('requires an https callback in production and does not echo secrets', () => {
    const result = readPaylorConfig({
      NODE_ENV: 'production',
      PAYLOR_API_KEY: API_KEY,
      PAYLOR_CHANNEL_ID: 'PAYL-TEST',
      PAYLOR_CALLBACK_URL: 'http://merchant.example/api/paylor/callback',
      PAYLOR_WEBHOOK_SECRET: WEBHOOK_SECRET,
      FRONTEND_ORIGIN: 'https://merchant.example',
    });
    expect(result).toEqual({ error: 'PAYLOR_CALLBACK_URL must use HTTPS in production.' });
    expect(JSON.stringify(result)).not.toContain(API_KEY);
    expect(JSON.stringify(result)).not.toContain(WEBHOOK_SECRET);
  });

  it('blocks a browser origin that is not the configured frontend', async () => {
    const response = await request({
      pathname: '/api/stk-push',
      body: { phone: '254712345678', amount: 100, reference: 'ORDER-1' },
      headers: { origin: 'https://evil.example' },
      fetchImpl: vi.fn<typeof fetch>(),
    });
    expect(response?.status).toBe(403);
  });
});
