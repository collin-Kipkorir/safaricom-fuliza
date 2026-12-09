import React, { useEffect, useRef, useState } from 'react';
import { normalizeMpesaPhone } from './lib/mpesaPhone';
import { PAYMENT_POLL_ATTEMPTS, PAYMENT_POLL_INTERVAL_MS, createPaymentReference, reducePaymentPoll, type PaymentView } from './lib/paymentFlow';

const safaricomLogo = new URL('./assets/green-connect-mark.svg', import.meta.url).href;

type ScreenStep = 'landing' | 'verifying' | 'limits' | 'confirmation';

interface LimitTier {
  id: string;
  limit: number;
  fee: number;
  badge?: 'Popular' | 'Max Boost';
}

interface VerificationSession {
  formattedPhone: string;
  nationalId: string;
  selectedTier: LimitTier;
}

const LIMIT_TIERS: LimitTier[] = [
  { id: 'tier-2500', limit: 2500, fee: 1 },
  { id: 'tier-5k', limit: 5000, fee: 150 },
  { id: 'tier-10k', limit: 10000, fee: 250, badge: 'Popular' },
  { id: 'tier-25k', limit: 25000, fee: 350 },
  { id: 'tier-30k', limit: 30000, fee: 450 },
  { id: 'tier-50k', limit: 50000, fee: 1000, badge: 'Max Boost' },
];

const DEFAULT_TIER = LIMIT_TIERS[2];

function formatKes(amount: number) {
  return amount.toLocaleString('en-KE');
}

function normalizeKenyanPhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  let nationalDigits = '';

  if (digits.length === 10 && (digits.startsWith('07') || digits.startsWith('01'))) {
    nationalDigits = digits.slice(1);
  } else if (digits.length === 12 && (digits.startsWith('2547') || digits.startsWith('2541'))) {
    nationalDigits = digits.slice(3);
  } else if (digits.length === 9 && (digits.startsWith('7') || digits.startsWith('1'))) {
    nationalDigits = digits;
  } else {
    return null;
  }

  return `+254 ${nationalDigits.slice(0, 3)} ${nationalDigits.slice(3, 6)} ${nationalDigits.slice(6, 9)}`;
}

function isValidKenyanId(raw: string) {
  return /^\d{7,8}$/.test(raw.trim());
}

const SafaricomLogo = () => (
  <span className="inline-flex items-center gap-1.5 rounded-lg bg-white px-2.5 py-1 shadow-sm">
    <img className="h-4 w-auto sm:h-5" src={safaricomLogo} alt="Safaricom" />
  </span>
);

const Header: React.FC<{ step: ScreenStep; onBack: () => void }> = ({ step, onBack }) => (
  <header className="fixed inset-x-0 top-0 z-50 flex h-16 w-full items-center justify-between border-b-2 border-[#E2231A]/70 bg-gradient-to-r from-[#43B02A] to-[#2E8B57] px-4 text-white shadow-sm sm:px-6 lg:h-20 lg:px-10">
    <div className="flex min-w-0 items-center gap-2.5 lg:gap-4">
      {step === 'limits' && (
        <button type="button" onClick={onBack} aria-label="Back to details" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition hover:bg-white/15">
          <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.4" d="M15 19l-7-7 7-7" /></svg>
        </button>
      )}
      <div className="flex min-w-0 items-center gap-2.5">
        <SafaricomLogo />
        <div className="flex min-w-0 flex-col leading-none">
          <span className="truncate text-sm font-bold tracking-tight sm:text-base lg:text-lg">Limit Booster</span>
          <span className="mt-0.5 truncate text-[10px] font-medium uppercase tracking-wider text-[#EDF8EB] sm:text-[11px]">Fuliza • M-Shwari</span>
        </div>
      </div>
    </div>
    <span className="shrink-0 rounded-lg border border-white/25 bg-white/15 px-2.5 py-1 text-[10px] font-bold tracking-wide sm:text-xs">KE</span>
  </header>
);

const WalletIllustration = () => (
  <svg className="h-24 w-28 shrink-0" viewBox="0 0 112 96" fill="none" aria-label="Wallet and limit growth illustration">
    <circle cx="74" cy="28" r="20" fill="#D8EFD1" />
    <path d="M25 44C25 38.477 29.477 34 35 34H78C83.523 34 88 38.477 88 44V74C88 79.523 83.523 84 78 84H35C29.477 84 25 79.523 25 74V44Z" fill="#43B02A" />
    <path d="M25 50H88V72H25V50Z" fill="#359420" />
    <rect x="61" y="57" width="27" height="16" rx="5" fill="#fff" stroke="#B8E4AE" strokeWidth="2" />
    <circle cx="72" cy="65" r="3" fill="#43B02A" />
    <path d="M18 48L32 38M18 48L29 51" stroke="#43B02A" strokeWidth="3" strokeLinecap="round" />
    <path d="M88 31L96 23M96 23H87M96 23V32" stroke="#2E8B57" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const Landing: React.FC<{
  phone: string;
  id: string;
  setPhone: (value: string) => void;
  setId: (value: string) => void;
  onSubmit: (phone: string, id: string) => void;
}> = ({ phone, id, setPhone, setId, onSubmit }) => {
  const [error, setError] = useState<string | null>(null);
  const phoneRef = useRef<HTMLInputElement>(null);
  const idRef = useRef<HTMLInputElement>(null);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const formatted = normalizeKenyanPhone(phone);
    if (!formatted) {
      setError('Please enter a valid Safaricom number (e.g., 0712 345 678 or 254712345678).');
      phoneRef.current?.focus();
      return;
    }
    if (!isValidKenyanId(id)) {
      setError('Please enter a valid 7 or 8-digit Kenyan National ID number.');
      idRef.current?.focus();
      return;
    }
    setError(null);
    onSubmit(formatted, id.trim());
  };

  return (
    <section className="flex flex-1 flex-col lg:grid lg:grid-cols-[0.95fr_1.05fr] lg:bg-slate-50">
      <div className="border-b border-[#B8E4AE]/50 bg-[#EDF8EB] px-4 pb-12 pt-5 sm:px-7 sm:pb-14 lg:flex lg:flex-col lg:justify-center lg:border-b-0 lg:border-r lg:px-10 lg:py-12">
        <div className="flex items-center justify-between gap-3">
          <div className="max-w-md lg:max-w-lg">
            <span className="mb-2 inline-block rounded-full border border-[#B8E4AE] bg-white px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[#2E8B57] sm:text-xs">Safaricom Credit Services</span>
            <h1 className="text-xl font-extrabold leading-tight tracking-tight text-slate-900 sm:text-2xl lg:text-4xl">Boost Your Fuliza &amp; M-Shwari Limits Instantly!</h1>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600 sm:text-sm lg:mt-4 lg:text-base">Verify your Safaricom line and National ID number to check eligibility and request a higher credit limit tier.</p>
          </div>
          <div className="lg:mt-8 lg:self-start"><WalletIllustration /></div>
        </div>
      </div>

      <div className="-mt-8 flex flex-1 flex-col justify-between px-4 pb-6 sm:-mt-9 sm:px-7 sm:pb-8 lg:mt-0 lg:justify-center lg:gap-8 lg:px-10 lg:py-10">
        <div className="rounded-2xl border border-slate-100 bg-white p-4 shadow-lg sm:p-6 lg:border-slate-200 lg:p-8 lg:shadow-xl">
          <h2 className="mb-4 text-center text-base font-bold text-slate-900 sm:text-lg">Increase My Limit</h2>
          {error && <div role="alert" className="mb-4 rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-medium text-red-700">{error}</div>}
          <form onSubmit={submit} noValidate className="space-y-4">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label htmlFor="phone-input" className="mb-1.5 block text-xs font-semibold text-slate-700">Safaricom Phone Number</label>
                <input ref={phoneRef} id="phone-input" type="tel" inputMode="tel" value={phone} onChange={(e) => { setError(null); setPhone(e.target.value); }} placeholder="+254 7XX XXX XXX or 07XX..." className="w-full rounded-xl border border-slate-300 px-3.5 py-3 text-sm font-medium text-slate-900 focus:border-[#43B02A] focus:outline-none focus:ring-2 focus:ring-[#43B02A]/20" />
              </div>
              <div>
                <label htmlFor="id-input" className="mb-1.5 block text-xs font-semibold text-slate-700">National ID Number</label>
                <input ref={idRef} id="id-input" type="text" inputMode="numeric" maxLength={8} value={id} onChange={(e) => { setError(null); setId(e.target.value.replace(/\D/g, '').slice(0, 8)); }} placeholder="Enter 7 or 8-digit ID Number" className="w-full rounded-xl border border-slate-300 px-3.5 py-3 text-sm font-medium text-slate-900 focus:border-[#43B02A] focus:outline-none focus:ring-2 focus:ring-[#43B02A]/20" />
              </div>
            </div>
            <button type="submit" className="w-full rounded-xl bg-[#43B02A] px-5 py-3.5 text-sm font-bold text-white shadow-md transition hover:bg-[#359420] sm:text-base">Increase My Limit Now</button>
          </form>
        </div>

        <div className="mt-6 lg:mt-0">
          <h3 className="mb-3.5 text-center text-xs font-bold text-slate-900 sm:text-sm">How It Works</h3>
          <div className="grid grid-cols-3 gap-2.5 text-center sm:gap-4">
            {['1. Enter Phone & ID', '2. Instant Verification', '3. Higher Limit Unlocked'].map((label) => (
              <div key={label} className="rounded-xl border border-slate-100 bg-slate-50 p-2.5 sm:p-3"><span className="text-[11px] font-semibold text-slate-800 sm:text-xs">{label}</span></div>
            ))}
          </div>
          <p className="mt-5 px-2 text-center text-[10px] leading-relaxed text-slate-400 sm:text-[11px]">*Standard terms and conditions apply. No personal data is permanently stored in this interface. Limit boost requests are subject to credit scoring and M-Pesa history.</p>
        </div>
      </div>
    </section>
  );
};

const Verifying: React.FC<{ phone: string; id: string; onComplete: () => void }> = ({ phone, id, onComplete }) => {
  const [activeStep, setActiveStep] = useState(1);
  const [progress, setProgress] = useState(15);

  useEffect(() => {
    const timers = [
      window.setTimeout(() => { setActiveStep(2); setProgress(45); }, 750),
      window.setTimeout(() => { setActiveStep(3); setProgress(75); }, 1550),
      window.setTimeout(() => { setActiveStep(4); setProgress(95); }, 2300),
      window.setTimeout(() => setProgress(100), 2700),
      window.setTimeout(onComplete, 6000),
    ];
    return () => timers.forEach(window.clearTimeout);
  }, [onComplete]);

  const steps = [
    'Connecting to Safaricom M-PESA & National ID registry...',
    `Verifying National ID (${id}) against phone number (${phone})...`,
    'Checking Fuliza & M-Shwari credit eligibility score...',
    'Eligibility confirmed! Unlocking available limit tiers...',
  ];

  return (
    <section className="flex flex-1 flex-col justify-between px-4 py-8 sm:px-7">
      <div>
        <div className="mb-6 text-center">
          <div className="mx-auto mb-4 h-14 w-14 animate-spin rounded-full border-4 border-[#EDF8EB] border-t-[#43B02A]" />
          <h2 className="text-lg font-extrabold text-slate-900 sm:text-xl">Verifying Account Details</h2>
          <p className="mt-1 text-xs text-slate-500 sm:text-sm">Checking records against Safaricom M-PESA &amp; credit eligibility...</p>
        </div>
        <div className="mb-6 h-2.5 w-full overflow-hidden rounded-full bg-slate-100"><div className="h-2.5 rounded-full bg-gradient-to-r from-[#43B02A] to-[#2E8B57] transition-all duration-500" style={{ width: `${progress}%` }} /></div>
        <div className="space-y-3 rounded-2xl border border-[#B8E4AE] bg-[#F4FBF3] p-4 text-xs sm:text-sm">
          {steps.map((label, index) => {
            const stepNumber = index + 1;
            const done = stepNumber < activeStep || (stepNumber === 4 && progress === 100);
            return <div key={label} className={`font-medium ${done ? 'text-[#2E8B57]' : activeStep === stepNumber ? 'text-slate-900' : 'text-slate-400'}`}>{done ? '✓ ' : '• '}{label}</div>;
          })}
        </div>
      </div>
    </section>
  );
};

const LimitSelection: React.FC<{
  phone: string;
  selectedTier: LimitTier;
  onSelect: (tier: LimitTier) => void;
  onProceed: () => void;
}> = ({ phone, selectedTier, onSelect, onProceed }) => (
  <section className="flex min-h-0 flex-1 flex-col overflow-hidden px-4 pb-3 pt-3 sm:px-7 sm:pb-8 sm:pt-5 lg:px-10 lg:py-8">
    <div className="min-h-0 flex-1 lg:flex lg:flex-col lg:justify-center">
      <div className="mb-3 inline-flex items-center rounded-full border border-[#B8E4AE] bg-[#EDF8EB] px-3 py-1 text-xs font-bold text-[#2E8B57]">Number: {phone}</div>
      <h2 className="mb-1 text-lg font-extrabold text-slate-900 sm:text-xl lg:text-2xl">Select  a Limit</h2>
      <p className="mb-3 text-xs text-slate-500 sm:mb-4 sm:text-sm">Compare limits and fees.</p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 sm:gap-3 lg:grid-cols-3">
        {LIMIT_TIERS.map((tier, index) => {
          const isSelected = selectedTier.id === tier.id;
          const lastOdd = LIMIT_TIERS.length % 2 === 1 && index === LIMIT_TIERS.length - 1;
          return (
            <button key={tier.id} type="button" aria-pressed={isSelected} onClick={() => onSelect(tier)} className={`flex w-full items-center justify-between rounded-2xl p-2.5 text-left transition sm:p-4 ${lastOdd ? 'sm:col-span-2 lg:col-span-1' : ''} ${isSelected ? 'border-2 border-[#43B02A] bg-[#EDF8EB]/85' : 'border border-slate-200 bg-white hover:border-[#B8E4AE]'} lg:min-h-28 lg:flex-col lg:items-start lg:justify-center lg:gap-3 lg:p-5 lg:shadow-sm lg:hover:-translate-y-0.5 lg:hover:shadow-md`}>
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-extrabold text-slate-900 sm:text-base">KSh {formatKes(tier.limit)} Limit</span>
                  {tier.badge && <span className="rounded-full border border-[#B8E4AE] bg-white px-2 py-0.5 text-[10px] font-bold text-[#2E8B57]">{tier.badge}</span>}
                  <span aria-hidden="true" className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-xs font-extrabold ${isSelected ? 'border-[#359420] bg-[#43B02A] text-white' : 'border-slate-300 bg-white text-transparent'}`}>{isSelected ? '✓' : ''}</span>
                </div>
                <div className="mt-0.5 text-[10px] text-slate-500 sm:text-xs">Fuliza &amp; M-Shwari Boost</div>
              </div>
              <span className="text-[11px] font-bold text-[#2E8B57] sm:text-sm">Fee: KSh {formatKes(tier.fee)}</span>
            </button>
          );
        })}
      </div>
    </div>
    <div className="mt-2 shrink-0 border-t border-slate-100 bg-white pt-2 sm:mt-5 sm:pt-5 lg:mx-auto lg:w-full lg:max-w-4xl">
      <button type="button" onClick={onProceed} className="w-full rounded-xl bg-[#43B02A] px-5 py-3.5 text-sm font-bold text-white shadow-md transition hover:bg-[#359420] sm:text-base lg:py-4 lg:text-lg">Continue to Payment</button>
    </div>
  </section>
);

type CheckoutPhase = 'confirm' | 'submitting' | PaymentView;

const PENDING_PAYMENT_KEY = 'limit-booster.pending-payment';

type PendingPayment = {
  transactionId: string;
  statusToken: string;
};

function readPendingPayment(): PendingPayment | null {
  try {
    const raw = window.sessionStorage.getItem(PENDING_PAYMENT_KEY);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>;
      if (typeof record.transactionId === 'string' && typeof record.statusToken === 'string') {
        return { transactionId: record.transactionId, statusToken: record.statusToken };
      }
    }
    window.sessionStorage.removeItem(PENDING_PAYMENT_KEY);
  } catch (error) {
    console.error('Could not read the pending payment from this browser session.', error);
  }
  return null;
}

function savePendingPayment(payment: PendingPayment): void {
  try {
    window.sessionStorage.setItem(PENDING_PAYMENT_KEY, JSON.stringify(payment));
  } catch (error) {
    console.error('Could not save the pending payment to this browser session.', error);
  }
}

function clearPendingPayment(): void {
  try {
    window.sessionStorage.removeItem(PENDING_PAYMENT_KEY);
  } catch (error) {
    console.error('Could not clear the pending payment from this browser session.', error);
  }
}

const StkModal: React.FC<{ open: boolean; fee: number; limit: number; phone: string; onClose: () => void; onSuccess: () => void }> = ({ open, fee, limit, phone, onClose, onSuccess }) => {
  const [phase, setPhase] = useState<CheckoutPhase>('confirm');
  const [txId, setTxId] = useState<string | null>(null);
  const [statusToken, setStatusToken] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<string | null>(null);
  const [detail, setDetail] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const pending = readPendingPayment();
    setPhase(pending ? 'awaiting' : 'confirm');
    setTxId(pending?.transactionId ?? null);
    setStatusToken(pending?.statusToken ?? null);
    setReceipt(null);
    setDetail(null);
  }, [open]);

  useEffect(() => {
    if (!open || phase !== 'awaiting' || !txId || !statusToken) return;
    let stopped = false;
    let inFlight = false;
    let attempts = 0;
    const controller = new AbortController();

    const poll = async () => {
      if (stopped || inFlight) return;
      attempts += 1;
      if (attempts > PAYMENT_POLL_ATTEMPTS) {
        setPhase('timeout');
        return;
      }
      inFlight = true;
      try {
        const response = await fetch(`/api/transactions/${encodeURIComponent(txId)}`, {
          cache: 'no-store',
          signal: controller.signal,
          headers: {
            Authorization: `Bearer ${statusToken}`,
            'X-Payment-Status-Token': statusToken,
          },
        });
        const data = await response.json().catch(() => null) as {
          status?: string;
          statusToken?: string;
          mpesaReceipt?: string | null;
          error?: string;
          providerStatus?: number;
          providerMessage?: string;
          retryable?: boolean;
        } | null;
        if (stopped) return;
        if (!response.ok) {
          const providerDetails = typeof data?.providerStatus === 'number'
            ? ` Paylor HTTP ${data.providerStatus}${typeof data.providerMessage === 'string' ? `: ${data.providerMessage}` : '.'}`
            : '';
          setDetail(`${typeof data?.error === 'string' ? data.error : `Status check failed (HTTP ${response.status}).`}${providerDetails}`);
        } else if (typeof data?.status !== 'string') {
          setDetail('The payment status response did not include a transaction status.');
        } else if (!['PENDING', 'COMPLETED', 'FAILED', 'CANCELLED', 'USER_CANCELLED', 'TIMEOUT', 'EXPIRED', 'INSUFFICIENT_FUNDS'].includes(data.status)) {
          setDetail(`The payment provider returned an unrecognized status: ${data.status.slice(0, 60)}.`);
        } else {
          setDetail(null);
        }
        const retryable = response.ok ||
          data?.retryable === true ||
          (data?.retryable === undefined && (response.status >= 500 || response.status === 429));
        if (!retryable) {
          setPhase('network-error');
          return;
        }
        const next = reducePaymentPoll({
          httpOk: true,
          status: typeof data?.status === 'string' ? data.status : undefined,
          attempt: attempts,
        });
        if (typeof data?.mpesaReceipt === 'string') setReceipt(data.mpesaReceipt);
        if (typeof data?.statusToken === 'string' && data.statusToken) {
          savePendingPayment({ transactionId: txId, statusToken: data.statusToken });
        }
        if (next === 'failed' && data?.status === 'INSUFFICIENT_FUNDS') {
          setDetail('The M-Pesa balance was not enough to complete this payment.');
        }
        if (next !== 'awaiting') {
          if (next === 'timeout' && data?.status === 'PENDING') {
            setDetail('No final payment status was received within the polling limit. Retry the status check to continue.');
          }
          if (next === 'success' || next === 'failed' || next === 'cancelled') clearPendingPayment();
          setPhase(next);
        }
      } catch {
        if (!stopped) {
          setDetail('Unable to reach the payment status endpoint.');
          const next = reducePaymentPoll({ httpOk: false, attempt: attempts });
          if (next !== 'awaiting') setPhase(next);
        }
      } finally {
        inFlight = false;
      }
    };

    const timer = window.setInterval(() => { void poll(); }, PAYMENT_POLL_INTERVAL_MS);
    void poll();
    return () => {
      stopped = true;
      window.clearInterval(timer);
      controller.abort();
    };
  }, [open, phase, txId, statusToken]);

  if (!open) return null;

  const send = async () => {
    const msisdn = normalizeMpesaPhone(phone);
    if (!msisdn) {
      setDetail('Enter a Safaricom number such as 07XXXXXXXX before paying.');
      setPhase('failed');
      return;
    }
    const reference = createPaymentReference(limit);
    setPhase('submitting');
    setDetail(null);
    try {
      const response = await fetch('/api/stk-push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({ phone: msisdn, amount: fee, reference }),
      });
      const data = await response.json().catch(() => null) as {
        transactionId?: string;
        statusToken?: string;
        error?: string;
      } | null;
      if (
        !response.ok ||
        typeof data?.transactionId !== 'string' ||
        !data.transactionId ||
        typeof data.statusToken !== 'string' ||
        !data.statusToken
      ) {
        setDetail(typeof data?.error === 'string' ? data.error : 'M-Pesa could not start this payment.');
        setPhase('failed');
        return;
      }
      setStatusToken(data.statusToken);
      savePendingPayment({ transactionId: data.transactionId, statusToken: data.statusToken });
      setTxId(data.transactionId);
      setPhase('awaiting');
    } catch {
      setPhase('network-error');
    }
  };

  const statusCopy: Record<Exclude<CheckoutPhase, 'confirm' | 'submitting' | 'awaiting'>, string> = {
    success: receipt ? `M-Pesa confirmed this payment. Receipt ${receipt}.` : 'M-Pesa confirmed this payment.',
    failed: detail ?? 'M-Pesa did not complete this payment.',
    cancelled: 'The M-Pesa prompt was cancelled.',
    timeout: detail ?? 'The M-Pesa prompt timed out before it was approved.',
    'network-error': detail
      ? `${detail} This payment has not been marked successful.`
      : 'The payment status could not be checked. This payment has not been marked successful.',
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-slate-950/75 p-4 backdrop-blur-[2px]" role="presentation">
      <div role="dialog" aria-modal="true" aria-labelledby="stk-push-title" className="w-full max-w-xs overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl sm:max-w-sm">
        <div className="px-5 pb-4 pt-5 text-center">
          <div id="stk-push-title" className="mb-2 text-xs font-extrabold uppercase tracking-widest text-[#2E8B57]">STK Push</div>
          <p className="mb-4 text-xs leading-relaxed text-slate-800 sm:text-sm">Amount: <strong>KSh {formatKes(fee)}</strong></p>
          {phase === 'confirm' && <p className="rounded-xl bg-[#F4FBF3] p-3 text-xs leading-relaxed text-slate-700">Confirm to receive an M-Pesa prompt on {phone}. Enter your M-Pesa PIN on your phone to approve it.</p>}
          {(phase === 'submitting' || phase === 'awaiting') && (
            <div className="flex flex-col items-center justify-center py-3">
              <div className="mb-2 h-8 w-8 animate-spin rounded-full border-4 border-[#EDF8EB] border-t-[#43B02A]" />
              <p className="text-xs font-semibold text-[#2E8B57]">{phase === 'awaiting' ? 'Checking payment status' : 'Sending M-Pesa prompt...'}</p>
              {phase === 'awaiting' && (
                <p role="status" className="mt-2 text-xs leading-relaxed text-slate-600">
                  {detail ?? 'Waiting for Paylor to confirm the transaction.'}
                </p>
              )}
            </div>
          )}
          {phase !== 'confirm' && phase !== 'submitting' && phase !== 'awaiting' && (
            <p role="status" className="rounded-xl bg-[#F4FBF3] p-3 text-xs leading-relaxed text-slate-700">{statusCopy[phase]}</p>
          )}
        </div>
        {phase === 'confirm' && (
          <div className="grid grid-cols-2 divide-x divide-slate-200 border-t border-slate-200 bg-slate-50/70">
            <button type="button" onClick={onClose} className="py-3 text-sm font-semibold text-blue-600 hover:bg-slate-100">Cancel</button>
            <button type="button" onClick={() => { void send(); }} className="py-3 text-sm font-bold text-[#2E8B57] hover:bg-[#EDF8EB]">Confirm</button>
          </div>
        )}
        {phase === 'success' && (
          <div className="border-t border-slate-200 bg-slate-50/70">
            <button type="button" onClick={onSuccess} className="w-full py-3 text-sm font-bold text-[#2E8B57] hover:bg-[#EDF8EB]">Continue</button>
          </div>
        )}
        {(phase === 'failed' || phase === 'cancelled' || phase === 'timeout' || phase === 'network-error') && (
          <div className="border-t border-slate-200 bg-slate-50/70">
            {(phase === 'timeout' || phase === 'network-error') && txId && statusToken && (
              <button
                type="button"
                onClick={() => { setDetail(null); setPhase('awaiting'); }}
                className="w-full border-b border-slate-200 py-3 text-sm font-bold text-[#2E8B57] hover:bg-[#EDF8EB]"
              >
                Retry payment status check
              </button>
            )}
            <button type="button" onClick={onClose} className="w-full py-3 text-sm font-semibold text-blue-600 hover:bg-slate-100">Close</button>
          </div>
        )}
      </div>
    </div>
  );
};

const Confirmation: React.FC<{ session: VerificationSession; onDone: () => void }> = ({ session, onDone }) => (
  <section className="flex flex-1 flex-col justify-between px-4 pb-6 pt-7 sm:px-7 sm:pb-8">
    <div className="flex flex-col items-center text-center">
      <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-[#43B02A] text-2xl font-bold text-white shadow-md">✓</div>
      <h2 className="mb-2 text-xl font-extrabold text-slate-900 sm:text-2xl">Request Submitted Successfully!</h2>
      <p className="mb-5 max-w-sm text-xs leading-relaxed text-slate-600 sm:text-sm">Please wait 24 to 48 hours for your details to be updated. You will receive an SMS message upon successful update to access your new Fuliza & M-Shwari limit in your account.</p>
      <div className="w-full max-w-md space-y-3 rounded-2xl border border-[#B8E4AE] bg-[#F4FBF3] p-4 text-left sm:p-5">
        <SummaryRow label="Phone Number:" value={session.formattedPhone} />
        <SummaryRow label="Requested Limit:" value={`KSh ${formatKes(session.selectedTier.limit)}`} />
        <div className="flex items-start justify-between border-b border-[#B8E4AE]/40 pb-2.5 text-xs sm:text-sm">
          <span className="font-medium text-slate-500">Processing Fee Paid:</span>
          <div className="text-right"><span className="block font-bold text-slate-900">KSh {formatKes(session.selectedTier.fee)}</span><span className="text-[11px] text-slate-500">(Paid)</span></div>
        </div>
        <div className="flex items-center justify-between pt-0.5 text-xs sm:text-sm">
          <span className="font-medium text-slate-500">Status:</span>
          <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-[11px] font-semibold text-emerald-800">Processing (24–48 hrs</span>
        </div>
      </div>
    </div>
    <div className="mx-auto mt-5 w-full max-w-md pt-5">
      <button type="button" onClick={onDone} className="w-full rounded-xl bg-[#43B02A] px-5 py-3.5 text-sm font-bold text-white shadow-md transition hover:bg-[#359420] sm:text-base">Done</button>
    </div>
  </section>
);

const SummaryRow: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div className="flex items-center justify-between border-b border-[#B8E4AE]/40 pb-2.5 text-xs sm:text-sm">
    <span className="font-medium text-slate-500">{label}</span>
    <span className="font-bold text-slate-900">{value}</span>
  </div>
);

export default function App() {
  const [step, setStep] = useState<ScreenStep>('landing');
  const [phone, setPhone] = useState('');
  const [id, setId] = useState('');
  const [session, setSession] = useState<VerificationSession>({ formattedPhone: '', nationalId: '', selectedTier: DEFAULT_TIER });
  const [stkOpen, setStkOpen] = useState(false);

  const reset = () => {
    setStkOpen(false);
    setPhone('');
    setId('');
    setSession({ formattedPhone: '', nationalId: '', selectedTier: DEFAULT_TIER });
    setStep('landing');
  };

  return (
    <div className="min-h-screen w-full bg-white pt-16 lg:pt-20">
        <Header step={step} onBack={() => setStep('landing')} />
      <div className="flex min-h-[calc(100dvh-4rem)] w-full flex-col overflow-hidden bg-white lg:min-h-[calc(100dvh-5rem)]">
        {step === 'landing' && <Landing phone={phone} id={id} setPhone={setPhone} setId={setId} onSubmit={(formattedPhone, nationalId) => { setSession((prev) => ({ ...prev, formattedPhone, nationalId })); setStep('verifying'); }} />}
        {step === 'verifying' && <Verifying phone={session.formattedPhone} id={session.nationalId} onComplete={() => setStep('limits')} />}
        {step === 'limits' && <LimitSelection phone={session.formattedPhone} selectedTier={session.selectedTier} onSelect={(tier) => setSession((prev) => ({ ...prev, selectedTier: tier }))} onProceed={() => setStkOpen(true)} />}
        {step === 'confirmation' && <Confirmation session={session} onDone={reset} />}
      </div>
      <StkModal open={stkOpen} fee={session.selectedTier.fee} limit={session.selectedTier.limit} phone={session.formattedPhone} onClose={() => setStkOpen(false)} onSuccess={() => { setStkOpen(false); setStep('confirmation'); }} />
    </div>
  );
}
