import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const DEFAULT_STK_PUSH_URL = 'https://api.paylorke.com/api/v1/merchants/payments/stk-push';

export type PaylorConfig = {
  apiKey: string;
  channelId?: string;
  callbackUrl?: string;
  stkPushUrl: string;
  webhookSecret: string;
  frontendOrigin: string;
  minAmount: number;
  maxAmount: number;
  nodeEnv: string;
};

/** Load a local .env without overriding variables already set in the process. */
export function applyEnvFile(filePath = resolve(process.cwd(), '.env')): void {
  if (!existsSync(filePath)) return;
  const text = readFileSync(filePath, 'utf8');
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const separator = trimmed.indexOf('=');
    if (separator <= 0) continue;
    const key = trimmed.slice(0, separator).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = trimmed.slice(separator + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function required(name: string, env: NodeJS.ProcessEnv): string | null {
  const value = env[name]?.trim();
  return value ? value : null;
}

export function readPaylorConfig(env: NodeJS.ProcessEnv = process.env): { config: PaylorConfig } | { error: string } {
  const apiKey = required('PAYLOR_API_KEY', env);
  const channelId = required('PAYLOR_CHANNEL_ID', env);
  const callbackUrl = required('PAYLOR_CALLBACK_URL', env);
  const webhookSecret = required('PAYLOR_WEBHOOK_SECRET', env);
  const frontendOrigin = required('FRONTEND_ORIGIN', env);
  const missing = [
    !apiKey && 'PAYLOR_API_KEY',
    !frontendOrigin && 'FRONTEND_ORIGIN',
  ].filter((item): item is string => Boolean(item));

  if (!apiKey || !frontendOrigin) {
    return { error: `Missing payment configuration: ${missing.join(', ')}` };
  }
  if (callbackUrl && !webhookSecret) {
    return { error: 'PAYLOR_WEBHOOK_SECRET is required when PAYLOR_CALLBACK_URL is set.' };
  }

  const minAmount = Number(env.PAYLOR_MIN_AMOUNT ?? 1);
  const maxAmount = Number(env.PAYLOR_MAX_AMOUNT ?? 150_000);
  if (!Number.isFinite(minAmount) || !Number.isFinite(maxAmount) || minAmount <= 0 || maxAmount < minAmount) {
    return { error: 'Amount limits are not configured correctly.' };
  }

  const nodeEnv = env.NODE_ENV ?? 'development';
  let normalizedCallbackUrl: string | undefined;
  if (callbackUrl) {
    let parsedCallback: URL;
    try {
      parsedCallback = new URL(callbackUrl);
    } catch {
      return { error: 'PAYLOR_CALLBACK_URL is not a valid URL.' };
    }
    if (nodeEnv === 'production' && parsedCallback.protocol !== 'https:') {
      return { error: 'PAYLOR_CALLBACK_URL must use HTTPS in production.' };
    }
    if (parsedCallback.protocol !== 'https:' && parsedCallback.protocol !== 'http:') {
      return { error: 'PAYLOR_CALLBACK_URL must be an HTTP(S) URL.' };
    }
    normalizedCallbackUrl = parsedCallback.toString();
  }

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(frontendOrigin);
  } catch {
    return { error: 'FRONTEND_ORIGIN is not a valid URL.' };
  }

  return {
    config: {
      apiKey,
      ...(channelId ? { channelId } : {}),
      ...(normalizedCallbackUrl ? { callbackUrl: normalizedCallbackUrl } : {}),
      stkPushUrl: (env.PAYLOR_STK_PUSH_URL?.trim() || DEFAULT_STK_PUSH_URL).replace(/\/$/, ''),
      webhookSecret: webhookSecret ?? '',
      frontendOrigin: parsedOrigin.origin,
      minAmount,
      maxAmount,
      nodeEnv,
    },
  };
}
