# Security Summary

**Reviewed Files**: 23
**Issues Resolved**: 6

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| PayFast Merchant Verification | `server/billing/payfast.ts` | 287 | The PayFast ITN check accepted notifications if `merchant_id` was omitted or empty (`!data.merchant_id`). | Medium | Fixed | Required `data.merchant_id` to strictly match the configured server `PAYFAST_MERCHANT_ID`. |
| Uploaded File Inline XSS Risk | `server.ts` | 3417, 3531, 3574 | File upload and download routes trusted the browser-supplied `mimeType` when serving `?inline=1` files, allowing HTML or SVG MIME spoofing on permitted extensions. | High | Fixed | Mapped canonical safe MIME types strictly from allowed extensions, forced `attachment` for non-previewable office formats, and added `X-Content-Type-Options: nosniff` plus `Content-Security-Policy: default-src 'none'; sandbox`. |
| Cross-Contractor Firestore Update | `firestore.rules` | 665 | Any project member could update another contractor's `sheRecords` compliance document on the same project. | High | Fixed | Restricted non-admin `sheRecords` updates to records where `existing().authorId == request.auth.uid || existing().contractorId == request.auth.uid`. |
| Master Password Comparison | `server.ts` | 216 | Emergency `MASTER_OWNER_PASSWORD` comparison used standard string equality (`===`). | Low | Fixed | Replaced with constant-time comparison (`constantTimeEquals`). |
| Login Rate-Limit IP Spoofing | `server.ts` | 145 | `getClientIp` trusted the leftmost `X-Forwarded-For` header supplied by the client instead of Express `req.ip` under `trust proxy: 1`. | Medium | Fixed | Updated `getClientIp` to use `req.ip`, preventing header-spoofed rate-limit bypasses. |
| Cloud Restore & Sync Mismatch | `server.ts`, `src/lib/cloudSync.ts`, `src/db/repository.ts` | 2869, 281, 2438 | `/api/cloud/restore` expected a `{ snapshot }` wrapper and omitted `restoredCount`, causing Firestore recovery restores to fail with HTTP 400; company admins also triggered `PERMISSION_DENIED` on platform-admin Firestore collections. | Medium | Fixed | Updated `/api/cloud/restore` to accept both `{ snapshot }` and top-level payloads, return `restoredCount`, validate non-empty string IDs in `mergeTenantCloudBackup`, and check `/admins/{uid}` before platform-admin Firestore sync calls. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Secrets & Environment Variables | `server/billing/payfast.ts`, `src/lib/firebase.ts`, `vite.config.ts` | `PAYFAST_MERCHANT_ID`, `PAYFAST_MERCHANT_KEY`, `PAYFAST_PASSPHRASE`, `SQL_PASSWORD`, and session/encryption keys remain strictly server-side in `process.env`; no secret values or `VITE_*` private keys exist in `src/`. |
| PayFast Checkout & ITN Settlement | `server/billing/payfast.ts`, `server/billing/engine.ts` | Outgoing checkout URLs are MD5-signed server-side; incoming ITN notifications validate signature (`timingSafeEqual`), source IP (`payfast.co.za` DNS/CIDR), merchant ID, exact ZAR cent amount, and PayFast `/eng/query/validate`, with idempotent `webhook_events` + ACID Postgres transactions. |
| Password & Session Security | `server/crypto.ts`, `server.ts` | Passwords use per-user 16-byte salt `scrypt` (`N=16384, r=8, p=1`), HMAC-SHA256 tokens carry short expiry and `jti` revocation tracking, and AES-256-GCM protects stored bank details and gateway recurring tokens. |
| SQL Query Safety | `src/db/repository.ts`, `server/billing/engine.ts` | All PostgreSQL queries use Drizzle ORM parameterized bindings (`eq`, `and`, `sql\`...\``) with zero string interpolation. |
| Client Rendering & Path Safety | `src/`, `server/storageEngine.ts` | No `dangerouslySetInnerHTML`, `eval`, or `innerHTML` sinks exist in `src/`; uploaded files resolve under `UPLOADS_DIR` using UUID disk names and `path.resolve` prefix containment checks. |

### Operational Items Requiring Manual Action
| Area | File / Service | Status | What Needs Action |
|---|---|---|---|
| Persistent Production Secrets | `.env` / Google Secret Manager | Needs Follow-Up | `SESSION_SECRET`, `BANK_ENCRYPTION_KEY`, and `PAYFAST_PASSPHRASE` are currently unset in `.env`. On Cloud Run, unset `SESSION_SECRET` / `BANK_ENCRYPTION_KEY` causes ephemeral per-container secrets that break active sessions and stored encrypted bank/gateway records across restarts. Set strong persistent secrets in Secret Manager before launch and rotate previously shared PayFast credentials if needed. |
| PostgreSQL Triggers & RLS Activation | `src/db/constraints.ts` | Needs Follow-Up | Inspection of the live Cloud SQL database confirmed zero active triggers and RLS disabled on all tables because `SQL_ADMIN_USER` / `SQL_ADMIN_PASSWORD` are unset in `.env`. Run schema initialization once with owner/admin SQL credentials to install the append-only ledger triggers and tenant RLS policies. |
| Ephemeral Container File Uploads | `server/storageEngine.ts` | Needs Follow-Up | `DATA_DIR=./data/uploads` stores SHE PDFs/images on local container disk, which is ephemeral on Cloud Run revisions/restarts; mount persistent storage or move uploads to Google Cloud Storage before scaling. |

## PoC Verification

### PayFast Merchant ID Bypass in ITN Verification

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Merchant Identifier Enforcement |
| Impact | Medium |
| Affected File | `server/billing/payfast.ts:287` |
| Test Scenario | Signed PayFast ITN payload matching amount and signature but omitting `merchant_id` when `PAYFAST_MERCHANT_ID` is configured |

#### How It Was Fixed
Removed the `!data.merchant_id` fallback in `verifyPayfastItn` so that whenever `params.config.merchantId` is configured on the server, the incoming ITN payload must explicitly supply an exact matching `merchant_id`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | PayFast ITN payload without `merchant_id` enters `verifyPayfastItn` | Enters Check 3 after signature and IP checks |
| 2 | `merchantMatch` evaluates `!params.config.merchantId || data.merchant_id === params.config.merchantId` at `server/billing/payfast.ts:288` | Evaluates to `false` because `data.merchant_id` is `undefined` |
| 3 | Function returns `{ ok: false, amountValid: false }` before settlement | **Handled Safely** (verified by automated test in `server/__tests__/billing.test.ts`) |

#### Conclusion
**Fix Verified** - Signed ITN notifications omitting `merchant_id` are rejected before any payment or subscription activation occurs.

### Uploaded File Inline XSS via Spoofed MIME Type

#### Summary
| Field | Value |
|---|---|
| Issue Type | Unrestricted File Content-Type Serving |
| Impact | High |
| Affected File | `server.ts:3406, 3530, 3573` |
| Test Scenario | Upload `payload.txt` containing `<script>alert(1)</script>` with `mimeType: "text/html"` and request `/api/she/file/:storedFileId?inline=1` |

#### How It Was Fixed
Ignored client-provided `mimeType` on both upload and download, mapped each allowed extension strictly to a safe canonical MIME type, restricted `inline` disposition to preview-safe formats, and added `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'; sandbox` response headers.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `POST /api/she/upload` receives `payload.txt` with `mimeType: "text/html"` | Extension `.txt` passes allowlist; `SAFE_MIME_BY_EXT['.txt']` overrides `mimeType` to `text/plain; charset=utf-8` |
| 2 | `GET /api/she/file/:storedFileId?inline=1` or `/api/she/record-file/:recordId?inline=1` serves the stored file | Server ignores `meta.mimeType` and resolves `text/plain; charset=utf-8` from `.txt` extension |
| 3 | Response headers `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'; sandbox` are applied | **Handled Safely** (browser renders plain text in a script-disabled sandbox) |

#### Conclusion
**Fix Verified** - Uploaded compliance documents cannot be served as active HTML or SVG scripts even when an uploader submits a spoofed MIME type.

### Cross-Contractor Firestore `sheRecords` Modification

#### Summary
| Field | Value |
|---|---|
| Issue Type | Overly Broad Subcollection Update Rule |
| Impact | High |
| Affected File | `firestore.rules:665` |
| Test Scenario | Contractor B (assigned member on `projectId`) attempts to `update` Contractor A's document at `/projects/{projectId}/sheRecords/{recordId}` |

#### How It Was Fixed
Added `(existing().authorId == request.auth.uid || existing().contractorId == request.auth.uid)` to the non-admin `allow update` rule on `/projects/{projectId}/sheRecords/{recordId}`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Authenticated Contractor B sends an `update` request for Contractor A's `sheRecord` | Enters `allow update` evaluation in `firestore.rules:653` |
| 2 | `isAdmin()` is `false`; non-admin branch evaluates `(existing().authorId == request.auth.uid || existing().contractorId == request.auth.uid)` at `firestore.rules:668` | Evaluates to `false` for Contractor B |
| 3 | Firestore rules engine denies the write | **Handled Safely** |

#### Conclusion
**Fix Verified** - Contractors on a shared project can no longer alter another contractor's compliance submission records in Firestore.

### Login Rate-Limit Header Spoofing & Non-Constant-Time Owner Check

#### Summary
| Field | Value |
|---|---|
| Issue Type | Client-Controlled Rate-Limit Key & Timing-Sensitive String Comparison |
| Impact | Medium |
| Affected File | `server.ts:144, 214` |
| Test Scenario | Attacker sends repeated `/api/auth/login` requests rotating a forged `X-Forwarded-For: 198.51.100.x` header |

#### How It Was Fixed
Removed direct parsing of the leftmost `X-Forwarded-For` header in `getClientIp` so Express `trust proxy: 1` derives `req.ip` from the verified proxy hop, and switched `verifyUserLoginPassword` to `constantTimeEquals` when comparing `MASTER_OWNER_PASSWORD`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Repeated login requests arrive with spoofed `X-Forwarded-For` values | Request reaches `getClientIp(req)` at `server.ts:144` |
| 2 | `getClientIp` returns `req.ip` resolved via `trust proxy: 1` (`server.ts:979`), ignoring client-forged leading proxy headers | Same caller IP accumulates `authAttempts` toward `MAX_FAILED_AUTH_ATTEMPTS` |
| 3 | After 5 failures, `checkAuthRateLimit` blocks further login attempts for 15 minutes | **Handled Safely** |

#### Conclusion
**Fix Verified** - Attackers cannot reset or evade login lockout counters by injecting forged `X-Forwarded-For` headers.
