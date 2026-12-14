import { describe, expect, it } from 'vitest';
import { CKB_AMOUNT_LIMITS, SOL_AMOUNT_LIMITS, formatBaseUnits, parseAmount } from './amounts';

describe('parseAmount', () => {
  it('converts the smallest supported unit exactly on both chains', () => {
    expect(parseAmount('0.000000001', SOL_AMOUNT_LIMITS)).toEqual({
      ok: true,
      baseUnits: 1n,
      display: '0.000000001',
    });
    expect(parseAmount('95', CKB_AMOUNT_LIMITS)).toEqual({
      ok: true,
      baseUnits: 9_500_000_000n,
      display: '95',
    });
  });

  it('matches the float conversion for amounts a float happens to round correctly', () => {
    // 0.1 + 0.2 style values are where parseFloat drifts; the decimal path stays exact.
    for (const value of ['1', '0.5', '12.345678901', '0.000000001']) {
      const parsed = parseAmount(value, SOL_AMOUNT_LIMITS);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) expect(parsed.baseUnits).toBe(BigInt(Math.round(Number(value) * 1e9)));
    }
    expect(parseAmount('0.30000000000000004', SOL_AMOUNT_LIMITS).ok).toBe(false);
  });

  it('rejects more decimals than the chain supports', () => {
    expect(parseAmount('0.0000000001', SOL_AMOUNT_LIMITS)).toEqual({
      ok: false,
      problem: 'too-many-decimals',
    });
    expect(parseAmount('95.000000001', CKB_AMOUNT_LIMITS)).toEqual({
      ok: false,
      problem: 'too-many-decimals',
    });
  });

  it('rejects negative, signed, exponent, grouped and empty input', () => {
    for (const value of ['-1', '+1', '1e3', '1,000', '1 000', 'abc', '', '   ']) {
      const parsed = parseAmount(value, SOL_AMOUNT_LIMITS);
      expect(parsed.ok).toBe(false);
    }
  });

  it('rejects amounts below the minimum before a transaction is built', () => {
    expect(parseAmount('0', SOL_AMOUNT_LIMITS)).toEqual({ ok: false, problem: 'below-minimum' });
    expect(parseAmount('0.000000000', SOL_AMOUNT_LIMITS)).toEqual({
      ok: false,
      problem: 'below-minimum',
    });
    expect(parseAmount('94.99999999', CKB_AMOUNT_LIMITS)).toEqual({
      ok: false,
      problem: 'below-minimum',
    });
    expect(parseAmount('95.00000000', CKB_AMOUNT_LIMITS).ok).toBe(true);
  });

  it('rejects an amount over the chain maximum', () => {
    // 2^64 - 1 lamports is the largest a Solana instruction can carry; one lamport more is not.
    expect(parseAmount('18446744073.709551616', SOL_AMOUNT_LIMITS)).toEqual({
      ok: false,
      problem: 'overflow',
    });
    expect(parseAmount('18446744073.709551615', SOL_AMOUNT_LIMITS)).toEqual({
      ok: true,
      baseUnits: 18_446_744_073_709_551_615n,
      display: '18446744073.709551615',
    });
  });

  it('accepts the forms a keyboard produces without changing the value', () => {
    expect(parseAmount(' 95 ', CKB_AMOUNT_LIMITS)).toEqual({
      ok: true,
      baseUnits: 9_500_000_000n,
      display: '95',
    });
    expect(parseAmount('.5', SOL_AMOUNT_LIMITS)).toEqual({
      ok: true,
      baseUnits: 500_000_000n,
      display: '0.5',
    });
    expect(parseAmount('1.', SOL_AMOUNT_LIMITS)).toEqual({
      ok: true,
      baseUnits: 1_000_000_000n,
      display: '1',
    });
  });
});

describe('formatBaseUnits', () => {
  it('round-trips every value parseAmount accepts', () => {
    for (const value of ['1', '0.5', '12.345678901', '0.000000001', '123456.789']) {
      const parsed = parseAmount(value, SOL_AMOUNT_LIMITS);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) continue;
      const again = parseAmount(parsed.display, SOL_AMOUNT_LIMITS);
      expect(again.ok && again.baseUnits).toBe(parsed.baseUnits);
    }
  });
});
