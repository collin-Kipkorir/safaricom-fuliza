import { createHmac, timingSafeEqual } from 'node:crypto';

export const NORMALIZED_STATUSES = [
  'PENDING',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
  'USER_CANCELLED',
  'TIMEOUT',
  'EXPIRED',
  'INSUFFICIENT_FUNDS',
] as const;

export const DEFAULT_TRANSACTION_QUERY_URL = 'https://api.paylorke.com/api/v1/merchants/payments/transactions';

export type NormalizedStatus = (typeof NORMALIZED_STATUSES)[number];

const SUCCESS_STATUSES = new Set(['COMPLETED', 'SUCCESSFUL', 'SUCCESS', 'PAID', 'APPROVED', 'AUTHORIZED', 'CONFIRMED']);
const PENDING_STATUSES = new Set(['PENDING', 'SENT', 'QUEUED', 'PROCESSING', 'REQUESTED', 'INITIATED', 'SUBMITTED', 'WAITING_FOR_APPROVAL']);

export type StkPayload = {
  phone: string;
  amount: number;
  reference: string;
  channelId?: string;
  description: string;
  callbackUrl?: string;
};

export function paylorAuthHeaders(apiKey: string, idempotencyKey?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  return headers;
}

export function buildStkPayload(input: StkPayload): StkPayload {
  return {
    phone: input.phone,
    amount: input.amount,
    reference: input.reference,
    ...(input.channelId ? { channelId: input.channelId } : {}),
    description: input.description,
    ...(input.callbackUrl ? { callbackUrl: input.callbackUrl } : {}),
  };
}

export function transactionQueryUrl(transactionId: string): string {
  return `${DEFAULT_TRANSACTION_QUERY_URL}/${encodeURIComponent(transactionId)}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function usableId(value: unknown): string | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value);
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(trimmed)) return null;
  return trimmed;
}

/** Pull a provider transaction id from the known Paylor response shapes. */
export function extractTransactionId(payload: unknown): string | null {
  const root = asRecord(payload);
  if (!root) return null;
  const data = asRecord(root.data);
  const transaction = asRecord(root.transaction);
  const dataTransaction = data ? asRecord(data.transaction) : null;
  const candidates = [
    root.id,
    data?.id,
    transaction?.id,
    dataTransaction?.id,
    root.transactionId,
    root.transaction_id,
    transaction?.transactionId,
    transaction?.transaction_id,
    data?.transactionId,
    data?.transaction_id,
    root.checkoutRequestId,
    root.checkout_request_id,
    transaction?.checkoutRequestId,
    data?.checkoutRequestId,
    root.paymentId,
    transaction?.paymentId,
    data?.paymentId,
  ];
  for (const candidate of candidates) {
    const id = usableId(candidate);
    if (id) return id;
  }
  return null;
}

export function normalizePaylorStatus(raw: unknown): NormalizedStatus | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (!value) return null;
  if (SUCCESS_STATUSES.has(value)) return 'COMPLETED';
  if (PENDING_STATUSES.has(value)) return 'PENDING';
  if (value === 'FAILED' || value === 'FAILURE' || value === 'DECLINED' || value === 'REJECTED') return 'FAILED';
  if (
    value === 'USER_CANCELLED' ||
    value === 'USER_CANCELED' ||
    value === 'CUSTOMER_CANCELLED' ||
    value === 'CANCELLED_BY_USER'
  ) {
    return 'USER_CANCELLED';
  }
  if (value === 'CANCELLED' || value === 'CANCELED') return 'CANCELLED';
  if (value === 'TIMEOUT' || value === 'TIMED_OUT') return 'TIMEOUT';
  if (value === 'EXPIRED') return 'EXPIRED';
  if (value === 'INSUFFICIENT_FUNDS' || value === 'INSUFFICIENT_BALANCE') return 'INSUFFICIENT_FUNDS';
  return null;
}

export function extractStatus(payload: unknown): NormalizedStatus | null {
  const root = asRecord(payload);
  if (!root) return null;

  const records: Record<string, unknown>[] = [];
  const visited = new Set<object>();
  const visit = (value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value) || visited.has(value)) return;
    visited.add(value);
    const record = value as Record<string, unknown>;
    records.push(record);
    Object.values(record).forEach(visit);
  };
  visit(root);

  const statusKeys = ['status', 'state', 'paymentStatus', 'transactionStatus', 'resultStatus', 'statusCode', 'stateCode'];
  const statuses = records.flatMap((record) =>
    statusKeys
      .map((key) => normalizePaylorStatus(record[key]))
      .filter((status): status is NormalizedStatus => status !== null),
  );

  if (extractMpesaReceipt(payload)) return 'COMPLETED';

  const resultCode = records
    .flatMap((record) => [record.resultCode, record.callbackResultCode, record.ResultCode])
    .filter((value) =>
      typeof value === 'number' ||
      (typeof value === 'string' && value.trim() !== ''),
    )
    .map(Number)
    .find(Number.isFinite);
  if (resultCode === 0) return 'COMPLETED';
  if (resultCode === 1032) return 'USER_CANCELLED';
  if (resultCode === 1037 || resultCode === 1038) return 'TIMEOUT';

  const successful = statuses.find((status) => status === 'COMPLETED');
  if (successful) return successful;
  for (const status of statuses) {
    if (status) return status;
  }
  return null;
}

export function extractMpesaReceipt(payload: unknown): string | null {
  const root = asRecord(payload);
  if (!root) return null;
  const records: Record<string, unknown>[] = [];
  const visited = new Set<object>();
  const visit = (value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value) || visited.has(value)) return;
    visited.add(value);
    const record = value as Record<string, unknown>;
    records.push(record);
    Object.values(record).forEach(visit);
  };
  visit(root);

  const keys = ['mpesaReceipt', 'mpesaReceiptNumber', 'receiptNumber', 'receipt'];
  for (const record of records) {
    for (const key of keys) {
      const value = record[key];
      if (typeof value === 'string' && /^[A-Za-z0-9]{6,32}$/.test(value.trim())) return value.trim();
    }
  }
  return null;
}

export type SignatureResult = 'ok' | 'missing' | 'malformed' | 'invalid';

export function verifyWebhookSignature(rawBody: Buffer, signatureHeader: string | undefined, secret: string): SignatureResult {
  if (!secret || !signatureHeader || !signatureHeader.trim()) return 'missing';
  let provided = signatureHeader.trim();
  if (provided.toLowerCase().startsWith('sha256=')) provided = provided.slice('sha256='.length);
  if (!/^[0-9a-fA-F]+$/.test(provided) || provided.length % 2 !== 0) return 'malformed';

  const actual = Buffer.from(provided, 'hex');
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  if (actual.length !== expected.length) return 'invalid';
  return timingSafeEqual(actual, expected) ? 'ok' : 'invalid';
}

export function signatureHeader(headers: Record<string, string | undefined>): string | undefined {
  return headers['x-webhook-signature'] ??
    headers['x-paylor-signature'] ??
    headers['x-signature'] ??
    headers['x-paylor-webhook-signature'];
}
