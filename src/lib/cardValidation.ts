export type CardNetworkName =
  | 'Visa'
  | 'Mastercard'
  | 'Amex'
  | 'Diners Club'
  | 'Discover'
  | 'Corporate Card';

const TEST_CARD_PREFIXES = [
  '411111',
  '424242',
  '400000',
  '401288',
  '422222',
  '555555',
  '510510',
  '222300',
  '378282',
  '371449',
  '378734',
  '305693',
  '601111',
  '601100',
  '353011',
  '356600',
];

function hasSequentialDigitRun(digits: string, minRunLength = 6): boolean {
  if (digits.length < minRunLength) return false;
  let asc = 1;
  let desc = 1;
  for (let i = 1; i < digits.length; i++) {
    const prev = Number(digits[i - 1]);
    const curr = Number(digits[i]);
    if (curr === (prev + 1) % 10) {
      asc += 1;
    } else {
      asc = 1;
    }
    if ((curr + 1) % 10 === prev) {
      desc += 1;
    } else {
      desc = 1;
    }
    if (asc >= minRunLength || desc >= minRunLength) {
      return true;
    }
  }
  return false;
}

function isLowEntropyPattern(digits: string): boolean {
  if (/^(\d)\1+$/.test(digits)) return true;
  if (/^(\d{1,3})\1+$/.test(digits)) return true;
  const distinctCount = new Set(digits.split('')).size;
  if (distinctCount < 3) return true;
  return hasSequentialDigitRun(digits, 6);
}

export function detectCardNetwork(rawDigits: string): CardNetworkName {
  const digits = rawDigits.replace(/\D/g, '');
  if (!digits) return 'Corporate Card';
  if (/^3[47]/.test(digits)) return 'Amex';
  if (/^4/.test(digits)) return 'Visa';
  if (/^(5[1-5]|222[1-9]|22[3-9]\d|2[3-6]\d{2}|27[01]\d|2720)/.test(digits)) {
    return 'Mastercard';
  }
  if (/^3(0[0-5]|[68])/.test(digits)) return 'Diners Club';
  if (/^6(?:011|5)/.test(digits)) return 'Discover';
  return 'Corporate Card';
}

export function isValidLuhn(rawDigits: string): boolean {
  const digits = rawDigits.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) return false;
  if (/^(\d)\1+$/.test(digits)) return false;

  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = Number(digits[i]);
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

export function validateRealCardNumber(rawDigits: string): {
  valid: boolean;
  network?: CardNetworkName;
  reason?: string;
} {
  const digits = rawDigits.replace(/\D/g, '');
  if (!digits) {
    return { valid: false, reason: 'Corporate card number is required.' };
  }

  const network = detectCardNetwork(digits);
  if (network === 'Corporate Card') {
    return {
      valid: false,
      reason: 'Unsupported or unrecognised card BIN/prefix. Use a real Visa, Mastercard, Amex, Diners Club, or Discover card.',
    };
  }

  if (TEST_CARD_PREFIXES.some((prefix) => digits.startsWith(prefix))) {
    return {
      valid: false,
      reason: 'Sandbox/test card numbers are blocked. Use a live bank-issued card through payment verification.',
    };
  }

  if (isLowEntropyPattern(digits)) {
    return {
      valid: false,
      reason: 'Invalid placeholder/sequential card number rejected.',
    };
  }

  if (network === 'Amex' && digits.length !== 15) {
    return { valid: false, reason: 'American Express card numbers must be exactly 15 digits.' };
  }
  if (network === 'Diners Club' && digits.length !== 14) {
    return { valid: false, reason: 'Diners Club card numbers must be exactly 14 digits.' };
  }
  if ((network === 'Visa' || network === 'Mastercard' || network === 'Discover') && digits.length !== 16) {
    return { valid: false, reason: `${network} card numbers must be exactly 16 digits.` };
  }

  if (!isValidLuhn(digits)) {
    return { valid: false, reason: 'Invalid card number (failed Luhn check digit verification).' };
  }

  return { valid: true, network };
}

interface SaBankRule {
  canonicalName: string;
  universalBranchCode: string;
  minLength: number;
  maxLength: number;
}

const SA_BANK_RULES: SaBankRule[] = [
  { canonicalName: 'FNB (First National Bank)', universalBranchCode: '250655', minLength: 10, maxLength: 11 },
  { canonicalName: 'Standard Bank', universalBranchCode: '051001', minLength: 9, maxLength: 11 },
  { canonicalName: 'Absa Bank', universalBranchCode: '632005', minLength: 9, maxLength: 10 },
  { canonicalName: 'Nedbank', universalBranchCode: '198765', minLength: 10, maxLength: 10 },
  { canonicalName: 'Capitec Business', universalBranchCode: '470010', minLength: 10, maxLength: 10 },
  { canonicalName: 'Investec Bank', universalBranchCode: '580105', minLength: 10, maxLength: 11 },
  { canonicalName: 'TymeBank', universalBranchCode: '678910', minLength: 10, maxLength: 11 },
  { canonicalName: 'Discovery Bank', universalBranchCode: '679000', minLength: 10, maxLength: 11 },
];

export function validateSouthAfricanBankAccount(params: {
  bankName: string;
  branchCode: string;
  accountNumber: string;
}): { valid: boolean; reason?: string } {
  const bankClean = params.bankName.trim();
  const branchClean = params.branchCode.replace(/\s+/g, '');
  const accountDigits = params.accountNumber.replace(/\D/g, '');

  if (!/^\d{6}$/.test(branchClean)) {
    return {
      valid: false,
      reason: 'South African universal branch codes must be exactly 6 digits (e.g. 250655 for FNB, 051001 for Standard Bank).',
    };
  }
  if (/^(\d)\1+$/.test(branchClean) || hasSequentialDigitRun(branchClean, 6)) {
    return {
      valid: false,
      reason: 'Invalid placeholder branch code rejected. Enter a valid South African bank branch code.',
    };
  }

  const matchedRule = SA_BANK_RULES.find(
    (r) =>
      r.canonicalName.toLowerCase() === bankClean.toLowerCase() ||
      bankClean.toLowerCase().includes(r.canonicalName.split(' ')[0].toLowerCase())
  );

  if (matchedRule) {
    if (branchClean !== matchedRule.universalBranchCode) {
      return {
        valid: false,
        reason: `${matchedRule.canonicalName} requires universal branch code ${matchedRule.universalBranchCode}.`,
      };
    }
    if (accountDigits.length < matchedRule.minLength || accountDigits.length > matchedRule.maxLength) {
      const lenDesc =
        matchedRule.minLength === matchedRule.maxLength
          ? `${matchedRule.minLength} digits`
          : `${matchedRule.minLength}–${matchedRule.maxLength} digits`;
      return {
        valid: false,
        reason: `${matchedRule.canonicalName} account numbers must be ${lenDesc}.`,
      };
    }
  } else {
    if (accountDigits.length < 9 || accountDigits.length > 13) {
      return {
        valid: false,
        reason: 'South African bank account numbers must be 9–13 digits.',
      };
    }
  }

  if (isLowEntropyPattern(accountDigits)) {
    return {
      valid: false,
      reason: 'Invalid dummy/sequential bank account number rejected. Enter an actual bank account number.',
    };
  }

  return { valid: true };
}

export function validateEftReference(rawRef: string): { valid: boolean; clean?: string; reason?: string } {
  const clean = rawRef.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
  if (clean.length < 6 || clean.length > 36) {
    return { valid: false, reason: 'Enter a valid bank EFT / payment reference (6–36 alphanumeric characters).' };
  }
  const digitsOnly = clean.replace(/\D/g, '');
  if (
    /^([A-Z0-9])\1+$/.test(clean) ||
    clean === '123456' ||
    clean === 'TEST123' ||
    (digitsOnly.length >= 6 && isLowEntropyPattern(digitsOnly))
  ) {
    return { valid: false, reason: 'Invalid placeholder EFT reference rejected.' };
  }
  return { valid: true, clean };
}

export function validateCardExpiry(
  monthRaw: string,
  yearRaw: string,
  now: Date = new Date()
): { valid: boolean; reason?: string; monthPadded?: string; yearFull?: string } {
  const cleanMonth = monthRaw.replace(/\D/g, '');
  const cleanYear = yearRaw.replace(/\D/g, '');
  const mm = Number(cleanMonth);
  let yy = Number(cleanYear);

  if (!cleanMonth || !Number.isInteger(mm) || mm < 1 || mm > 12) {
    return { valid: false, reason: 'Valid card expiry month (01–12) is required.' };
  }
  if (cleanYear.length === 2) {
    yy += 2000;
  }
  const currentYear = now.getUTCFullYear();
  const currentMonth = now.getUTCMonth() + 1;

  if (!cleanYear || !Number.isInteger(yy) || yy < currentYear || yy > currentYear + 20) {
    return {
      valid: false,
      reason: `Valid card expiry year (${currentYear}–${currentYear + 20}) is required.`,
    };
  }
  if (yy === currentYear && mm < currentMonth) {
    return {
      valid: false,
      reason: 'This card has expired. Enter an active card with a current or future expiry date.',
    };
  }

  return {
    valid: true,
    monthPadded: String(mm).padStart(2, '0'),
    yearFull: String(yy),
  };
}

export function validateCvv(
  cvvRaw: string,
  cardDigitsOrNetwork?: string
): { valid: boolean; reason?: string; expectedDigits: string } {
  const trimmed = cvvRaw.trim();
  const digits = trimmed.replace(/\D/g, '');
  const isAmex =
    cardDigitsOrNetwork?.toLowerCase().includes('amex') ||
    /^3[47]/.test((cardDigitsOrNetwork || '').replace(/\D/g, ''));

  const expectedDigits = isAmex ? '4' : '3–4';

  if (!/^\d+$/.test(trimmed)) {
    return {
      valid: false,
      expectedDigits,
      reason: 'CVV / CVC security code must contain digits only.',
    };
  }

  if (isAmex) {
    if (digits.length !== 4) {
      return {
        valid: false,
        expectedDigits: '4',
        reason: 'American Express cards require a 4-digit CID/CVV security code.',
      };
    }
    return { valid: true, expectedDigits: '4' };
  }

  if (cardDigitsOrNetwork && /^\d{13,19}$/.test(cardDigitsOrNetwork.replace(/\D/g, ''))) {
    if (digits.length !== 3) {
      return {
        valid: false,
        expectedDigits: '3',
        reason: 'Enter the 3-digit CVV / CVC verification number printed on the back of your card.',
      };
    }
    return { valid: true, expectedDigits: '3' };
  }

  if (digits.length < 3 || digits.length > 4) {
    return {
      valid: false,
      expectedDigits,
      reason: 'Enter the 3- or 4-digit CVV / CVC card verification code.',
    };
  }

  return { valid: true, expectedDigits };
}
