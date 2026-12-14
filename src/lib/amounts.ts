/**
 * Decimal-string amount handling for the send forms.
 *
 * A send form must never change the amount a wallet signs because a JavaScript float rounded it,
 * so every value is converted from its decimal string to the chain's base unit with BigInt maths,
 * and checked for precision, range and the chain's minimum before a transaction is built.
 */

/** Why an amount string could not be used for a transfer. */
export type AmountProblem =
  | 'empty'
  | 'invalid'
  | 'too-many-decimals'
  | 'below-minimum'
  | 'overflow';

/** What a chain accepts, in base units. */
export interface AmountLimits {
  /** Decimal places the smallest unit implies: 9 for lamports, 8 for shannons. */
  decimals: number;
  /** Smallest amount a transfer may carry, in base units. */
  minBaseUnits: bigint;
  /** Largest amount the chain accepts, in base units. */
  maxBaseUnits: bigint;
}

/** A parsed amount, or the reason the input was rejected. */
export type ParsedAmount =
  | { ok: true; baseUnits: bigint; display: string }
  | { ok: false; problem: AmountProblem };

/** A plain decimal: digits, one optional point, digits. No sign, exponent, comma or separator. */
const PLAIN_DECIMAL = /^\d*(?:\.\d*)?$/;

/** Lamports in one SOL. */
export const LAMPORTS_PER_SOL = 1_000_000_000n;

/** Shannons in one CKB. */
export const SHANNONS_PER_CKB = 100_000_000n;

/** Smallest SOL transfer: one lamport. */
export const SOL_AMOUNT_LIMITS: AmountLimits = {
  decimals: 9,
  minBaseUnits: 1n,
  maxBaseUnits: 2n ** 64n - 1n,
};

/**
 * CKB limits. A stealth cell needs at least ~94.5 CKB of capacity, so the form has always
 * required 95 CKB; the minimum is expressed here in shannons so it is checked without a float.
 */
export const CKB_AMOUNT_LIMITS: AmountLimits = {
  decimals: 8,
  minBaseUnits: 95n * SHANNONS_PER_CKB,
  maxBaseUnits: 2n ** 64n - 1n,
};

/** Formats base units as the shortest exact decimal string with at most `decimals` places. */
export function formatBaseUnits(baseUnits: bigint, decimals: number): string {
  const negative = baseUnits < 0n;
  const digits = (negative ? -baseUnits : baseUnits).toString().padStart(decimals + 1, '0');
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = decimals > 0 ? digits.slice(digits.length - decimals).replace(/0+$/, '') : '';
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

/**
 * Converts an amount typed into a send form into the chain's base units.
 *
 * Rejects input that is empty, not a plain decimal, carries more decimals than the chain
 * supports, is below the chain's minimum, or exceeds what the chain can carry. The returned
 * `display` value is the shortest exact form of `baseUnits`, so the amount shown, simulated and
 * signed all come from the same integer.
 */
export function parseAmount(input: string, limits: AmountLimits): ParsedAmount {
  const text = input.trim();
  if (!text) return { ok: false, problem: 'empty' };
  if (!PLAIN_DECIMAL.test(text)) return { ok: false, problem: 'invalid' };

  const [whole = '', fraction = ''] = text.split('.');
  if (fraction.length > limits.decimals) return { ok: false, problem: 'too-many-decimals' };

  const digits = `${whole || '0'}${fraction.padEnd(limits.decimals, '0')}`.replace(/^0+(?=\d)/, '');
  let baseUnits: bigint;
  try {
    baseUnits = BigInt(digits);
  } catch {
    return { ok: false, problem: 'invalid' };
  }

  if (baseUnits > limits.maxBaseUnits) return { ok: false, problem: 'overflow' };
  if (baseUnits < limits.minBaseUnits) return { ok: false, problem: 'below-minimum' };
  return { ok: true, baseUnits, display: formatBaseUnits(baseUnits, limits.decimals) };
}
