/**
 * Exact decimal-string to base-unit conversion for send forms.
 *
 * Amounts are parsed as strings and scaled with bigint arithmetic so the value a
 * user types is the value the wallet signs. Floating point is never involved.
 */

export const U64_MAX = (1n << 64n) - 1n;

export interface AmountSpec {
  /** Ticker shown in error messages, e.g. "SOL". */
  unit: string;
  /** Number of fractional digits of the smallest unit. */
  decimals: number;
  /** Smallest accepted amount in base units (inclusive). */
  min: bigint;
  /** Largest accepted amount in base units (inclusive). */
  max: bigint;
}

export type AmountErrorCode =
  | 'empty'
  | 'invalid'
  | 'negative'
  | 'precision'
  | 'belowMinimum'
  | 'overflow';

export type AmountParseResult =
  | { ok: true; baseUnits: bigint }
  | { ok: false; code: AmountErrorCode };

/** 1 SOL = 10^9 lamports. Lamports are a u64 on-chain. */
export const SOLANA_DECIMALS = 9;

/**
 * Rent-exempt minimum for a zero-data system account
 * ((128 bytes of account overhead) * 3480 lamports/byte-year * 2 years).
 * A transfer that leaves a fresh stealth account below this is rejected by the runtime.
 */
export const SOLANA_MIN_LAMPORTS = 890_880n;

export const SOLANA_AMOUNT: AmountSpec = {
  unit: 'SOL',
  decimals: SOLANA_DECIMALS,
  min: SOLANA_MIN_LAMPORTS,
  max: U64_MAX,
};

/** 1 CKB = 10^8 shannons. Cell capacity is a u64 on-chain. */
export const CKB_DECIMALS = 8;

/** Minimum stealth cell capacity accepted by the send form (95 CKB). */
export const CKB_MIN_SHANNONS = 95n * 10n ** BigInt(CKB_DECIMALS);

export const CKB_AMOUNT: AmountSpec = {
  unit: 'CKB',
  decimals: CKB_DECIMALS,
  min: CKB_MIN_SHANNONS,
  max: U64_MAX,
};

const DECIMAL_PATTERN = /^(\d*)(?:\.(\d*))?$/;

/**
 * Converts a user-entered decimal string such as "1.5" into base units.
 *
 * Accepts plain decimal notation only: digits with an optional single ".".
 * Signs, exponents, separators and whitespace inside the number are rejected.
 * Leading and trailing whitespace is trimmed.
 */
export function parseAmount(input: string, spec: AmountSpec): AmountParseResult {
  const value = input.trim();
  if (value === '') return { ok: false, code: 'empty' };
  if (value.startsWith('-')) return { ok: false, code: 'negative' };

  const match = DECIMAL_PATTERN.exec(value);
  if (!match) return { ok: false, code: 'invalid' };

  const whole = match[1];
  const fraction = match[2] ?? '';
  if (whole === '' && fraction === '') return { ok: false, code: 'invalid' };

  const significantFraction = fraction.replace(/0+$/, '');
  if (significantFraction.length > spec.decimals) return { ok: false, code: 'precision' };

  const scale = 10n ** BigInt(spec.decimals);
  const baseUnits =
    BigInt(whole || '0') * scale + BigInt(significantFraction.padEnd(spec.decimals, '0') || '0');

  if (baseUnits > spec.max) return { ok: false, code: 'overflow' };
  if (baseUnits < spec.min) return { ok: false, code: 'belowMinimum' };

  return { ok: true, baseUnits };
}

/** Formats base units back into a plain decimal string without trailing zeros. */
export function formatAmount(baseUnits: bigint, decimals: number): string {
  if (baseUnits < 0n) throw new RangeError('Amount cannot be negative');
  const scale = 10n ** BigInt(decimals);
  const whole = baseUnits / scale;
  const fraction = (baseUnits % scale).toString().padStart(decimals, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

/** Arguments for the shared `amount.*` translation keys. */
export function amountErrorParams(spec: AmountSpec): Record<string, string | number> {
  return {
    unit: spec.unit,
    decimals: spec.decimals,
    min: formatAmount(spec.min, spec.decimals),
    max: formatAmount(spec.max, spec.decimals),
  };
}
