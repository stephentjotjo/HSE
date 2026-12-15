# THOR_ISO ESH Compliance — Production Cloud SQL & PayFast Deployment Guide

**Target GCP Project:** `refined-yarn-pbvhw`  
**Primary Region:** `europe-west2` (London)  
**Cloud SQL Instance:** `ai-studio-b0473b7e` (`refined-yarn-pbvhw:europe-west2:ai-studio-b0473b7e`)  
**Engine:** PostgreSQL (Multi-Tenant ACID + RLS + Immutable Double-Entry Ledger)  
**Primary Payment Gateway:** PayFast (South Africa) Hosted Checkout + Ad-Hoc Tokenization + ITN Webhooks (`ZAR`, 15% VAT inclusive)

---

## 1. Architecture Summary

1. **Application Server (`server.ts` / Cloud Run on port `3000`)**
   - Serves the built Vite React 19 SPA (`dist/`) and REST API (`0.0.0.0:3000`).
   - Uses `pg.Pool` (`max: 10`, `connectionTimeoutMillis: 15000`) via Drizzle ORM (`src/db/index.ts`).
   - Enforces tenant isolation on every tenant transaction using `withTenantTransaction` (`SELECT set_config('app.current_company_id', ..., true)`).
   - Never uses embedded SQLite in production.

2. **Database Schema & Financial Integrity (`src/db/schema.ts`, `src/db/constraints.ts`)**
   - **29 PostgreSQL tables**: Core SHE operations (`companies`, `users`, `projects`, `she_templates`, `she_allocations`, `she_records`, `stored_files`, `incidents`, `capas`, `work_hours_logs`, `tasks`, `training_stats`, `activities`, `announcements`, `system_settings`, `deleted_audit_ids`) and Commercial Billing (`subscription_plans`, `customers`, `subscriptions`, `invoices`, `payment_transactions`, `payment_attempts`, `webhook_events`, `subscription_history`, `ledger_entries`, `pending_checkouts`, `owner_bank_accounts`, `payout_transfers`, `schema_migrations_log`).
   - **Immutability Triggers**: `trg_ledger_entries_immutable`, `trg_subscription_history_immutable`, `trg_payment_transactions_immutable`, and `trg_invoices_immutable` block silent updates or deletions of finalized financial records (`SQLSTATE 42501`).
   - **Row-Level Security (RLS)**: Enabled across 16 tenant-scoped tables enforcing `company_id = current_setting('app.current_company_id', true)`.

3. **PayFast South Africa Commercial Billing (`server/billing/`)**
   - **Plans (15% SA VAT inclusive)**:
     - `BASIC`: R250/mo or R2,500/yr (1–5 sites)
     - `STANDARD`: R750/mo or R7,500/yr (1–15 sites)
     - `UNLIMITED`: R1,500/mo or R15,000/yr (Unlimited sites)
     - `CONTRACTOR_PRO`: R149/mo or R1,490/yr (1–3 own sites for independent contractors; company-invited contractors remain 100% free via `INVITED_FREE`).
   - **Security**: No raw PAN/CVV/expiry fields anywhere. Return URLs never activate subscriptions—only `POST /api/billing/webhooks/payfast` (4-step verified: PHP MD5 signature + passphrase, IP/DNS CIDR allowlist, merchant ID + exact ZAR cents, and `/eng/query/validate` -> `VALID`) or Master Owner EFT confirmation finalizes payments inside a `FOR UPDATE` ACID transaction.

---

## 2. Migration Plan (`db.json` -> Cloud SQL PostgreSQL)

1. **Automated Idempotent Bootstrap (`bootstrapPostgresAndMigrateFromJson`)**:
   - On startup, `server.ts` verifies `schema_migrations_log` for `migrate_db_json_to_postgres_v3`.
   - If `data/db.json` exists and has not yet been migrated:
     - Takes a pre-migration timestamped snapshot inside `DATA_DIR/backups/`.
     - Runs an all-or-nothing PostgreSQL transaction importing companies, users (preserving PBKDF2 password hashes, 2FA secrets, and roles), projects, 122 Construction Regs 2014 SHE templates, allocations, SHE records, incidents, CAPAs, work hours, tasks, training stats, activities, and historical billing/payout records.
     - Records `migrate_db_json_to_postgres_v3` with SHA-256 checksum in `schema_migrations_log` so subsequent boots are guaranteed idempotent.
2. **Schema DDL & Trigger Application**:
   - Run `npx drizzle-kit push --config=src/db/drizzle.config.ts` with `SQL_ADMIN_USER` / `SQL_ADMIN_PASSWORD` whenever `src/db/schema.ts` changes.
   - Start once with `SQL_ADMIN_USER` / `SQL_ADMIN_PASSWORD` (or invoke `ensureFinancialImmutabilityAndTenantRls()`) to install/refresh PostgreSQL RLS policies and immutability triggers. Remove admin credentials from the routine runtime container afterward so the app runs under least-privilege `SQL_USER`.

---

## 3. Monthly GCP Infrastructure Cost Estimate (`refined-yarn-pbvhw` / `europe-west2`)

| Component | Recommended Spec (Production Baseline) | Est. Monthly Cost (USD) | Est. Monthly Cost (ZAR @ ~R18.50) |
| --- | --- | --- | --- |
| **Cloud SQL PostgreSQL** | Enterprise/Developer `db-custom-1-3840` (1 vCPU, 3.75 GB RAM, zonal, 20 GB SSD + auto-increase) | ~$52 – $68 | ~R960 – R1,260 |
| **Cloud SQL Backups & PITR** | 7–14 daily automated snapshots + 7 days WAL transaction logs (~25 GB) | ~$4 – $7 | ~R75 – R130 |
| **Cloud Run (Web + API)** | `europe-west2`, 1 vCPU, 1 GiB RAM, min 0–1 instances, HTTPS load balancing included | ~$12 – $35 | ~R220 – R650 |
| **Artifact Registry & Cloud Build** | Container image storage (< 2 GB) + CI builds | ~$1 – $3 | ~R20 – R55 |
| **Secret Manager** | ~10 active secrets (`SQL_PASSWORD`, `PAYFAST_*`, `SESSION_SECRET`, `BANK_ENCRYPTION_KEY`) | ~$0.60 – $1 | ~R11 – R19 |
| **Cloud Storage (Uploads)** | Persistent attachment bucket / volume (50 GB standard) | ~$1.50 | ~R28 |
| **Total Estimated Baseline** | **Multi-tenant production SaaS** | **~$71 – $115 / mo** | **~R1,315 – R2,140 / mo** |

*Note: Using `db-f1-micro` / Developer tier scale-to-zero reduces staging/early-launch Cloud SQL cost to ~$12–$18/mo before scaling up to dedicated vCPU for high concurrency.*

---

## 4. Automated Backups & Point-in-Time Recovery (PITR)

Enable daily automated backups and continuous Write-Ahead Logging (WAL) PITR on `ai-studio-b0473b7e`:

```bash
gcloud sql instances patch ai-studio-b0473b7e \
  --project=refined-yarn-pbvhw \
  --backup-start-time=02:00 \
  --enable-point-in-time-recovery \
  --retained-backups-count=14 \
  --retained-transaction-log-days=7 \
  --storage-auto-increase
```

### Recovery Commands
- **List available backups:**
  ```bash
  gcloud sql backups list --instance=ai-studio-b0473b7e --project=refined-yarn-pbvhw
  ```
- **Clone to a specific timestamp (PITR drill or emergency recovery):**
  ```bash
  gcloud sql instances clone ai-studio-b0473b7e ai-studio-b0473b7e-recovery \
    --project=refined-yarn-pbvhw \
    --point-in-time="2026-12-14T12:00:00Z"
  ```

---

## 5. Secret Manager & Cloud Run Deployment

### Store Secrets in Google Secret Manager
```bash
for SECRET_NAME in SQL_USER SQL_PASSWORD SQL_DB_NAME SESSION_SECRET BANK_ENCRYPTION_KEY MASTER_OWNER_PASSWORD PAYFAST_MERCHANT_ID PAYFAST_MERCHANT_KEY PAYFAST_PASSPHRASE; do
  gcloud secrets create "$SECRET_NAME" --replication-policy="automatic" --project=refined-yarn-pbvhw || true
done
```
Grant the Cloud Run service account `roles/secretmanager.secretAccessor` and `roles/cloudsql.client`.

### Build & Deploy to Cloud Run (`europe-west2`)
```bash
gcloud builds submit --tag europe-west2-docker.pkg.dev/refined-yarn-pbvhw/thor-iso/app:v1.3.0 --project=refined-yarn-pbvhw

gcloud run deploy thor-iso-esh \
  --project=refined-yarn-pbvhw \
  --region=europe-west2 \
  --image=europe-west2-docker.pkg.dev/refined-yarn-pbvhw/thor-iso/app:v1.3.0 \
  --port=3000 \
  --allow-unauthenticated \
  --add-cloudsql-instances=refined-yarn-pbvhw:europe-west2:ai-studio-b0473b7e \
  --set-env-vars="NODE_ENV=production,SQL_HOST=/cloudsql/refined-yarn-pbvhw:europe-west2:ai-studio-b0473b7e,SQL_PORT=5432,SQL_SSL=false,PAYFAST_SANDBOX=false,PAYFAST_WEBHOOK_IP_CHECK=true,APP_URL=https://compliance.yourdomain.com,MASTER_OWNER_EMAIL=stephentjotjo@gmail.com" \
  --set-secrets="SQL_USER=SQL_USER:latest,SQL_PASSWORD=SQL_PASSWORD:latest,SQL_DB_NAME=SQL_DB_NAME:latest,SESSION_SECRET=SESSION_SECRET:latest,BANK_ENCRYPTION_KEY=BANK_ENCRYPTION_KEY:latest,MASTER_OWNER_PASSWORD=MASTER_OWNER_PASSWORD:latest,PAYFAST_MERCHANT_ID=PAYFAST_MERCHANT_ID:latest,PAYFAST_MERCHANT_KEY=PAYFAST_MERCHANT_KEY:latest,PAYFAST_PASSPHRASE=PAYFAST_PASSPHRASE:latest"
```

---

## 6. PayFast South Africa Configuration Checklist

1. Enable **Ad-Hoc Payments / Tokenization** in your PayFast Merchant Dashboard (`Settings -> Integration`).
2. Set your **Security Passphrase** in PayFast and mirror it in `PAYFAST_PASSPHRASE`.
3. Verify your public domain (`APP_URL`) serves HTTPS so PayFast ITN posts reach:
   `https://compliance.yourdomain.com/api/billing/webhooks/payfast`
4. Keep `PAYFAST_WEBHOOK_IP_CHECK=true` in production and `PAYFAST_SANDBOX=false` for live ZAR clearing.
5. Run automated lifecycle verification before every release:
   ```bash
   npm test
   npm run lint
   npm run build
   ```
