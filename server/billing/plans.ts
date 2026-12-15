import type { BillingInterval, SubscriptionPlanId, SubscriptionPlanInfo } from '../../src/types/she.ts';

export const DEFAULT_COMMERCIAL_PLANS: Record<SubscriptionPlanId, SubscriptionPlanInfo> = {
  BASIC: {
    id: 'BASIC',
    name: 'Basic Package',
    planScope: 'COMPANY',
    siteRangeLabel: '1–5 Sites',
    maxSites: 5,
    monthlyPrice: 250,
    annualPrice: 2500,
    currency: 'R',
    description:
      'Essential SHE File compliance, leading/lagging KPI tracking, and cloud backup for 1 to 5 active sites.',
    features: [
      'Up to 5 active construction sites',
      '122 SA Construction Regs 2014 SHE File checklist',
      'Live Lagging & Leading Safety KPI modules',
      'Unlimited invited contractors (free access) & mobile PWA',
    ],
  },
  STANDARD: {
    id: 'STANDARD',
    name: 'Standard Package',
    planScope: 'COMPANY',
    siteRangeLabel: '1–15 Sites',
    maxSites: 15,
    monthlyPrice: 750,
    annualPrice: 7500,
    currency: 'R',
    description:
      'Multi-site contractor governance, requirement allocation, and real-time analytics for up to 15 active sites.',
    features: [
      'Up to 15 active construction sites',
      'Per-contractor statutory requirement allocation',
      'PDF & Excel audit-ready SHE File index exports',
      'Real-time cross-site KPI trend dashboards',
    ],
  },
  UNLIMITED: {
    id: 'UNLIMITED',
    name: 'Unlimited Package',
    planScope: 'COMPANY',
    siteRangeLabel: 'Unlimited Sites',
    maxSites: null,
    monthlyPrice: 1500,
    annualPrice: 15000,
    currency: 'R',
    description:
      'Enterprise-scale compliance management across unlimited construction sites, contractors, and divisions.',
    features: [
      'Unlimited active construction sites',
      'Unlimited contractor onboarding & project assignments',
      'Executive Pro Safety Key Metrics & full audit history',
      'Priority multi-site Cloud Sync & Google Play PWA',
    ],
  },
  CONTRACTOR_PRO: {
    id: 'CONTRACTOR_PRO',
    name: 'Independent Contractor Pro',
    planScope: 'CONTRACTOR',
    siteRangeLabel: 'Independent Pro (1–3 Own Sites)',
    maxSites: 3,
    monthlyPrice: 149,
    annualPrice: 1490,
    currency: 'R',
    description:
      'Optional paid workspace for independent contractors managing their own SHE File portfolio, safety KPIs, and up to 3 sub-projects.',
    features: [
      'Independent SHE File readiness portfolio',
      'Up to 3 independent contractor work sites',
      'Audit-ready PDF SHE compliance certificates',
      'Invited company projects remain 100% free',
    ],
  },
};

export function getPlanAmountCents(
  plan: SubscriptionPlanInfo,
  interval: BillingInterval
): number {
  const zar =
    interval === 'ANNUAL'
      ? plan.annualPrice ?? plan.monthlyPrice * 10
      : plan.monthlyPrice;
  return Math.round(zar * 100);
}

/**
 * South African VAT (15%) inclusive breakdown in cents.
 * Displayed ZAR subscription price is VAT-inclusive so the customer pays the exact quoted price.
 */
export function calculateVatBreakdownCents(totalInclusiveCents: number): {
  subtotalCents: number;
  vatRatePercent: number;
  vatCents: number;
  totalCents: number;
} {
  const safeTotal = Math.max(0, Math.round(totalInclusiveCents));
  const subtotalCents = Math.round(safeTotal / 1.15);
  const vatCents = safeTotal - subtotalCents;
  return {
    subtotalCents,
    vatRatePercent: 15,
    vatCents,
    totalCents: safeTotal,
  };
}

/**
 * Computes prorated difference in ZAR cents when upgrading mid-cycle.
 * Returns at least R5.00 (PayFast minimum) or full difference when period bounds are unavailable.
 */
export function calculateProratedUpgradeCents(params: {
  currentPlan: SubscriptionPlanInfo;
  currentInterval: BillingInterval;
  targetPlan: SubscriptionPlanInfo;
  targetInterval: BillingInterval;
  periodStart: Date | null;
  periodEnd: Date | null;
  now?: Date;
}): {
  chargeCents: number;
  isUpgrade: boolean;
  proratedFraction: number;
} {
  const currentCents = getPlanAmountCents(params.currentPlan, params.currentInterval);
  const targetCents = getPlanAmountCents(params.targetPlan, params.targetInterval);

  if (targetCents <= currentCents) {
    return { chargeCents: 0, isUpgrade: false, proratedFraction: 0 };
  }

  // Switching from MONTHLY to ANNUAL charges full annual minus unused credit on current monthly cycle
  const now = params.now ?? new Date();
  if (
    params.periodStart &&
    params.periodEnd &&
    params.periodEnd.getTime() > params.periodStart.getTime() &&
    params.periodEnd.getTime() > now.getTime()
  ) {
    const totalMs = params.periodEnd.getTime() - params.periodStart.getTime();
    const remainingMs = Math.max(0, params.periodEnd.getTime() - now.getTime());
    const remainingFraction = Math.min(1, remainingMs / totalMs);

    if (params.currentInterval === 'MONTHLY' && params.targetInterval === 'ANNUAL') {
      const unusedCredit = Math.round(currentCents * remainingFraction);
      const chargeCents = Math.max(500, targetCents - unusedCredit);
      return {
        chargeCents,
        isUpgrade: true,
        proratedFraction: Math.round(remainingFraction * 1000) / 1000,
      };
    }

    const diffCents = targetCents - currentCents;
    const prorated = Math.max(500, Math.round(diffCents * remainingFraction));
    return {
      chargeCents: prorated,
      isUpgrade: true,
      proratedFraction: Math.round(remainingFraction * 1000) / 1000,
    };
  }

  return {
    chargeCents: Math.max(500, targetCents - currentCents),
    isUpgrade: true,
    proratedFraction: 1,
  };
}
