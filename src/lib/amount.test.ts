import { describe, expect, it } from 'vitest';
import { ccc } from '@ckb-ccc/ccc';
import { PublicKey, Transaction, TransactionInstruction } from '@solana/web3.js';
import * as solanaSdk from '@wraith-protocol/sdk/chains/solana';
import * as ckbSdk from '@wraith-protocol/sdk/chains/ckb';
import {
  amountErrorParams,
  CKB_AMOUNT,
  CKB_MIN_SHANNONS,
  formatAmount,
  parseAmount,
  SOLANA_AMOUNT,
  SOLANA_MIN_LAMPORTS,
  U64_MAX,
  type AmountSpec,
} from '@/lib/amount';
import { buildCkbSendIntent, buildSolanaSendIntent, describeIntent } from '@/lib/txIntent';

const ANY: AmountSpec = { unit: 'TOK', decimals: 9, min: 1n, max: U64_MAX };

function baseUnits(input: string, spec: AmountSpec = ANY): bigint {
  const result = parseAmount(input, spec);
  if (!result.ok) throw new Error(`expected ${input} to parse, got ${result.code}`);
  return result.baseUnits;
}

function errorCode(input: string, spec: AmountSpec = ANY) {
  const result = parseAmount(input, spec);
  return result.ok ? null : result.code;
}

describe('parseAmount', () => {
  it('converts the smallest unit exactly', () => {
    expect(baseUnits('0.000000001')).toBe(1n);
    expect(baseUnits('0.00000001', { ...ANY, decimals: 8 })).toBe(1n);
  });

  it('converts values that are inexact in binary floating point', () => {
    expect(baseUnits('0.1')).toBe(100_000_000n);
    expect(baseUnits('0.3')).toBe(300_000_000n);
    expect(baseUnits('1.005')).toBe(1_005_000_000n);
    expect(baseUnits('4.35')).toBe(4_350_000_000n);
    expect(baseUnits('123456789.123456789')).toBe(123_456_789_123_456_789n);
  });

  it('keeps precision where parseFloat * 1e9 drifts', () => {
    const input = '9007199.254740993';
    expect(BigInt(Math.round(parseFloat(input) * 1e9))).not.toBe(9_007_199_254_740_993n);
    expect(baseUnits(input)).toBe(9_007_199_254_740_993n);
  });

  it('accepts plain decimal shapes and trims surrounding whitespace', () => {
    expect(baseUnits('1')).toBe(1_000_000_000n);
    expect(baseUnits('1.')).toBe(1_000_000_000n);
    expect(baseUnits('.5')).toBe(500_000_000n);
    expect(baseUnits('007.5')).toBe(7_500_000_000n);
    expect(baseUnits('  2.25  ')).toBe(2_250_000_000n);
    expect(baseUnits('1.500000000')).toBe(1_500_000_000n);
  });

  it('rejects excess decimal places instead of rounding', () => {
    expect(errorCode('0.0000000001')).toBe('precision');
    expect(errorCode('1.0000000005')).toBe('precision');
    expect(errorCode('1.500000000000')).toBe('precision');
    expect(errorCode('1.0000000000')).toBe('precision');
    expect(errorCode('0.0000000000')).toBe('precision');
    expect(errorCode('0.000000001', { ...ANY, decimals: 8 })).toBe('precision');
  });

  it('rejects negative values', () => {
    expect(errorCode('-1')).toBe('negative');
    expect(errorCode('-0.000000001')).toBe('negative');
    expect(errorCode(' -5 ')).toBe('negative');
  });

  it('rejects empty and malformed input', () => {
    expect(errorCode('')).toBe('empty');
    expect(errorCode('   ')).toBe('empty');
    for (const input of [
      '.',
      'abc',
      '1e9',
      '1e-9',
      '+1',
      '1,5',
      '1.2.3',
      '1 000',
      '0x10',
      'NaN',
      'Infinity',
    ]) {
      expect(errorCode(input), input).toBe('invalid');
    }
  });

  it('rejects values above the u64 range', () => {
    expect(baseUnits('18446744073.709551615')).toBe(U64_MAX);
    expect(errorCode('18446744073.709551616')).toBe('overflow');
    expect(errorCode('99999999999999999999999')).toBe('overflow');
  });

  it('rejects values below the minimum', () => {
    expect(errorCode('0')).toBe('belowMinimum');
    expect(errorCode('0.0')).toBe('belowMinimum');
    expect(errorCode('0.5', { ...ANY, min: 1_000_000_000n })).toBe('belowMinimum');
    expect(baseUnits('1', { ...ANY, min: 1_000_000_000n })).toBe(1_000_000_000n);
  });
});

describe('formatAmount', () => {
  it('round-trips parsed values', () => {
    for (const input of ['0.000000001', '0.1', '1', '1.5', '18446744073.709551615']) {
      expect(formatAmount(baseUnits(input), 9)).toBe(input);
    }
  });

  it('provides human-readable bounds for error messages', () => {
    expect(amountErrorParams(SOLANA_AMOUNT)).toMatchObject({
      unit: 'SOL',
      decimals: 9,
      min: '0.00089088',
    });
    expect(amountErrorParams(CKB_AMOUNT)).toMatchObject({ unit: 'CKB', decimals: 8, min: '95' });
  });
});

describe('Solana send amount boundaries', () => {
  const keys = solanaSdk.deriveStealthKeys(new Uint8Array(64).fill(7));
  const metaAddress = solanaSdk.encodeStealthMetaAddress(keys.spendingPubKey, keys.viewingPubKey);
  const sender = new PublicKey(new Uint8Array(32).fill(3)).toBase58();
  const blockhash = new PublicKey(new Uint8Array(32).fill(9)).toBase58();

  function buildSend(input: string) {
    const parsed = parseAmount(input, SOLANA_AMOUNT);
    if (!parsed.ok) throw new Error(parsed.code);
    const lamports = parsed.baseUnits;
    const result = solanaSdk.buildSendSol({
      recipientMetaAddress: metaAddress,
      amount: lamports,
      senderPubkey: sender,
    });
    const ix = result.instruction;
    const tx = new Transaction({
      feePayer: new PublicKey(sender),
      blockhash,
      lastValidBlockHeight: 1,
    }).add(
      new TransactionInstruction({
        programId: new PublicKey(ix.programId),
        keys: ix.keys.map((k) => ({
          pubkey: new PublicKey(k.pubkey),
          isSigner: k.isSigner,
          isWritable: k.isWritable,
        })),
        data: Buffer.from(ix.data),
      }),
    );
    const intent = buildSolanaSendIntent({
      network: 'solana:devnet',
      account: sender,
      stealthAddress: result.stealthAddress,
      lamports,
      recentBlockhash: blockhash,
      programId: ix.programId,
      instructionData: Buffer.from(ix.data).toString('hex'),
    });
    const message = Transaction.from(
      tx.serialize({ requireAllSignatures: false, verifySignatures: false }),
    );
    return {
      lamports,
      displayed: describeIntent(intent).find((field) => field.label === 'Amount')?.value,
      simulated: Buffer.from(ix.data).readBigUInt64LE(8),
      submitted: message.instructions[0].data.readBigUInt64LE(8),
    };
  }

  it.each([
    ['0.00089088', SOLANA_MIN_LAMPORTS],
    ['0.000890881', SOLANA_MIN_LAMPORTS + 1n],
    ['0.1', 100_000_000n],
    ['1.000000001', 1_000_000_001n],
    ['18446744073.709551615', U64_MAX],
  ])('keeps %s SOL identical from display to submission', (input, expected) => {
    const amounts = buildSend(input);
    expect(amounts.lamports).toBe(expected);
    expect(amounts.displayed).toBe(expected.toString());
    expect(amounts.simulated).toBe(expected);
    expect(amounts.submitted).toBe(expected);
  });

  it('fails before signing for invalid amounts', () => {
    expect(errorCode('0.000890879', SOLANA_AMOUNT)).toBe('belowMinimum');
    expect(errorCode('0.0000000001', SOLANA_AMOUNT)).toBe('precision');
    expect(errorCode('1.500000000000', SOLANA_AMOUNT)).toBe('precision');
    expect(errorCode('-0.1', SOLANA_AMOUNT)).toBe('negative');
    expect(errorCode('18446744073.709551616', SOLANA_AMOUNT)).toBe('overflow');
  });
});

describe('CKB send amount boundaries', () => {
  const keys = ckbSdk.deriveStealthKeys(`0x${'11'.repeat(65)}`);
  const metaAddress = ckbSdk.encodeStealthMetaAddress(keys.spendingPubKey, keys.viewingPubKey);
  const lockCodeHash = ckbSdk.getDeployment('ckb').contracts.stealthLockCodeHash;

  function buildCell(input: string) {
    const parsed = parseAmount(input, CKB_AMOUNT);
    if (!parsed.ok) throw new Error(parsed.code);
    const capacityShannons = parsed.baseUnits;
    const decoded = ckbSdk.decodeStealthMetaAddress(metaAddress);
    const stealth = ckbSdk.generateStealthAddress(decoded.spendingPubKey, decoded.viewingPubKey);
    const tx = ccc.Transaction.from({
      outputs: [
        {
          lock: { codeHash: lockCodeHash, hashType: 'data2', args: stealth.lockArgs },
          capacity: capacityShannons,
        },
      ],
      outputsData: ['0x'],
    });
    const intent = buildCkbSendIntent({
      network: 'ckb:testnet',
      account: 'ckt1-test-account',
      stealthPubKey: stealth.stealthPubKey,
      lockArgs: stealth.lockArgs,
      lockCodeHash,
      capacityShannons,
      feeShannons: 1000n,
      txHash: tx.hash(),
    });
    const submitted = ccc.Transaction.fromBytes(tx.toBytes());
    return {
      capacityShannons,
      displayed: describeIntent(intent).find((field) => field.label === 'Amount')?.value,
      simulated: tx.outputs[0].capacity,
      submitted: submitted.outputs[0].capacity,
    };
  }

  it.each([
    ['95', CKB_MIN_SHANNONS],
    ['95.00000001', CKB_MIN_SHANNONS + 1n],
    ['100.1', 10_010_000_000n],
    ['184467440737.09551615', U64_MAX],
  ])('keeps %s CKB identical from display to submission', (input, expected) => {
    const amounts = buildCell(input);
    expect(amounts.capacityShannons).toBe(expected);
    expect(amounts.displayed).toBe(expected.toString());
    expect(amounts.simulated).toBe(expected);
    expect(amounts.submitted).toBe(expected);
  });

  it('fails before signing for invalid amounts', () => {
    expect(errorCode('94.99999999', CKB_AMOUNT)).toBe('belowMinimum');
    expect(errorCode('95.000000001', CKB_AMOUNT)).toBe('precision');
    expect(errorCode('95.000000000', CKB_AMOUNT)).toBe('precision');
    expect(errorCode('-95', CKB_AMOUNT)).toBe('negative');
    expect(errorCode('184467440737.09551616', CKB_AMOUNT)).toBe('overflow');
  });
});
