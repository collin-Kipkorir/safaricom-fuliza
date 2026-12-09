export const PAYMENT_POLL_INTERVAL_MS = 3000;
export const PAYMENT_POLL_ATTEMPTS = 40;

export type PaymentView = 'awaiting' | 'success' | 'failed' | 'cancelled' | 'timeout' | 'network-error';

export function createPaymentReference(selectedLimit: number, now = Date.now()): string {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  const suffix = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `LB${selectedLimit.toString(36)}-${now.toString(36)}${suffix}`;
}

export function viewForPaylorStatus(status: string): PaymentView | null {
  switch (status) {
    case 'PENDING':
      return 'awaiting';
    case 'COMPLETED':
      return 'success';
    case 'FAILED':
    case 'INSUFFICIENT_FUNDS':
      return 'failed';
    case 'CANCELLED':
    case 'USER_CANCELLED':
      return 'cancelled';
    case 'TIMEOUT':
    case 'EXPIRED':
      return 'timeout';
    default:
      return null;
  }
}

/** Decide the checkout state for one status poll. Success is only COMPLETED. */
export function reducePaymentPoll(input: {
  httpOk: boolean;
  status?: string;
  attempt: number;
  maxAttempts?: number;
}): PaymentView {
  const maxAttempts = input.maxAttempts ?? PAYMENT_POLL_ATTEMPTS;
  if (!input.httpOk || !input.status) return input.attempt >= maxAttempts ? 'network-error' : 'awaiting';
  const view = viewForPaylorStatus(input.status);
  if (!view) return input.attempt >= maxAttempts ? 'network-error' : 'awaiting';
  if (view === 'awaiting' && input.attempt >= maxAttempts) return 'timeout';
  return view;
}
