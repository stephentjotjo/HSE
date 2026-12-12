export type CardNetworkName =
  | 'Visa'
  | 'Mastercard'
  | 'Amex'
  | 'Diners Club'
  | 'Discover'
  | 'Corporate Card';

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
