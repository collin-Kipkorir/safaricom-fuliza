import { Redis } from '@upstash/redis';
import { NORMALIZED_STATUSES } from './paylor';
import type { PaymentRecord, PaymentStore } from './store';

const KEY_PREFIX = 'safaricom-fuliza:payments:v1';
const RECORD_TTL_SECONDS = 30 * 24 * 60 * 60;

type RedisClient = {
  get(key: string): Promise<unknown>;
  set(key: string, value: string, options: { ex: number }): Promise<unknown>;
};

function readRecord(value: unknown): PaymentRecord | null {
  if (value === null) return null;
  if (typeof value !== 'string') throw new Error('Stored payment record has an invalid format.');

  let parsed: unknown;
  try {
    parsed = JSON.parse(value) as unknown;
  } catch {
    throw new Error('Stored payment record is not valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Stored payment record has an invalid shape.');
  }

  const record = parsed as Record<string, unknown>;
  const status = typeof record.status === 'string'
    ? NORMALIZED_STATUSES.find((candidate) => candidate === record.status)
    : undefined;
  if (
    typeof record.transactionId !== 'string' ||
    typeof record.reference !== 'string' ||
    typeof record.amount !== 'number' ||
    !Number.isSafeInteger(record.amount) ||
    record.amount <= 0 ||
    typeof record.phone !== 'string' ||
    !status ||
    (record.mpesaReceipt !== null && typeof record.mpesaReceipt !== 'string')
  ) {
    throw new Error('Stored payment record failed validation.');
  }

  return {
    transactionId: record.transactionId,
    reference: record.reference,
    amount: record.amount,
    phone: record.phone,
    status,
    mpesaReceipt: record.mpesaReceipt,
  };
}

export function createRedisPaymentStore(redis: RedisClient): PaymentStore {
  const transactionKey = (id: string) => `${KEY_PREFIX}:transaction:${id}`;
  const referenceKey = (reference: string) => `${KEY_PREFIX}:reference:${reference}`;
  const getById = async (transactionId: string) => readRecord(await redis.get(transactionKey(transactionId)));

  return {
    async save(record) {
      await redis.set(transactionKey(record.transactionId), JSON.stringify(record), { ex: RECORD_TTL_SECONDS });
      await redis.set(referenceKey(record.reference), record.transactionId, { ex: RECORD_TTL_SECONDS });
    },
    getById,
    async getByReference(reference) {
      const transactionId = await redis.get(referenceKey(reference));
      if (transactionId === null) return null;
      if (typeof transactionId !== 'string') throw new Error('Stored payment reference has an invalid format.');
      const record = await getById(transactionId);
      if (!record) throw new Error('Stored payment reference has no transaction record.');
      return record;
    },
    async update(transactionId, patch) {
      const current = await getById(transactionId);
      if (!current) return null;
      const updated: PaymentRecord = {
        ...current,
        status: patch.status ?? current.status,
        mpesaReceipt: patch.mpesaReceipt ?? current.mpesaReceipt,
      };
      await redis.set(transactionKey(transactionId), JSON.stringify(updated), { ex: RECORD_TTL_SECONDS });
      return updated;
    },
  };
}

export function createUpstashPaymentStore(env: NodeJS.ProcessEnv = process.env): PaymentStore {
  const url = env.UPSTASH_REDIS_REST_URL?.trim();
  const token = env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token) throw new Error('Upstash Redis is not configured.');

  return createRedisPaymentStore(new Redis({ url, token }));
}
