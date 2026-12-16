# JoDe Backend Worker (Phase 2 — Secure Session & Device API)

Zero-cost (`₹0`) Cloudflare Worker backend API for JoDe (`Option A2`: Firebase Spark Auth/Firestore + Cloudflare Workers Free + FCM HTTP v1).

## Free-Plan Compatibility Checklist
- **Workers Free Tier:** `100,000 requests/day`, `10 ms` active CPU per invocation (`fetch()` network I/O wait does not count against CPU).
- **Zero Heavy Dependencies:** Native Web Crypto (`crypto.subtle`) verifies Firebase ID tokens and signs Google OAuth 2.0 `RS256` service-account assertions (`datastore` + `firebase.messaging` scopes). Batch reads use Firestore REST `:batchGet` (1 subrequest) and atomic writes use `:commit` with `updateTime` / `exists` preconditions and `REQUEST_TIME` server timestamps.
- **No Paid Bindings:** [wrangler.jsonc](./wrangler.jsonc) uses no Durable Objects, paid KV/Queues, or custom CPU limits.

## Phase 1 & Phase 2 Endpoints
- `GET /health` — Public readiness check (`{ ok, service, phase, firebaseProjectId, fcmCredentialsConfigured, timestamp }`).
- `GET /v1/auth/me` — Authenticated caller identity from verified Firebase ID token `sub`.
- `POST /v1/auth/verify` — Authenticated identity echo proving body UID spoofing is ignored.
- `POST /v1/sessions` — Sender creates a remote Continuous Wave session (`1..8` unique accepted friends, backend `userPreferences` privacy enforcement, `senderIdentityVisible` masking, conflict check).
- `POST /v1/sessions/:sessionId/activate` — Receiver-only activation of their own UID in `activeReceiverUids`.
- `PATCH /v1/sessions/:sessionId/rhythm` — Sender-only validated rhythm/intensity update.
- `POST /v1/sessions/:sessionId/stop` — Participant idempotent session stop (safe against repeated stops and `120s` timeout expiry).
- `POST /v1/devices/register` — Registers caller's device FCM token with cross-account `fcmTokenClaims` ownership protection.
- `GET /v1/devices` — Returns only caller's sanitized device metadata (never raw `fcmToken` or other users' devices).
- `DELETE /v1/devices/:deviceId` — Unregisters caller's device and frees its token claim cleanly on logout.

## Proposed Firestore Rules (Do Not Publish Yet)
- See [proposed-firestore-phase2.rules](./proposed-firestore-phase2.rules) for the Phase 2 additions (`users/{uid}/devices/{deviceId}`, backend-locked `fcmTokenClaims/{tokenHash}`, and owner-private `userPreferences/{uid}`). Live [firestore.rules](../firestore.rules) remains untouched.

## Local Setup & Testing Instructions
1. `cd d:\JoDe\workers && npm install`
2. Run all automated Worker tests (offline-safe, Node 24+):
   ```powershell
   npm test
   ```
3. Dry-run Wrangler bundle check:
   ```powershell
   npx wrangler deploy --dry-run
   ```
4. Never commit `.dev.vars` or service-account private keys, and do not deploy until explicitly approved for Phase 3/deployment.
