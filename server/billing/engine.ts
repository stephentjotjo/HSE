import crypto from 'node:crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import { db, withPlatformTransaction, withTenantTransaction } from '../../src/db/index.ts';
import {
  companies,
  customers,
  invoices,
  ledgerEntries,
  ownerBankAccounts,
  paymentAttempts,
  paymentTransactions,
  payoutTransfers,
  pendingCheckouts,
  projects,
  subscriptionHistory,
  subscriptionPlans,
  subscriptions,
  systemSettings,
  users,
  webhookEvents,
} from '../../src/db/schema.ts';
import {
  decryptJsonBlob,
  decryptStringCompact,
  encryptJsonBlob,
} from '../crypto.ts';
import {
  DEFAULT_COMMERCIAL_PLANS,
  calculateProratedUpgradeCents,
  calculateVatBreakdownCents,
  getPlanAmountCents,
} from './plans.ts';
import {
  buildPayfastCheckoutUrl,
  chargePayfastAdhocToken,
  getPayfastConfig,
  parsePayfastRawBodyOrdered,
  verifyPayfastItn,
  type PayfastItnVerificationDeps,
} from './payfast.ts';
import type {
  BillingInterval,
  BillingTransaction,
  InvoiceRecord,
  PayoutTransfer,
  SubscriptionPlanId,
  SubscriptionPlanInfo,
  SubscriptionRecord,
} from '../../src/types/she.ts';

export function mapPlanRowToInfo(
  row: typeof subscriptionPlans.$inferSelect
): SubscriptionPlanInfo {
  const id = row.id as SubscriptionPlanId;
  return {
    id,
    name: row.name,
    planScope: row.planScope === 'CONTRACTOR' ? 'CONTRACTOR' : 'COMPANY',
    siteRangeLabel: row.siteRangeLabel,
    maxSites: row.maxSites,
    monthlyPrice: Math.round((row.monthlyPriceCents / 100) * 100) / 100,
    annualPrice: Math.round((row.annualPriceCents / 100) * 100) / 100,
    currency: 'R',
    description: row.description,
    features: Array.isArray(row.features) ? row.features : [],
  };
}

export async function getPlansMapFromDb(): Promise<
  Record<SubscriptionPlanId, SubscriptionPlanInfo>
> {
  const rows = await db.select().from(subscriptionPlans);
  const map: Record<SubscriptionPlanId, SubscriptionPlanInfo> = {
    BASIC: { ...DEFAULT_COMMERCIAL_PLANS.BASIC },
    STANDARD: { ...DEFAULT_COMMERCIAL_PLANS.STANDARD },
    UNLIMITED: { ...DEFAULT_COMMERCIAL_PLANS.UNLIMITED },
    CONTRACTOR_PRO: { ...DEFAULT_COMMERCIAL_PLANS.CONTRACTOR_PRO },
  };
  for (const row of rows) {
    const id = row.id as SubscriptionPlanId;
    if (id in map) {
      map[id] = mapPlanRowToInfo(row);
    }
  }
  return map;
}

export async function getOrderedPlansFromDb(
  scope?: 'COMPANY' | 'CONTRACTOR' | 'ALL'
): Promise<SubscriptionPlanInfo[]> {
  const map = await getPlansMapFromDb();
  const all = [map.BASIC, map.STANDARD, map.UNLIMITED, map.CONTRACTOR_PRO];
  if (!scope || scope === 'COMPANY') {
    return all.filter((p) => p.planScope !== 'CONTRACTOR');
  }
  if (scope === 'CONTRACTOR') {
    return all.filter((p) => p.planScope === 'CONTRACTOR');
  }
  return all;
}

export function mapTxRowToBillingTx(
  row: typeof paymentTransactions.$inferSelect
): BillingTransaction {
  return {
    id: row.id,
    invoiceId: row.invoiceId,
    invoiceNumber: row.invoiceNumber,
    companyId: row.companyId,
    companyName: row.companyName,
    planId: row.planId as SubscriptionPlanId,
    planName: row.planName,
    billingInterval: (row.billingInterval as BillingInterval) || 'MONTHLY',
    purpose: row.purpose,
    amount: Math.round((row.amountCents / 100) * 100) / 100,
    currency: 'R',
    billingDate: row.billingDate,
    periodLabel: row.periodLabel,
    status: row.status as BillingTransaction['status'],
    paymentMethodSummary: row.paymentMethodSummary,
    paymentReference: row.paymentReference,
    gatewayProvider: row.gatewayProvider as BillingTransaction['gatewayProvider'],
    gatewayTransactionId: row.gatewayTransactionId,
    eftProofReference: row.eftProofReference,
    verifiedByMasterAt: row.verifiedByMasterAt,
    reason: row.reason ?? undefined,
    payoutTransferId: row.payoutTransferId,
    createdAt: row.createdAt,
  };
}

export function mapSubscriptionRow(
  row: typeof subscriptions.$inferSelect
): SubscriptionRecord {
  return {
    id: row.id,
    companyId: row.companyId,
    planId: row.planId as SubscriptionPlanId,
    billingInterval: (row.billingInterval as BillingInterval) || 'MONTHLY',
    status: row.status as SubscriptionRecord['status'],
    autoBillingEnabled: row.autoBillingEnabled,
    gatewayProvider: row.gatewayProvider === 'PAYFAST' ? 'PAYFAST' : 'MANUAL_EFT',
    hasGatewayToken: Boolean(row.encryptedGatewayToken),
    tokenLast4: row.tokenLast4,
    pendingPlanId: (row.pendingPlanId as SubscriptionPlanId | null) ?? null,
    pendingInterval: (row.pendingInterval as BillingInterval | null) ?? null,
    currentPeriodStart: row.currentPeriodStart?.toISOString() ?? null,
    currentPeriodEnd: row.currentPeriodEnd?.toISOString() ?? null,
    nextBillingDate: row.nextBillingDate,
    lastBilledAt: row.lastBilledAt,
    gracePeriodEndsAt: row.gracePeriodEndsAt?.toISOString() ?? null,
    retryCount: row.retryCount,
    nextRetryAt: row.nextRetryAt?.toISOString() ?? null,
    cancelAtPeriodEnd: row.cancelAtPeriodEnd,
    canceledAt: row.canceledAt?.toISOString() ?? null,
    cancellationReason: row.cancellationReason,
  };
}

export function mapInvoiceRow(row: typeof invoices.$inferSelect): InvoiceRecord {
  return {
    id: row.id,
    invoiceNumber: row.invoiceNumber,
    companyId: row.companyId,
    planId: row.planId as SubscriptionPlanId,
    planName: row.planName,
    billingInterval: (row.billingInterval as BillingInterval) || 'MONTHLY',
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    periodLabel: row.periodLabel,
    subtotalCents: row.subtotalCents,
    vatRatePercent: row.vatRatePercent,
    vatCents: row.vatCents,
    totalCents: row.totalCents,
    currency: 'R',
    status: row.status as InvoiceRecord['status'],
    dueDate: row.dueDate,
    paidAt: row.paidAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export function mapPayoutRow(row: typeof payoutTransfers.$inferSelect): PayoutTransfer {
  return {
    id: row.id,
    reference: row.reference,
    amount: Math.round((row.amountCents / 100) * 100) / 100,
    currency: 'R',
    companyId: row.companyId,
    companyName: row.companyName,
    billingTransactionId: row.billingTransactionId,
    destinationBankName: row.destinationBankName,
    destinationAccountMasked: row.destinationAccountMasked,
    status: row.status as PayoutTransfer['status'],
    initiatedAt: row.initiatedAt,
    settledAt: row.settledAt,
  };
}

function addMonthsUtc(base: Date, months: number): Date {
  const d = new Date(base.getTime());
  d.setUTCMonth(d.getUTCMonth() + months);
  return d;
}

function formatBillingPeriodLabel(dateIso: string): string {
  const d = new Date(`${dateIso.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return dateIso;
  return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
}

function hashCheckoutToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

async function generateSequentialInvoiceNumber(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0]
): Promise<string> {
  const year = new Date().getUTCFullYear();
  const res = await tx.execute(sql`SELECT count(*)::int AS cnt FROM invoices`);
  const count = Number((res.rows?.[0] as { cnt?: number } | undefined)?.cnt ?? 0) + 1;
  const seq = String(count).padStart(6, '0');
  const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `THOR-INV-${year}-${seq}-${suffix}`;
}

export async function createCheckoutForCompany(params: {
  companyId: string;
  userId: string;
  userFirstName: string;
  userLastName?: string;
  billingEmail: string;
  planId: SubscriptionPlanId;
  billingInterval: BillingInterval;
  purpose: 'INITIAL_SIGNUP' | 'SUBSCRIPTION_CYCLE' | 'UPGRADE_PRORATION' | 'RENEWAL';
  amountCents: number;
  origin: string;
  usePayfast: boolean;
  eftProofReference?: string | null;
  reason?: string;
  sessionSecret: string;
  metadata?: Record<string, unknown>;
}): Promise<{
  invoice: InvoiceRecord;
  transaction: BillingTransaction;
  checkoutUrl: string | null;
  claimToken: string;
}> {
  const plansMap = await getPlansMapFromDb();
  const plan = plansMap[params.planId];
  if (!plan) {
    throw new Error(`Unknown subscription plan "${params.planId}".`);
  }

  const pfConfig = getPayfastConfig();
  const gatewayProvider: 'PAYFAST' | 'MANUAL_EFT' =
    params.usePayfast && pfConfig.live ? 'PAYFAST' : 'MANUAL_EFT';

  const now = new Date();
  const todayStr = now.toISOString().slice(0, 10);
  const periodEnd = addMonthsUtc(now, params.billingInterval === 'ANNUAL' ? 12 : 1);
  const periodEndStr = periodEnd.toISOString().slice(0, 10);
  const vat = calculateVatBreakdownCents(params.amountCents);
  const paymentReference = `THOR-${params.companyId.slice(-4).toUpperCase()}-${crypto
    .randomBytes(4)
    .toString('hex')
    .toUpperCase()}`;

  const rawClaimToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashCheckoutToken(rawClaimToken);

  const created = await withTenantTransaction(
    params.companyId,
    'createCheckoutForCompany',
    async (tx) => {
      const compRows = await tx
        .select()
        .from(companies)
        .where(eq(companies.id, params.companyId));
      const company = compRows[0];
      if (!company) {
        throw new Error('Company record not found.');
      }

      let subRows = await tx
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.companyId, params.companyId));
      let sub = subRows[0];

      if (!sub) {
        const custRows = await tx
          .select()
          .from(customers)
          .where(eq(customers.companyId, params.companyId));
        let custId = custRows[0]?.id;
        if (!custId) {
          custId = `cust-${params.companyId}`;
          await tx.insert(customers).values({
            id: custId,
            companyId: params.companyId,
            primaryUserId: params.userId,
            customerType: 'COMPANY',
            legalName: company.name,
            billingEmail: params.billingEmail,
            paymentMethodType: gatewayProvider === 'PAYFAST' ? 'CARD' : 'EFT_MANDATE',
            holderName: company.name,
            brandOrBank: gatewayProvider === 'PAYFAST' ? 'PayFast Checkout' : 'Manual EFT',
            billingDayOfMonth: Math.min(28, now.getUTCDate()),
            mandateReference: `MND-${params.companyId.slice(-4).toUpperCase()}-${crypto
              .randomBytes(2)
              .toString('hex')
              .toUpperCase()}`,
          });
        }
        const subId = `sub-${params.companyId}`;
        const [insertedSub] = await tx
          .insert(subscriptions)
          .values({
            id: subId,
            companyId: params.companyId,
            customerId: custId,
            planId: params.planId,
            billingInterval: params.billingInterval,
            status: company.billingStatus || 'PENDING_PAYMENT',
            autoBillingEnabled: true,
            gatewayProvider,
            nextBillingDate: periodEndStr,
          })
          .returning();
        sub = insertedSub;
      }

      const invoiceNumber = await generateSequentialInvoiceNumber(tx);
      const invoiceId = `inv-${crypto.randomUUID().slice(0, 10)}`;
      const txId = `tx-${crypto.randomUUID().slice(0, 10)}`;
      const attemptId = `att-${crypto.randomUUID().slice(0, 10)}`;

      const [invRow] = await tx
        .insert(invoices)
        .values({
          id: invoiceId,
          invoiceNumber,
          companyId: params.companyId,
          subscriptionId: sub.id,
          planId: plan.id,
          planName: plan.name,
          billingInterval: params.billingInterval,
          periodStart: todayStr,
          periodEnd: periodEndStr,
          periodLabel: formatBillingPeriodLabel(todayStr),
          subtotalCents: vat.subtotalCents,
          vatRatePercent: vat.vatRatePercent,
          vatCents: vat.vatCents,
          totalCents: vat.totalCents,
          currency: 'ZAR',
          status: 'OPEN',
          dueDate: todayStr,
          lineItems: [
            {
              description: `${plan.name} (${params.billingInterval}) — ${params.purpose}`,
              subtotalCents: vat.subtotalCents,
              vatCents: vat.vatCents,
              totalCents: vat.totalCents,
            },
          ],
        })
        .returning();

      const [txRow] = await tx
        .insert(paymentTransactions)
        .values({
          id: txId,
          invoiceId: invRow.id,
          invoiceNumber,
          companyId: params.companyId,
          companyName: company.name,
          subscriptionId: sub.id,
          planId: plan.id,
          planName: plan.name,
          billingInterval: params.billingInterval,
          purpose: params.purpose,
          amountCents: vat.totalCents,
          currency: 'ZAR',
          billingDate: todayStr,
          periodLabel: formatBillingPeriodLabel(todayStr),
          status: 'PENDING_VERIFICATION',
          paymentMethodSummary:
            gatewayProvider === 'PAYFAST'
              ? 'PayFast Checkout (Card / Instant EFT / PayShap)'
              : 'South African Bank EFT Transfer',
          paymentReference,
          gatewayProvider,
          eftProofReference: params.eftProofReference ?? null,
          reason:
            params.reason ||
            (gatewayProvider === 'PAYFAST'
              ? 'Awaiting verified PayFast ITN payment settlement.'
              : 'Awaiting Master Owner confirmation of EFT bank deposit.'),
          metadata: {
            targetPlanId: plan.id,
            targetInterval: params.billingInterval,
            ...(params.metadata || {}),
          },
          createdAt: now.toISOString(),
        })
        .returning();

      await tx.insert(paymentAttempts).values({
        id: attemptId,
        companyId: params.companyId,
        subscriptionId: sub.id,
        invoiceId: invRow.id,
        paymentTransactionId: txRow.id,
        attemptNumber: 1,
        gatewayProvider,
        amountCents: vat.totalCents,
        status: 'INITIATED',
      });

      await tx.insert(pendingCheckouts).values({
        id: `chk-${crypto.randomUUID().slice(0, 10)}`,
        tokenHash,
        companyId: params.companyId,
        userId: params.userId,
        paymentReference,
        expiresAt: new Date(now.getTime() + 1000 * 60 * 60 * 24),
      });

      await tx.insert(subscriptionHistory).values({
        id: `hist-${crypto.randomUUID().slice(0, 10)}`,
        companyId: params.companyId,
        subscriptionId: sub.id,
        eventType: 'CHECKOUT_INITIATED',
        fromPlanId: sub.planId,
        toPlanId: plan.id,
        fromStatus: sub.status,
        toStatus: sub.status,
        actorUserId: params.userId,
        note: `${params.purpose} checkout initiated (${gatewayProvider}, R${(
          vat.totalCents / 100
        ).toFixed(2)}).`,
        metadata: { paymentReference, invoiceNumber, billingInterval: params.billingInterval },
      });

      return { invRow, txRow };
    }
  );

  let checkoutUrl: string | null = null;
  if (gatewayProvider === 'PAYFAST') {
    const cleanOrigin = params.origin.replace(/\/$/, '');
    const returnPath = params.purpose === 'INITIAL_SIGNUP' ? '/' : '/billing';
    const pfCheckout = buildPayfastCheckoutUrl({
      config: pfConfig,
      returnUrl: `${cleanOrigin}${returnPath}?payment_ref=${encodeURIComponent(
        paymentReference
      )}&provider=payfast`,
      cancelUrl: `${cleanOrigin}${returnPath}?payment_cancelled=${encodeURIComponent(
        paymentReference
      )}`,
      notifyUrl: `${cleanOrigin}/api/billing/webhooks/payfast`,
      firstName: params.userFirstName || 'Subscriber',
      lastName: params.userLastName,
      emailAddress: params.billingEmail,
      paymentReference,
      amountZar: vat.totalCents / 100,
      itemName: `THOR_ISO ${plan.name} (${params.billingInterval})`,
      itemDescription: `${plan.siteRangeLabel} — Invoice ${created.invRow.invoiceNumber}`,
      companyId: params.companyId,
      planId: plan.id,
      billingInterval: params.billingInterval,
      purpose: params.purpose,
      enableAdhocTokenization: true,
    });
    checkoutUrl = pfCheckout.checkoutUrl;
  }

  return {
    invoice: mapInvoiceRow(created.invRow),
    transaction: mapTxRowToBillingTx(created.txRow),
    checkoutUrl,
    claimToken: rawClaimToken,
  };
}

/**
 * ACID finalization of a verified payment transaction.
 * Protected by PostgreSQL row lock (`FOR UPDATE`) and immutability triggers.
 */
export async function finalizePaymentTransactionAcid(params: {
  txIdOrReference: string;
  gatewayTransactionId?: string | null;
  gatewayToken?: string | null;
  verifiedByMaster?: boolean;
  sessionSecret: string;
  actorUserId?: string | null;
  actorRole?: string | null;
}): Promise<{
  alreadyPaid: boolean;
  transaction: BillingTransaction;
  payout: PayoutTransfer | null;
  companyId: string;
}> {
  const plansMap = await getPlansMapFromDb();

  return withPlatformTransaction('finalizePaymentTransactionAcid', async (tx) => {
    const foundRows = await tx
      .select()
      .from(paymentTransactions)
      .where(
        sql`${paymentTransactions.id} = ${params.txIdOrReference} OR ${paymentTransactions.paymentReference} = ${params.txIdOrReference}`
      );
    const txRecord = foundRows[0];
    if (!txRecord) {
      throw new Error(`Payment transaction "${params.txIdOrReference}" not found.`);
    }

    await tx.execute(
      sql`SELECT set_config('app.platform_bypass', '', true), set_config('app.current_company_id', ${txRecord.companyId}, true)`
    );
    await tx.execute(
      sql`SELECT id FROM payment_transactions WHERE id = ${txRecord.id} FOR UPDATE`
    );

    const lockedRows = await tx
      .select()
      .from(paymentTransactions)
      .where(eq(paymentTransactions.id, txRecord.id));
    const currentTx = lockedRows[0];

    if (currentTx.status === 'PAID' || currentTx.status === 'TRIAL_CONVERTED') {
      const existingPayoutRows = currentTx.payoutTransferId
        ? await tx
            .select()
            .from(payoutTransfers)
            .where(eq(payoutTransfers.id, currentTx.payoutTransferId))
        : [];
      return {
        alreadyPaid: true,
        transaction: mapTxRowToBillingTx(currentTx),
        payout: existingPayoutRows[0] ? mapPayoutRow(existingPayoutRows[0]) : null,
        companyId: currentTx.companyId,
      };
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const todayStr = nowIso.slice(0, 10);

    const meta = (currentTx.metadata || {}) as Record<string, unknown>;
    const targetPlanId = String(meta.targetPlanId || currentTx.planId) as SubscriptionPlanId;
    const targetInterval = String(
      meta.targetInterval || currentTx.billingInterval || 'MONTHLY'
    ) as BillingInterval;
    const plan = plansMap[targetPlanId] || plansMap.BASIC;
    const nextPeriodEnd = addMonthsUtc(now, targetInterval === 'ANNUAL' ? 12 : 1);
    const nextBillingDateStr = nextPeriodEnd.toISOString().slice(0, 10);

    // Lock subscription & company rows
    await tx.execute(
      sql`SELECT id FROM subscriptions WHERE company_id = ${currentTx.companyId} FOR UPDATE`
    );
    const subRows = await tx
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.companyId, currentTx.companyId));
    const sub = subRows[0];

    const compRows = await tx
      .select()
      .from(companies)
      .where(eq(companies.id, currentTx.companyId));
    const company = compRows[0];
    if (!company) {
      throw new Error('Subscriber company not found.');
    }

    // Update company active & permanent residence
    await tx
      .update(companies)
      .set({
        status: 'ACTIVE',
        billingStatus: 'ACTIVE',
        subscriptionPlan: plan.id,
        maxSites: plan.maxSites,
        monthlyPrice: plan.monthlyPrice,
        trialEndsAt: null,
        autoSuspendedForNonPayment: false,
        autoSuspendedAt: null,
        suspensionReason: null,
        canceledAt: null,
        permanentResidence: true,
        paidAt: company.paidAt || nowIso,
      })
      .where(eq(companies.id, company.id));

    // Restore non-Master users suspended for non-payment
    await tx
      .update(users)
      .set({
        status: 'ACTIVE',
        permanentResidence: true,
        autoSuspendedForNonPayment: false,
        suspendedReason: null,
      })
      .where(
        and(
          eq(users.companyId, company.id),
          eq(users.autoSuspendedForNonPayment, true),
          sql`${users.role} <> 'MASTER'`
        )
      );
    await tx
      .update(users)
      .set({ permanentResidence: true })
      .where(and(eq(users.companyId, company.id), sql`${users.role} <> 'MASTER'`));

    // Update subscription state + encrypted PayFast token if received
    if (sub) {
      const encryptedToken = params.gatewayToken
        ? encryptJsonBlob(params.gatewayToken, params.sessionSecret)
        : sub.encryptedGatewayToken;

      await tx
        .update(subscriptions)
        .set({
          planId: plan.id,
          billingInterval: targetInterval,
          status: 'ACTIVE',
          pendingPlanId: null,
          pendingInterval: null,
          gatewayProvider: currentTx.gatewayProvider === 'PAYFAST' ? 'PAYFAST' : sub.gatewayProvider,
          encryptedGatewayToken: encryptedToken,
          currentPeriodStart:
            currentTx.purpose === 'UPGRADE_PRORATION' && sub.currentPeriodStart
              ? sub.currentPeriodStart
              : now,
          currentPeriodEnd:
            currentTx.purpose === 'UPGRADE_PRORATION' && sub.currentPeriodEnd
              ? sub.currentPeriodEnd
              : nextPeriodEnd,
          nextBillingDate:
            currentTx.purpose === 'UPGRADE_PRORATION' && sub.nextBillingDate
              ? sub.nextBillingDate
              : nextBillingDateStr,
          lastBilledAt: nowIso,
          gracePeriodEndsAt: null,
          retryCount: 0,
          nextRetryAt: null,
          cancelAtPeriodEnd: false,
          canceledAt: null,
          cancellationReason: null,
          updatedAt: now,
        })
        .where(eq(subscriptions.id, sub.id));

      await tx.insert(subscriptionHistory).values({
        id: `hist-${crypto.randomUUID().slice(0, 10)}`,
        companyId: company.id,
        subscriptionId: sub.id,
        eventType: 'PAYMENT_CONFIRMED',
        fromPlanId: sub.planId,
        toPlanId: plan.id,
        fromStatus: sub.status,
        toStatus: 'ACTIVE',
        actorUserId: params.actorUserId ?? null,
        actorRole: params.actorRole ?? 'SYSTEM',
        note: `Confirmed ${currentTx.gatewayProvider} payment (${currentTx.invoiceNumber}, R${(
          currentTx.amountCents / 100
        ).toFixed(2)}).`,
        metadata: {
          paymentReference: currentTx.paymentReference,
          gatewayTransactionId: params.gatewayTransactionId ?? null,
          verifiedByMaster: Boolean(params.verifiedByMaster),
        },
      });
    }

    // Finalize invoice
    if (currentTx.invoiceId) {
      await tx
        .update(invoices)
        .set({ status: 'PAID', paidAt: now })
        .where(eq(invoices.id, currentTx.invoiceId));
    }

    // Create payout transfer & immutable double-entry ledger
    const bankRows = await tx.select().from(ownerBankAccounts);
    const bank = bankRows[0] ?? null;
    const amountZar = Math.round((currentTx.amountCents / 100) * 100) / 100;
    const hasAutoBank = Boolean(bank && bank.autoTransferEnabled);
    const isImmediate = Boolean(
      hasAutoBank &&
        bank &&
        (bank.payoutSchedule === 'IMMEDIATE' || amountZar >= bank.minimumPayoutAmount)
    );
    const payoutStatus: PayoutTransfer['status'] = !hasAutoBank
      ? 'PENDING_BANK_REGISTRATION'
      : isImmediate
      ? 'TRANSFERRED'
      : 'SCHEDULED';

    const payoutId = `pay-${crypto.randomUUID().slice(0, 8)}`;
    const prefix = bank?.referencePrefix?.trim() || 'THOR-ISO';
    const [payoutRow] = await tx
      .insert(payoutTransfers)
      .values({
        id: payoutId,
        reference: `${prefix}-${crypto.randomBytes(2).toString('hex').toUpperCase()}-${company.id
          .slice(-4)
          .toUpperCase()}`,
        amountCents: currentTx.amountCents,
        currency: 'ZAR',
        companyId: company.id,
        companyName: company.name,
        billingTransactionId: currentTx.id,
        destinationBankName: bank ? bank.bankName : 'Awaiting Bank Registration',
        destinationAccountMasked: bank ? bank.accountNumberMasked : 'Not Registered',
        status: payoutStatus,
        initiatedAt: nowIso,
        settledAt: payoutStatus === 'TRANSFERRED' ? nowIso : null,
      })
      .returning();

    const [updatedTxRow] = await tx
      .update(paymentTransactions)
      .set({
        status: 'PAID',
        gatewayTransactionId:
          params.gatewayTransactionId || currentTx.gatewayTransactionId,
        verifiedByMasterAt: params.verifiedByMaster ? nowIso : currentTx.verifiedByMasterAt,
        reason: null,
        payoutTransferId: payoutId,
      })
      .where(eq(paymentTransactions.id, currentTx.id))
      .returning();

    if (sub) {
      await tx.insert(paymentAttempts).values({
        id: `att-${crypto.randomUUID().slice(0, 10)}`,
        companyId: company.id,
        subscriptionId: sub.id,
        invoiceId: currentTx.invoiceId,
        paymentTransactionId: currentTx.id,
        attemptNumber: (sub.retryCount ?? 0) + 1,
        gatewayProvider: currentTx.gatewayProvider,
        amountCents: currentTx.amountCents,
        status: 'SUCCEEDED',
        gatewayResponseCode: 'COMPLETE',
      });
    }

    const vat = calculateVatBreakdownCents(currentTx.amountCents);
    const grpId = `grp-${crypto.randomUUID().slice(0, 10)}`;
    await tx.insert(ledgerEntries).values([
      {
        id: `led-d-${crypto.randomUUID().slice(0, 10)}`,
        entryGroupId: grpId,
        companyId: company.id,
        paymentTransactionId: currentTx.id,
        invoiceId: currentTx.invoiceId,
        entryType: 'SUBSCRIPTION_CHARGE',
        accountCode: 'CASH_CLEARING',
        direction: 'DEBIT',
        amountCents: vat.totalCents,
        currency: 'ZAR',
        description: `Payment received (${currentTx.invoiceNumber}) via ${currentTx.gatewayProvider}`,
      },
      {
        id: `led-r-${crypto.randomUUID().slice(0, 10)}`,
        entryGroupId: grpId,
        companyId: company.id,
        paymentTransactionId: currentTx.id,
        invoiceId: currentTx.invoiceId,
        entryType: 'SUBSCRIPTION_CHARGE',
        accountCode: 'PLATFORM_REVENUE',
        direction: 'CREDIT',
        amountCents: vat.subtotalCents,
        currency: 'ZAR',
        description: `Net SaaS subscription revenue (${plan.name}, ${targetInterval})`,
      },
      {
        id: `led-v-${crypto.randomUUID().slice(0, 10)}`,
        entryGroupId: grpId,
        companyId: company.id,
        paymentTransactionId: currentTx.id,
        invoiceId: currentTx.invoiceId,
        entryType: 'VAT_LIABILITY',
        accountCode: 'VAT_OUTPUT_15',
        direction: 'CREDIT',
        amountCents: vat.vatCents,
        currency: 'ZAR',
        description: `South African Output VAT 15% (${currentTx.invoiceNumber})`,
      },
    ]);

    if (payoutStatus === 'TRANSFERRED') {
      await tx.insert(ledgerEntries).values({
        id: `led-p-${crypto.randomUUID().slice(0, 10)}`,
        entryGroupId: grpId,
        companyId: company.id,
        paymentTransactionId: currentTx.id,
        invoiceId: currentTx.invoiceId,
        entryType: 'PAYOUT_TRANSFER',
        accountCode: 'OWNER_SETTLEMENT',
        direction: 'DEBIT',
        amountCents: currentTx.amountCents,
        currency: 'ZAR',
        description: `Owner bank settlement (${payoutRow.reference}) to ${payoutRow.destinationBankName}`,
      });
    }

    await tx
      .update(customers)
      .set({
        paymentMethodType:
          currentTx.gatewayProvider === 'PAYFAST' ? 'CARD' : 'EFT_MANDATE',
        updatedAt: now,
      })
      .where(eq(customers.companyId, company.id));

    return {
      alreadyPaid: false,
      transaction: mapTxRowToBillingTx(updatedTxRow),
      payout: mapPayoutRow(payoutRow),
      companyId: company.id,
    };
  });
}

export async function handlePayfastItnWebhook(params: {
  rawBody: string;
  sourceIp: string;
  sessionSecret: string;
  deps?: PayfastItnVerificationDeps;
}): Promise<{
  ok: boolean;
  statusCode: number;
  duplicate?: boolean;
  companyId?: string;
  reason?: string;
}> {
  const pfConfig = getPayfastConfig();
  if (!pfConfig.live) {
    return { ok: false, statusCode: 503, reason: 'PayFast credentials are not configured.' };
  }

  const orderedEntries = parsePayfastRawBodyOrdered(params.rawBody);
  const dataObj = Object.fromEntries(orderedEntries);
  const payloadHash = crypto.createHash('sha256').update(params.rawBody).digest('hex');

  const paymentReference = String(dataObj.m_payment_id || '').trim();
  const pfPaymentId = String(dataObj.pf_payment_id || '').trim();
  const paymentStatus = String(dataObj.payment_status || 'UNKNOWN').trim().toUpperCase();
  const externalEventId = pfPaymentId
    ? `${pfPaymentId}:${paymentStatus}`
    : `${paymentReference || 'unknown'}:${paymentStatus}:${payloadHash.slice(0, 12)}`;

  // Step 1: Idempotent duplicate protection via UNIQUE(provider, external_event_id)
  const webhookId = `wh-${crypto.randomUUID().slice(0, 10)}`;
  try {
    await db.insert(webhookEvents).values({
      id: webhookId,
      provider: 'PAYFAST',
      externalEventId,
      paymentReference: paymentReference || null,
      eventType: `ITN_${paymentStatus}`,
      signatureValid: false,
      serverValidated: false,
      sourceIp: params.sourceIp,
      payloadHash,
      payload: dataObj,
      processingStatus: 'RECEIVED',
    });
  } catch (err) {
    const errObj = err as { code?: unknown; cause?: { code?: unknown } } | null;
    const pgCode = String(errObj?.code || errObj?.cause?.code || '');
    if (pgCode === '23505') {
      return { ok: true, statusCode: 200, duplicate: true };
    }
    throw err;
  }

  if (!paymentReference) {
    await db
      .update(webhookEvents)
      .set({
        processingStatus: 'REJECTED',
        processingNote: 'Missing m_payment_id reference in PayFast ITN.',
        processedAt: new Date(),
      })
      .where(eq(webhookEvents.id, webhookId));
    return { ok: false, statusCode: 400, reason: 'Missing m_payment_id.' };
  }

  const txRows = await withPlatformTransaction('payfastItnLookupTx', (tx) =>
    tx
      .select()
      .from(paymentTransactions)
      .where(eq(paymentTransactions.paymentReference, paymentReference))
  );
  const pendingTx = txRows[0];
  if (!pendingTx) {
    await db
      .update(webhookEvents)
      .set({
        processingStatus: 'REJECTED',
        processingNote: `Transaction ${paymentReference} not found.`,
        processedAt: new Date(),
      })
      .where(eq(webhookEvents.id, webhookId));
    return { ok: false, statusCode: 404, reason: 'Transaction reference not found.' };
  }

  // Step 2: 4-Step PayFast ITN Verification (Signature + IP + Amount/Merchant + /eng/query/validate)
  const check = await verifyPayfastItn({
    orderedEntries,
    sourceIp: params.sourceIp,
    expectedAmountCents: pendingTx.amountCents,
    config: pfConfig,
    deps: params.deps,
  });

  if (!check.ok) {
    await db
      .update(webhookEvents)
      .set({
        signatureValid: check.signatureValid,
        serverValidated: check.serverValidated,
        processingStatus: 'REJECTED',
        processingNote: check.reason || 'PayFast ITN verification failed.',
        processedAt: new Date(),
      })
      .where(eq(webhookEvents.id, webhookId));
    return {
      ok: false,
      statusCode: check.signatureValid && !check.ipValid ? 403 : 400,
      reason: check.reason,
    };
  }

  if (paymentStatus === 'COMPLETE') {
    await finalizePaymentTransactionAcid({
      txIdOrReference: pendingTx.id,
      gatewayTransactionId: pfPaymentId || paymentReference,
      gatewayToken: dataObj.token ? String(dataObj.token) : null,
      sessionSecret: params.sessionSecret,
      actorRole: 'PAYFAST_ITN',
    });

    await db
      .update(webhookEvents)
      .set({
        signatureValid: true,
        serverValidated: true,
        processingStatus: 'PROCESSED',
        processingNote: `Settled ${paymentReference} (${pfPaymentId}).`,
        processedAt: new Date(),
      })
      .where(eq(webhookEvents.id, webhookId));

    return { ok: true, statusCode: 200, companyId: pendingTx.companyId };
  }

  // Handle FAILED / CANCELLED ITN
  await markTransactionFailedAndHandleGrace({
    transactionId: pendingTx.id,
    reason: `PayFast reported payment status "${paymentStatus}".`,
    gatewayResponseCode: paymentStatus,
  });

  await db
    .update(webhookEvents)
    .set({
      signatureValid: true,
      serverValidated: true,
      processingStatus: 'PROCESSED',
      processingNote: `Recorded non-complete ITN status: ${paymentStatus}.`,
      processedAt: new Date(),
    })
    .where(eq(webhookEvents.id, webhookId));

  return { ok: true, statusCode: 200, companyId: pendingTx.companyId };
}

export async function markTransactionFailedAndHandleGrace(params: {
  transactionId: string;
  reason: string;
  gatewayResponseCode?: string;
}): Promise<void> {
  await withPlatformTransaction('markTransactionFailedAndHandleGrace', async (tx) => {
    const rows = await tx
      .select()
      .from(paymentTransactions)
      .where(eq(paymentTransactions.id, params.transactionId));
    const current = rows[0];
    if (!current || current.status === 'PAID') return;

    await tx.execute(
      sql`SELECT set_config('app.platform_bypass', '', true), set_config('app.current_company_id', ${current.companyId}, true)`
    );

    if (current.status === 'PENDING_VERIFICATION') {
      await tx
        .update(paymentTransactions)
        .set({ status: 'FAILED', reason: params.reason })
        .where(eq(paymentTransactions.id, current.id));
    }

    if (current.invoiceId) {
      await tx
        .update(invoices)
        .set({ status: 'FAILED' })
        .where(and(eq(invoices.id, current.invoiceId), eq(invoices.status, 'OPEN')));
    }

    const subRows = await tx
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.companyId, current.companyId));
    const sub = subRows[0];
    if (!sub) return;

    await tx.insert(paymentAttempts).values({
      id: `att-${crypto.randomUUID().slice(0, 10)}`,
      companyId: current.companyId,
      subscriptionId: sub.id,
      invoiceId: current.invoiceId,
      paymentTransactionId: current.id,
      attemptNumber: (sub.retryCount ?? 0) + 1,
      gatewayProvider: current.gatewayProvider,
      amountCents: current.amountCents,
      status: 'FAILED',
      gatewayResponseCode: params.gatewayResponseCode ?? 'FAILED',
      errorMessage: params.reason,
    });

    // If subscription was already ACTIVE or PAST_DUE, move into / keep 7-day grace period
    if (sub.status === 'ACTIVE' || sub.status === 'TRIAL') {
      const now = new Date();
      const graceEnd = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
      const nextRetry = new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000);
      await tx
        .update(subscriptions)
        .set({
          status: 'PAST_DUE',
          gracePeriodEndsAt: graceEnd,
          retryCount: 1,
          nextRetryAt: nextRetry,
          updatedAt: now,
        })
        .where(eq(subscriptions.id, sub.id));

      await tx
        .update(companies)
        .set({
          billingStatus: 'PAST_DUE',
          suspensionReason: `${params.reason} 7-day grace period active until ${graceEnd
            .toISOString()
            .slice(0, 10)}.`,
        })
        .where(eq(companies.id, current.companyId));

      await tx.insert(subscriptionHistory).values({
        id: `hist-${crypto.randomUUID().slice(0, 10)}`,
        companyId: current.companyId,
        subscriptionId: sub.id,
        eventType: 'ENTERED_GRACE_PERIOD',
        fromPlanId: sub.planId,
        toPlanId: sub.planId,
        fromStatus: sub.status,
        toStatus: 'PAST_DUE',
        actorRole: 'SYSTEM',
        note: `Entered 7-day grace period until ${graceEnd.toISOString().slice(0, 10)}: ${
          params.reason
        }`,
      });
    }
  });
}

export async function suspendCompanyAccessForExpiredBilling(params: {
  companyId: string;
  reason: string;
  targetStatus: 'CANCELLED' | 'SUSPENDED';
  actorUserId?: string | null;
  actorRole?: string | null;
}): Promise<{ suspendedUsersCount: number }> {
  if (params.companyId === 'comp-master') return { suspendedUsersCount: 0 };

  return withTenantTransaction(
    params.companyId,
    'suspendCompanyAccessForExpiredBilling',
    async (tx) => {
      const now = new Date();
      const nowIso = now.toISOString();

      await tx
        .update(companies)
        .set({
          status: 'SUSPENDED',
          billingStatus: params.targetStatus,
          autoSuspendedForNonPayment: true,
          autoSuspendedAt: nowIso,
          suspensionReason: params.reason,
          ...(params.targetStatus === 'CANCELLED' ? { canceledAt: nowIso } : {}),
        })
        .where(eq(companies.id, params.companyId));

      const subRows = await tx
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.companyId, params.companyId));
      const sub = subRows[0];
      if (sub) {
        await tx
          .update(subscriptions)
          .set({
            status: params.targetStatus,
            autoBillingEnabled: false,
            canceledAt: params.targetStatus === 'CANCELLED' ? now : sub.canceledAt,
            cancellationReason: params.reason,
            updatedAt: now,
          })
          .where(eq(subscriptions.id, sub.id));

        await tx.insert(subscriptionHistory).values({
          id: `hist-${crypto.randomUUID().slice(0, 10)}`,
          companyId: params.companyId,
          subscriptionId: sub.id,
          eventType:
            params.targetStatus === 'CANCELLED'
              ? 'SUBSCRIPTION_CANCELLED'
              : 'GRACE_PERIOD_EXPIRED_SUSPENDED',
          fromPlanId: sub.planId,
          toPlanId: sub.planId,
          fromStatus: sub.status,
          toStatus: params.targetStatus,
          actorUserId: params.actorUserId ?? null,
          actorRole: params.actorRole ?? 'SYSTEM',
          note: params.reason,
        });
      }

      const affectedUsers = await tx
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            eq(users.companyId, params.companyId),
            sql`${users.role} <> 'MASTER'`,
            sql`${users.status} <> 'SUSPENDED'`
          )
        );

      await tx
        .update(users)
        .set({
          status: 'SUSPENDED',
          autoSuspendedForNonPayment: true,
          suspendedReason: params.reason,
          tokenVersion: sql`${users.tokenVersion} + 1`,
        })
        .where(and(eq(users.companyId, params.companyId), sql`${users.role} <> 'MASTER'`));

      return { suspendedUsersCount: affectedUsers.length };
    }
  );
}

/**
 * Automated renewal & 7-day dunning processor.
 * - Applies scheduled period-end downgrades.
 * - Attempts PayFast Ad-Hoc token charge when due; if unsuccessful/absent, enters 7-day PAST_DUE grace period.
 * - Retries PAST_DUE on schedule; suspends access once 7-day grace expires.
 */
export async function runScheduledRenewalsAndDunningWorkflow(params: {
  targetCompanyId?: string;
  sessionSecret: string;
  fetchImpl?: typeof fetch;
}): Promise<{
  renewedCount: number;
  pastDueCount: number;
  autoSuspendedCount: number;
  downgradesApplied: number;
  collectedAmount: number;
}> {
  const now = new Date();
  const todayStr = now.toISOString().slice(0, 10);
  const pfConfig = getPayfastConfig();
  const plansMap = await getPlansMapFromDb();

  const subQuery = params.targetCompanyId
    ? await withTenantTransaction(params.targetCompanyId, 'listSubscriptionsForDunning', (tx) =>
        tx.select().from(subscriptions).where(eq(subscriptions.companyId, params.targetCompanyId!))
      )
    : await withPlatformTransaction('listAllSubscriptionsForDunning', (tx) =>
        tx.select().from(subscriptions)
      );

  let renewedCount = 0;
  let pastDueCount = 0;
  let autoSuspendedCount = 0;
  let downgradesApplied = 0;
  let collectedAmount = 0;

  for (const sub of subQuery) {
    if (sub.companyId === 'comp-master') continue;
    if (sub.status === 'PENDING_PAYMENT' || sub.status === 'CANCELLED' || sub.status === 'SUSPENDED') {
      continue;
    }

    const compRows = await withTenantTransaction(sub.companyId, 'getCompanyForDunning', (tx) =>
      tx.select().from(companies).where(eq(companies.id, sub.companyId))
    );
    const company = compRows[0];
    if (!company) continue;

    // 1. Check expired 7-day grace period
    if (sub.status === 'PAST_DUE' && sub.gracePeriodEndsAt && now > sub.gracePeriodEndsAt) {
      await suspendCompanyAccessForExpiredBilling({
        companyId: sub.companyId,
        targetStatus: 'SUSPENDED',
        reason:
          '7-day billing grace period expired without successful payment settlement. Portal suspended until settled.',
        actorRole: 'BILLING_SCHEDULER',
      });
      autoSuspendedCount += 1;
      continue;
    }

    const isTrialEnded = Boolean(
      sub.status === 'TRIAL' && sub.trialEndsAt && sub.trialEndsAt <= todayStr
    );
    const isRenewalDue = Boolean(
      sub.status === 'ACTIVE' && sub.nextBillingDate && sub.nextBillingDate <= todayStr
    );
    const isRetryDue = Boolean(
      sub.status === 'PAST_DUE' && sub.nextRetryAt && now >= sub.nextRetryAt
    );

    if (!isTrialEnded && !isRenewalDue && !isRetryDue) {
      continue;
    }

    // 2. If cancelAtPeriodEnd was requested on an ACTIVE subscription, cancel cleanly at period boundary
    if (sub.status === 'ACTIVE' && sub.cancelAtPeriodEnd) {
      await suspendCompanyAccessForExpiredBilling({
        companyId: sub.companyId,
        targetStatus: 'CANCELLED',
        reason: sub.cancellationReason || 'Subscription canceled at end of paid billing period.',
        actorRole: 'BILLING_SCHEDULER',
      });
      autoSuspendedCount += 1;
      continue;
    }

    // 3. Apply scheduled period-end downgrade if present
    let effectivePlanId = sub.planId as SubscriptionPlanId;
    let effectiveInterval = (sub.billingInterval as BillingInterval) || 'MONTHLY';
    if ((isRenewalDue || isTrialEnded) && sub.pendingPlanId) {
      effectivePlanId = sub.pendingPlanId as SubscriptionPlanId;
      effectiveInterval = (sub.pendingInterval as BillingInterval) || effectiveInterval;
      const targetPlan = plansMap[effectivePlanId];
      if (targetPlan) {
        await withTenantTransaction(company.id, 'applyScheduledDowngrade', async (tx) => {
          await tx
            .update(subscriptions)
            .set({
              planId: effectivePlanId,
              billingInterval: effectiveInterval,
              pendingPlanId: null,
              pendingInterval: null,
              updatedAt: now,
            })
            .where(eq(subscriptions.id, sub.id));
          await tx
            .update(companies)
            .set({
              subscriptionPlan: targetPlan.id,
              maxSites: targetPlan.maxSites,
              monthlyPrice: targetPlan.monthlyPrice,
            })
            .where(eq(companies.id, company.id));
          await tx.insert(subscriptionHistory).values({
            id: `hist-${crypto.randomUUID().slice(0, 10)}`,
            companyId: company.id,
            subscriptionId: sub.id,
            eventType: 'SCHEDULED_DOWNGRADE_APPLIED',
            fromPlanId: sub.planId,
            toPlanId: effectivePlanId,
            fromStatus: sub.status,
            toStatus: sub.status,
            actorRole: 'BILLING_SCHEDULER',
            note: `Applied period-end plan change to ${targetPlan.name} (${effectiveInterval}).`,
          });
        });
        downgradesApplied += 1;
      }
    }

    const activePlan = plansMap[effectivePlanId] || plansMap.BASIC;
    const chargeCents = getPlanAmountCents(activePlan, effectiveInterval);
    const decryptedToken = decryptStoredPayfastToken(sub.encryptedGatewayToken, params.sessionSecret);

    // 4. Attempt real PayFast ad-hoc charge if tokenized mandate exists & autoBillingEnabled
    if (pfConfig.live && sub.autoBillingEnabled && decryptedToken) {
      const mPaymentId = `THOR-REN-${company.id.slice(-4).toUpperCase()}-${crypto
        .randomBytes(3)
        .toString('hex')
        .toUpperCase()}`;

      // Create OPEN invoice + pending tx before charging
      const custRows = await withTenantTransaction(company.id, 'getCustomerForRenewal', (tx) =>
        tx.select().from(customers).where(eq(customers.companyId, company.id))
      );
      const billingEmail = custRows[0]?.billingEmail || 'billing@thor-iso.co.za';
      const checkout = await createCheckoutForCompany({
        companyId: company.id,
        userId: custRows[0]?.primaryUserId || 'system',
        userFirstName: company.name,
        billingEmail,
        planId: activePlan.id,
        billingInterval: effectiveInterval,
        purpose: 'RENEWAL',
        amountCents: chargeCents,
        origin: process.env.APP_URL || 'http://127.0.0.1:3000',
        usePayfast: true,
        sessionSecret: params.sessionSecret,
      });

      const chargeResult = await chargePayfastAdhocToken({
        token: decryptedToken,
        amountCents: chargeCents,
        itemName: `THOR_ISO ${activePlan.name} Renewal (${effectiveInterval})`,
        mPaymentId: checkout.transaction.paymentReference || mPaymentId,
        config: pfConfig,
        fetchImpl: params.fetchImpl,
      });

      if (chargeResult.success) {
        await finalizePaymentTransactionAcid({
          txIdOrReference: checkout.transaction.id,
          gatewayTransactionId: chargeResult.gatewayTransactionId || mPaymentId,
          sessionSecret: params.sessionSecret,
          actorRole: 'PAYFAST_ADHOC_RENEWAL',
        });
        renewedCount += 1;
        collectedAmount += Math.round((chargeCents / 100) * 100) / 100;
        continue;
      }

      // Charge declined -> mark failed and bump retry/grace
      await markTransactionFailedAndHandleGrace({
        transactionId: checkout.transaction.id,
        reason: chargeResult.reason || 'PayFast ad-hoc renewal declined.',
        gatewayResponseCode: chargeResult.responseCode,
      });
      pastDueCount += 1;
      if (sub.status === 'PAST_DUE') {
        const nextRetryCount = (sub.retryCount ?? 1) + 1;
        const nextRetryAt = new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000);
        await withTenantTransaction(sub.companyId, 'bumpRenewalRetryCount', (tx) =>
          tx
            .update(subscriptions)
            .set({ retryCount: nextRetryCount, nextRetryAt, updatedAt: now })
            .where(eq(subscriptions.id, sub.id))
        );
      }
      continue;
    }

    // 5. No reusable PayFast token or auto-billing paused -> enter 7-day PAST_DUE grace period
    if (sub.status === 'ACTIVE' || sub.status === 'TRIAL') {
      const graceEnd = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
      const nextRetry = new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000);
      await withTenantTransaction(company.id, 'enterRenewalGracePeriod', async (tx) => {
        await tx
          .update(subscriptions)
          .set({
            status: 'PAST_DUE',
            gracePeriodEndsAt: graceEnd,
            retryCount: 1,
            nextRetryAt: nextRetry,
            updatedAt: now,
          })
          .where(eq(subscriptions.id, sub.id));
        await tx
          .update(companies)
          .set({
            billingStatus: 'PAST_DUE',
            suspensionReason: `Renewal due (${todayStr}). Complete payment within 7-day grace period (ends ${graceEnd
              .toISOString()
              .slice(0, 10)}) to avoid suspension.`,
          })
          .where(eq(companies.id, company.id));
        await tx.insert(subscriptionHistory).values({
          id: `hist-${crypto.randomUUID().slice(0, 10)}`,
          companyId: company.id,
          subscriptionId: sub.id,
          eventType: 'RENEWAL_GRACE_PERIOD_STARTED',
          fromPlanId: sub.planId,
          toPlanId: activePlan.id,
          fromStatus: sub.status,
          toStatus: 'PAST_DUE',
          actorRole: 'BILLING_SCHEDULER',
          note: `Subscription entered 7-day PAST_DUE grace period (ends ${graceEnd
            .toISOString()
            .slice(0, 10)}).`,
        });
      });
      pastDueCount += 1;
    } else if (sub.status === 'PAST_DUE') {
      const nextRetryCount = (sub.retryCount ?? 1) + 1;
      const nextRetryAt = new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000);
      await withTenantTransaction(sub.companyId, 'bumpPastDueRetryCount', (tx) =>
        tx
          .update(subscriptions)
          .set({ retryCount: nextRetryCount, nextRetryAt, updatedAt: now })
          .where(eq(subscriptions.id, sub.id))
      );
      pastDueCount += 1;
    }
  }

  await db
    .update(systemSettings)
    .set({ lastAutomatedBillingRunAt: now.toISOString() })
    .where(eq(systemSettings.id, 'default'));

  return {
    renewedCount,
    pastDueCount,
    autoSuspendedCount,
    downgradesApplied,
    collectedAmount: Math.round(collectedAmount * 100) / 100,
  };
}

export async function scheduleDowngradeAtPeriodEndWorkflow(params: {
  companyId: string;
  targetPlanId: SubscriptionPlanId;
  targetInterval: BillingInterval;
  actorUserId: string;
  actorRole: string;
}): Promise<SubscriptionRecord> {
  const plansMap = await getPlansMapFromDb();
  const targetPlan = plansMap[params.targetPlanId];
  if (!targetPlan) {
    throw new Error('Selected package does not exist.');
  }

  return withTenantTransaction(
    params.companyId,
    'scheduleDowngradeAtPeriodEnd',
    async (tx) => {
      const activeSitesRows = await tx
        .select({ cnt: sql<number>`count(*)::int` })
        .from(projects)
        .where(and(eq(projects.companyId, params.companyId), sql`${projects.status} <> 'INACTIVE'`));
      const activeSites = activeSitesRows[0]?.cnt ?? 0;

      if (targetPlan.maxSites !== null && activeSites > targetPlan.maxSites) {
        throw new Error(
          `Cannot downgrade to ${targetPlan.name} (max ${targetPlan.maxSites} sites) while ${activeSites} active sites exist.`
        );
      }

      const subRows = await tx
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.companyId, params.companyId));
      const sub = subRows[0];
      if (!sub) {
        throw new Error('Subscription record not found.');
      }

      const [updated] = await tx
        .update(subscriptions)
        .set({
          pendingPlanId: targetPlan.id,
          pendingInterval: params.targetInterval,
          updatedAt: new Date(),
        })
        .where(eq(subscriptions.id, sub.id))
        .returning();

      await tx.insert(subscriptionHistory).values({
        id: `hist-${crypto.randomUUID().slice(0, 10)}`,
        companyId: params.companyId,
        subscriptionId: sub.id,
        eventType: 'DOWNGRADE_SCHEDULED',
        fromPlanId: sub.planId,
        toPlanId: targetPlan.id,
        fromStatus: sub.status,
        toStatus: sub.status,
        actorUserId: params.actorUserId,
        actorRole: params.actorRole,
        note: `Scheduled period-end change to ${targetPlan.name} (${params.targetInterval}) effective ${
          sub.nextBillingDate || 'next renewal date'
        }.`,
      });

      return mapSubscriptionRow(updated);
    }
  );
}

export async function settlePendingPayoutsInDb(): Promise<{
  settledCount: number;
  settledAmount: number;
}> {
  return withPlatformTransaction('settlePendingPayoutsInDb', async (tx) => {
    const bankRows = await tx.select().from(ownerBankAccounts);
    const bank = bankRows[0];
    if (!bank || !bank.autoTransferEnabled) {
      return { settledCount: 0, settledAmount: 0 };
    }

    const pendingRows = await tx
      .select()
      .from(payoutTransfers)
      .where(
        sql`${payoutTransfers.status} IN ('PENDING_BANK_REGISTRATION', 'SCHEDULED')`
      );
    const nowIso = new Date().toISOString();
    let settledCents = 0;

    for (const pt of pendingRows) {
      settledCents += pt.amountCents;
      await tx
        .update(payoutTransfers)
        .set({
          destinationBankName: bank.bankName,
          destinationAccountMasked: bank.accountNumberMasked,
          status: 'TRANSFERRED',
          settledAt: nowIso,
        })
        .where(eq(payoutTransfers.id, pt.id));
    }

    return {
      settledCount: pendingRows.length,
      settledAmount: Math.round((settledCents / 100) * 100) / 100,
    };
  });
}

export async function getSubscriptionWorkspaceDetails(companyId: string) {
  const { compRows, subRows, custRows, invRows, txRows, histRows, bankRows } =
    await withTenantTransaction(companyId, 'getSubscriptionWorkspaceDetails', async (tx) => {
      const [compR, subR, custR, invR, txR, histR, bankR] = await Promise.all([
        tx.select().from(companies).where(eq(companies.id, companyId)),
        tx.select().from(subscriptions).where(eq(subscriptions.companyId, companyId)),
        tx.select().from(customers).where(eq(customers.companyId, companyId)),
        tx
          .select()
          .from(invoices)
          .where(eq(invoices.companyId, companyId))
          .orderBy(desc(invoices.createdAt))
          .limit(30),
        tx
          .select()
          .from(paymentTransactions)
          .where(eq(paymentTransactions.companyId, companyId))
          .orderBy(desc(paymentTransactions.createdAt))
          .limit(30),
        tx
          .select()
          .from(subscriptionHistory)
          .where(eq(subscriptionHistory.companyId, companyId))
          .orderBy(desc(subscriptionHistory.createdAt))
          .limit(30),
        tx.select().from(ownerBankAccounts),
      ]);
      return {
        compRows: compR,
        subRows: subR,
        custRows: custR,
        invRows: invR,
        txRows: txR,
        histRows: histR,
        bankRows: bankR,
      };
    });

  const pf = getPayfastConfig();
  const bank = bankRows[0] ?? null;

  return {
    company: compRows[0] ?? null,
    subscription: subRows[0] ? mapSubscriptionRow(subRows[0]) : null,
    customer: custRows[0] ?? null,
    taxInvoices: invRows.map(mapInvoiceRow),
    transactions: txRows.map(mapTxRowToBillingTx),
    history: histRows.map((h) => ({
      id: h.id,
      companyId: h.companyId,
      eventType: h.eventType,
      fromPlanId: h.fromPlanId,
      toPlanId: h.toPlanId,
      fromStatus: h.fromStatus,
      toStatus: h.toStatus,
      actorRole: h.actorRole,
      note: h.note,
      createdAt: h.createdAt.toISOString(),
    })),
    gatewayStatus: {
      payfastLive: pf.live,
      payfastSandbox: pf.sandbox,
      activeProvider: (pf.live ? 'PAYFAST' : 'MANUAL_EFT') as 'PAYFAST' | 'MANUAL_EFT',
    },
    masterSettlementBank: bank
      ? {
          accountHolderName: bank.accountHolderName,
          bankName: bank.bankName,
          branchCode: bank.branchCode,
          accountType: bank.accountType,
          accountNumberMasked: bank.accountNumberMasked,
          referencePrefix: bank.referencePrefix,
        }
      : null,
  };
}

export function decryptStoredPayfastToken(
  blob: Record<string, string> | null | undefined,
  sessionSecret: string
): string {
  if (!blob) return '';
  if (typeof blob.compact === 'string') {
    return decryptStringCompact(blob.compact, sessionSecret);
  }
  return decryptJsonBlob(blob, sessionSecret);
}

export async function consumePendingCheckoutClaim(params: {
  rawClaimToken: string;
  paymentReference: string;
}): Promise<{ companyId: string; userId: string; claimedAt: Date | null } | null> {
  const tokenHash = hashCheckoutToken(params.rawClaimToken);
  const rows = await withPlatformTransaction('consumePendingCheckoutClaim', (tx) =>
    tx
      .select()
      .from(pendingCheckouts)
      .where(
        and(
          eq(pendingCheckouts.tokenHash, tokenHash),
          eq(pendingCheckouts.paymentReference, params.paymentReference)
        )
      )
  );
  const row = rows[0];
  if (!row || row.expiresAt.getTime() < Date.now()) {
    return null;
  }
  return { companyId: row.companyId, userId: row.userId, claimedAt: row.claimedAt ?? null };
}

export async function markCheckoutClaimed(rawClaimToken: string): Promise<void> {
  const tokenHash = hashCheckoutToken(rawClaimToken);
  await withPlatformTransaction('markCheckoutClaimed', (tx) =>
    tx
      .update(pendingCheckouts)
      .set({ claimedAt: new Date() })
      .where(and(eq(pendingCheckouts.tokenHash, tokenHash), sql`${pendingCheckouts.claimedAt} IS NULL`))
  );
}

export function computeUpgradeChargeCents(params: {
  currentPlan: SubscriptionPlanInfo;
  currentInterval: BillingInterval;
  targetPlan: SubscriptionPlanInfo;
  targetInterval: BillingInterval;
  sub: typeof subscriptions.$inferSelect | null;
}) {
  return calculateProratedUpgradeCents({
    currentPlan: params.currentPlan,
    currentInterval: params.currentInterval,
    targetPlan: params.targetPlan,
    targetInterval: params.targetInterval,
    periodStart: params.sub?.currentPeriodStart ?? null,
    periodEnd: params.sub?.currentPeriodEnd ?? null,
  });
}

export async function getInvoiceReceiptData(invoiceIdOrNumber: string, companyId?: string) {
  const queryFn = async (tx: Parameters<Parameters<typeof withPlatformTransaction>[1]>[0]) => {
    const rows = await tx
      .select()
      .from(invoices)
      .where(
        sql`(${invoices.id} = ${invoiceIdOrNumber} OR ${invoices.invoiceNumber} = ${invoiceIdOrNumber})`
      );
    const inv = rows[0];
    if (!inv) return null;
    if (companyId && inv.companyId !== companyId) return null;

    const [compRows, custRows] = await Promise.all([
      tx.select().from(companies).where(eq(companies.id, inv.companyId)),
      tx.select().from(customers).where(eq(customers.companyId, inv.companyId)),
    ]);
    return { inv, comp: compRows[0], cust: custRows[0] };
  };

  const result = companyId
    ? await withTenantTransaction(companyId, 'getInvoiceReceiptData', queryFn)
    : await withPlatformTransaction('getInvoiceReceiptData', queryFn);
  if (!result) return null;
  const { inv, comp, cust } = result;

  const lines = [
    '================================================================',
    'THOR_ISO ESH COMPLIANCE — SOUTH AFRICAN TAX INVOICE',
    '================================================================',
    `Invoice Number : ${inv.invoiceNumber}`,
    `Status         : ${inv.status}`,
    `Billing Period : ${inv.periodStart} to ${inv.periodEnd} (${inv.periodLabel})`,
    `Package        : ${inv.planName} (${inv.billingInterval})`,
    `Issued Date    : ${inv.createdAt.toISOString().slice(0, 10)}`,
    `Due Date       : ${inv.dueDate}`,
    `Paid At        : ${inv.paidAt ? inv.paidAt.toISOString() : 'Unpaid / Open'}`,
    '----------------------------------------------------------------',
    `Customer       : ${cust?.legalName || comp?.name || inv.companyId}`,
    `Billing Email  : ${cust?.billingEmail || 'N/A'}`,
    `Reg. Number    : ${cust?.registrationNumber || comp?.registrationNumber || 'N/A'}`,
    '----------------------------------------------------------------',
    `Subtotal (Excl. VAT) : R${(inv.subtotalCents / 100).toFixed(2)}`,
    `VAT (${inv.vatRatePercent}%)          : R${(inv.vatCents / 100).toFixed(2)}`,
    `TOTAL (Incl. VAT)    : R${(inv.totalCents / 100).toFixed(2)} ZAR`,
    '================================================================',
  ];

  return {
    invoice: mapInvoiceRow(inv),
    text: lines.join('\n'),
  };
}

