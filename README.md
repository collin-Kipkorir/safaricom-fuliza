# Limit Options Demo

A sample interface for exploring illustrative limit tiers. Account verification in the browser is a local walkthrough. The processing fee is collected with a Paylor M-Pesa STK Push when the server credentials below are set.

## Paylor setup

For local development, copy `.env.example` to `.env`. For Vercel, add the same settings under **Project Settings → Environment Variables**. Keep all credentials server-only; never use `VITE_` prefixes for secrets.

| Variable | Purpose |
| --- | --- |
| `PAYLOR_API_KEY` | Bearer token for Paylor. Stays on the server. |
| `PAYLOR_CHANNEL_ID` | Optional merchant channel id. If omitted, Paylor uses your default active channel. |
| `PAYLOR_CALLBACK_URL` | Optional callback URL. Set it to a URL Paylor can reach to receive signed notifications; use HTTPS in production. `/api/webhook` accepts the same signed callback. |
| `PAYLOR_STK_PUSH_URL` | Optional. Defaults to `https://api.paylorke.com/api/v1/merchants/payments/stk-push`. |
| `PAYLOR_WEBHOOK_SECRET` | Required when `PAYLOR_CALLBACK_URL` is set. HMAC-SHA256 secret for `X-Webhook-Signature` or `X-Paylor-Signature`. |
| `FRONTEND_ORIGIN` | Browser origin allowed to call the payment routes, for example `http://localhost:5173`. |
| `PAYLOR_MIN_AMOUNT` / `PAYLOR_MAX_AMOUNT` | Optional whole-shilling limits. Defaults are `1` and `150000`. |

For Vercel deployment, add the Paylor API key and `FRONTEND_ORIGIN` in Vercel's environment settings. `PAYLOR_CHANNEL_ID` may be omitted to use the default active channel. Set `FRONTEND_ORIGIN` to the exact deployed origin (scheme and hostname only, no trailing slash or path), then redeploy.

Vercel does not require a separate database for status polling. After STK initiation, the server returns a signed status token that expires after 24 hours. A valid signed token can be renewed for up to seven days after expiry; successful status checks return a fresh token, which the browser keeps in session storage. The STK function uses best-effort in-memory reference deduplication on warm instances, and sends the reference as Paylor's idempotency key. Serverless memory is not shared or durable; use a persistent database for production-grade idempotency and transaction records. If using callbacks, set `PAYLOR_CALLBACK_URL` to `https://your-project.vercel.app/api/paylor/callback`, add the webhook secret, and configure that callback URL with Paylor.

Vercel serves the payment endpoints as serverless functions: `/api/stk-push`, `/api/transactions/:txId`, `/api/webhook`, and `/api/paylor/callback`. Local `npm run dev` and `npm run preview` use the Vite middleware and an in-memory store.

In production, `PAYLOR_CALLBACK_URL` must be `https`. Payment responses send `Cache-Control: no-store`.

## Scripts

```bash
npm run dev
npm test
npm run build
npm run preview
```
