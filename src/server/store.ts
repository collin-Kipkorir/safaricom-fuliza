import type { NormalizedStatus } from './paylor.js';

export type PaymentRecord = {
  transactionId: string;
  reference: string;
  amount: number;
  phone: string;
  status: NormalizedStatus;
  mpesaReceipt: string | null;
};

type MaybePromise<T> = T | Promise<T>;

export type PaymentStore = {
  save(record: PaymentRecord): MaybePromise<void>;
  getById(transactionId: string): MaybePromise<PaymentRecord | null>;
  getByReference(reference: string): MaybePromise<PaymentRecord | null>;
  update(
    transactionId: string,
    patch: Partial<Pick<PaymentRecord, 'status' | 'mpesaReceipt'>>,
  ): MaybePromise<PaymentRecord | null>;
};

export function createPaymentStore() {
  const byId = new Map<string, PaymentRecord>();
  const byReference = new Map<string, string>();

  return {
    save(record: PaymentRecord) {
      byId.set(record.transactionId, { ...record });
      byReference.set(record.reference, record.transactionId);
    },
    getById(transactionId: string) {
      const record = byId.get(transactionId);
      return record ? { ...record } : null;
    },
    getByReference(reference: string) {
      const transactionId = byReference.get(reference);
      if (!transactionId) return null;
      const record = byId.get(transactionId);
      return record ? { ...record } : null;
    },
    update(transactionId: string, patch: Partial<Pick<PaymentRecord, 'status' | 'mpesaReceipt'>>) {
      const current = byId.get(transactionId);
      if (!current) return null;
      const next: PaymentRecord = {
        ...current,
        status: patch.status ?? current.status,
        mpesaReceipt: patch.mpesaReceipt ?? current.mpesaReceipt,
      };
      byId.set(transactionId, next);
      return { ...next };
    },
  };
}
