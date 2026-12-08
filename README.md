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
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | Upstash Redis REST credentials used by Vercel functions to share payment records across requests. |

For Vercel deployment:

1. Create an Upstash Redis database and add its REST URL and token as `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`.
2. Add the Paylor API key in Vercel. `PAYLOR_CHANNEL_ID` may be omitted to use the default active channel. If using callbacks, set `PAYLOR_CALLBACK_URL` to `https://your-project.vercel.app/api/paylor/callback`, add the webhook secret, and configure that callback URL with Paylor. Set `FRONTEND_ORIGIN` to the exact deployed origin (scheme and hostname only, no trailing slash or path).
3. Redeploy after setting the environment variables. Set them for each Vercel environment (production, preview, or development) where payments should work.

Vercel serves the payment endpoints as serverless functions: `/api/stk-push`, `/api/transactions/:txId`, `/api/webhook`, and `/api/paylor/callback`. Transactions are stored in Upstash Redis for 30 days. Local `npm run dev` and `npm run preview` use the Vite middleware and an in-memory store.

In production, `PAYLOR_CALLBACK_URL` must be `https`. Payment responses send `Cache-Control: no-store`.

## Scripts

```bash
npm run dev
npm test
npm run build
npm run preview
```
