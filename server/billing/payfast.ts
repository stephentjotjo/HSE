import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';

export interface PayfastConfig {
  merchantId: string;
  merchantKey: string;
  passphrase: string;
  sandbox: boolean;
  live: boolean;
  processUrl: string;
  validateUrl: string;
  apiBaseUrl: string;
}

export function getPayfastConfig(): PayfastConfig {
  const merchantId = (process.env.PAYFAST_MERCHANT_ID || '').trim();
  const merchantKey = (process.env.PAYFAST_MERCHANT_KEY || '').trim();
  const passphrase = (process.env.PAYFAST_PASSPHRASE || '').trim();
  const sandbox = String(process.env.PAYFAST_SANDBOX || 'false').toLowerCase() === 'true';
  const live = Boolean(merchantId && merchantKey);
  const host = sandbox ? 'sandbox.payfast.co.za' : 'www.payfast.co.za';

  return {
    merchantId,
    merchantKey,
    passphrase,
    sandbox,
    live,
    processUrl: `https://${host}/eng/process`,
    validateUrl: `https://${host}/eng/query/validate`,
    apiBaseUrl: 'https://api.payfast.co.za',
  };
}

/**
 * Matches PHP urlencode() used by PayFast signature specification:
 * spaces -> '+', uppercase hex '%XX', encodes '!' '*' '(' ')'
 */
export function payfastUrlEncode(value: string): string {
  return encodeURIComponent(value)
    .replace(/%20/g, '+')
    .replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * Builds parameter string from ordered key-value entries excluding empty values and signature.
 * Appends passphrase when configured.
 */
export function buildPayfastParamString(
  entries: Array<[string, string]>,
  passphrase?: string
): string {
  const pairs: string[] = [];
  for (const [key, rawVal] of entries) {
    if (key === 'signature') continue;
    const val = String(rawVal ?? '').trim();
    if (val === '') continue;
    pairs.push(`${key}=${payfastUrlEncode(val)}`);
  }
  if (passphrase && passphrase.trim() !== '') {
    pairs.push(`passphrase=${payfastUrlEncode(passphrase.trim())}`);
  }
  return pairs.join('&');
}

export function generatePayfastSignature(
  entries: Array<[string, string]>,
  passphrase?: string
): { paramString: string; signature: string } {
  const paramString = buildPayfastParamString(entries, passphrase);
  const signature = crypto.createHash('md5').update(paramString).digest('hex');
  return { paramString, signature };
}

export function buildPayfastCheckoutUrl(params: {
  config: PayfastConfig;
  returnUrl: string;
  cancelUrl: string;
  notifyUrl: string;
  firstName: string;
  lastName?: string;
  emailAddress: string;
  paymentReference: string;
  amountZar: number;
  itemName: string;
  itemDescription?: string;
  companyId: string;
  planId: string;
  billingInterval: string;
  purpose: string;
  enableAdhocTokenization?: boolean;
}): { checkoutUrl: string; signature: string; payload: Record<string, string> } {
  const amountFormatted = params.amountZar.toFixed(2);
  const orderedEntries: Array<[string, string]> = [
    ['merchant_id', params.config.merchantId],
    ['merchant_key', params.config.merchantKey],
    ['return_url', params.returnUrl],
    ['cancel_url', params.cancelUrl],
    ['notify_url', params.notifyUrl],
    ['name_first', params.firstName.slice(0, 100)],
    ...(params.lastName ? [['name_last', params.lastName.slice(0, 100)] as [string, string]] : []),
    ['email_address', params.emailAddress.slice(0, 100)],
    ['m_payment_id', params.paymentReference.slice(0, 100)],
    ['amount', amountFormatted],
    ['item_name', params.itemName.slice(0, 100)],
    ...(params.itemDescription
      ? [['item_description', params.itemDescription.slice(0, 255)] as [string, string]]
      : []),
    ['custom_str1', params.companyId.slice(0, 255)],
    ['custom_str2', params.planId.slice(0, 255)],
    ['custom_str3', params.billingInterval.slice(0, 255)],
    ['custom_str4', params.purpose.slice(0, 255)],
    ...(params.enableAdhocTokenization
      ? [['subscription_type', '2'] as [string, string]]
      : []),
  ];

  const { signature } = generatePayfastSignature(orderedEntries, params.config.passphrase);
  const finalEntries: Array<[string, string]> = [...orderedEntries, ['signature', signature]];
  const query = finalEntries
    .map(([k, v]) => `${k}=${payfastUrlEncode(v)}`)
    .join('&');

  return {
    checkoutUrl: `${params.config.processUrl}?${query}`,
    signature,
    payload: Object.fromEntries(finalEntries),
  };
}

/**
 * Parses application/x-www-form-urlencoded raw body preserving original key order
 * (critical for PayFast ITN signature matching).
 */
export function parsePayfastRawBodyOrdered(rawBody: string): Array<[string, string]> {
  const sp = new URLSearchParams(rawBody);
  const entries: Array<[string, string]> = [];
  for (const [k, v] of sp.entries()) {
    entries.push([k, v]);
  }
  return entries;
}

function ipToLong(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (const p of parts) {
    const octet = Number(p);
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) return null;
    num = (num << 8) + octet;
  }
  return num >>> 0;
}

function isIpInCidr(ip: string, cidr: string): boolean {
  const [range, bitsStr] = cidr.split('/');
  const bits = Number(bitsStr);
  const ipLong = ipToLong(ip);
  const rangeLong = ipToLong(range);
  if (ipLong === null || rangeLong === null || !Number.isInteger(bits)) return false;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ipLong & mask) === (rangeLong & mask);
}

const PAYFAST_VALID_HOSTS = [
  'www.payfast.co.za',
  'sandbox.payfast.co.za',
  'w1w.payfast.co.za',
  'w2w.payfast.co.za',
];

const PAYFAST_OFFICIAL_CIDRS = [
  '197.97.145.144/28',
  '41.74.179.192/27',
  '102.216.36.0/28',
  '102.216.36.128/28',
  '144.126.193.139/32',
];

export async function isPayfastValidIp(rawIp: string): Promise<boolean> {
  const normalized = rawIp.replace(/^::ffff:/, '').trim();
  if (!net.isIPv4(normalized)) return false;

  if (PAYFAST_OFFICIAL_CIDRS.some((cidr) => isIpInCidr(normalized, cidr))) {
    return true;
  }

  const resolvedIps = new Set<string>();
  await Promise.all(
    PAYFAST_VALID_HOSTS.map(async (host) => {
      try {
        const records = await dns.lookup(host, { all: true });
        for (const r of records) {
          resolvedIps.add(r.address);
        }
      } catch {
        // ignore DNS failures on individual mirror hosts
      }
    })
  );

  return resolvedIps.has(normalized);
}

export async function validatePayfastItnWithServer(
  validateUrl: string,
  paramStringWithoutPassphrase: string,
  fetchImpl: typeof fetch = fetch
): Promise<boolean> {
  const res = await fetchImpl(validateUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: paramStringWithoutPassphrase,
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) return false;
  const text = (await res.text()).trim();
  return text === 'VALID';
}

export interface PayfastItnVerificationDeps {
  verifyIp?: (ip: string) => Promise<boolean>;
  validateServer?: (validateUrl: string, paramString: string) => Promise<boolean>;
}

export async function verifyPayfastItn(params: {
  orderedEntries: Array<[string, string]>;
  sourceIp: string;
  expectedAmountCents: number;
  config: PayfastConfig;
  deps?: PayfastItnVerificationDeps;
}): Promise<{
  ok: boolean;
  reason?: string;
  signatureValid: boolean;
  ipValid: boolean;
  amountValid: boolean;
  serverValidated: boolean;
  data: Record<string, string>;
}> {
  const data: Record<string, string> = Object.fromEntries(params.orderedEntries);
  const receivedSig = (data.signature || '').trim().toLowerCase();

  // Check 1: Signature verification
  const { signature: expectedSig } = generatePayfastSignature(
    params.orderedEntries,
    params.config.passphrase
  );
  const sigBufA = Buffer.from(receivedSig);
  const sigBufB = Buffer.from(expectedSig.toLowerCase());
  const signatureValid =
    receivedSig.length === 32 &&
    sigBufA.length === sigBufB.length &&
    crypto.timingSafeEqual(sigBufA, sigBufB);

  if (!signatureValid) {
    return {
      ok: false,
      reason: 'PayFast ITN signature mismatch.',
      signatureValid: false,
      ipValid: false,
      amountValid: false,
      serverValidated: false,
      data,
    };
  }

  // Check 2: Source IP / PayFast domain allowlist verification
  const ipVerifier = params.deps?.verifyIp ?? isPayfastValidIp;
  const ipValid = await ipVerifier(params.sourceIp);
  if (!ipValid) {
    return {
      ok: false,
      reason: `PayFast ITN rejected from unauthorized IP (${params.sourceIp}).`,
      signatureValid: true,
      ipValid: false,
      amountValid: false,
      serverValidated: false,
      data,
    };
  }

  // Check 3: Merchant ID & exact ZAR gross amount check
  const merchantMatch =
    !params.config.merchantId ||
    data.merchant_id === params.config.merchantId;
  const grossCents = Math.round(Number(data.amount_gross || '0') * 100);
  const amountValid =
    merchantMatch && Number.isFinite(grossCents) && grossCents === params.expectedAmountCents;

  if (!amountValid) {
    return {
      ok: false,
      reason: `PayFast amount or merchant mismatch (expected ${params.expectedAmountCents}c, received ${grossCents}c).`,
      signatureValid: true,
      ipValid: true,
      amountValid: false,
      serverValidated: false,
      data,
    };
  }

  // Check 4: Server-to-server PayFast validation handshake
  const paramStringForValidate = buildPayfastParamString(params.orderedEntries);
  const serverValidator =
    params.deps?.validateServer ??
    ((url, body) => validatePayfastItnWithServer(url, body));

  let serverValidated = false;
  try {
    serverValidated = await serverValidator(params.config.validateUrl, paramStringForValidate);
  } catch {
    serverValidated = false;
  }

  if (!serverValidated) {
    return {
      ok: false,
      reason: 'PayFast server-to-server validation returned non-VALID response.',
      signatureValid: true,
      ipValid: true,
      amountValid: true,
      serverValidated: false,
      data,
    };
  }

  return {
    ok: true,
    signatureValid: true,
    ipValid: true,
    amountValid: true,
    serverValidated: true,
    data,
  };
}

export function signPayfastApiHeaders(
  headers: Record<string, string>,
  body: Record<string, string>,
  passphrase?: string
): string {
  const combined: Record<string, string> = { ...headers, ...body };
  if (passphrase && passphrase.trim() !== '') {
    combined.passphrase = passphrase.trim();
  }
  const sortedKeys = Object.keys(combined).sort();
  const str = sortedKeys
    .filter((k) => combined[k] !== undefined && combined[k] !== '')
    .map((k) => `${k}=${payfastUrlEncode(combined[k])}`)
    .join('&');
  return crypto.createHash('md5').update(str).digest('hex');
}

export async function chargePayfastAdhocToken(params: {
  token: string;
  amountCents: number;
  itemName: string;
  mPaymentId: string;
  config: PayfastConfig;
  fetchImpl?: typeof fetch;
}): Promise<{
  success: boolean;
  gatewayTransactionId?: string;
  responseCode?: string;
  reason?: string;
}> {
  if (!params.config.live) {
    return { success: false, reason: 'PayFast merchant credentials are not configured.' };
  }
  const timestamp = new Date().toISOString().slice(0, 19);
  const headersBase: Record<string, string> = {
    'merchant-id': params.config.merchantId,
    version: 'v1',
    timestamp,
  };
  const bodyObj: Record<string, string> = {
    amount: String(params.amountCents),
    item_name: params.itemName.slice(0, 100),
    m_payment_id: params.mPaymentId,
  };
  const signature = signPayfastApiHeaders(headersBase, bodyObj, params.config.passphrase);
  const url = `${params.config.apiBaseUrl}/subscriptions/${encodeURIComponent(params.token)}/adhoc${
    params.config.sandbox ? '?testing=true' : ''
  }`;

  const fetchFn = params.fetchImpl ?? fetch;
  try {
    const res = await fetchFn(url, {
      method: 'POST',
      headers: {
        ...headersBase,
        signature,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(bodyObj).toString(),
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await res.json()) as {
      code?: number;
      status?: string;
      data?: { response?: boolean; message?: string; pf_payment_id?: string | number };
    };
    if (res.ok && json.data?.response === true) {
      return {
        success: true,
        gatewayTransactionId: String(json.data.pf_payment_id || params.mPaymentId),
        responseCode: String(json.code || res.status),
      };
    }
    return {
      success: false,
      responseCode: String(json.code || res.status),
      reason: json.data?.message || json.status || 'PayFast ad-hoc charge declined.',
    };
  } catch (err) {
    return {
      success: false,
      reason: err instanceof Error ? err.message : 'Unable to reach PayFast API.',
    };
  }
}
