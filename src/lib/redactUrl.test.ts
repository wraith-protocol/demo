import { describe, expect, it } from 'vitest';
import { STELLAR_NETWORKS } from './stellar/deployments';
import { INVALID_URL_LABEL, redactUrl } from './redactUrl';

describe('redactUrl', () => {
  it('leaves the built-in public endpoints unchanged', () => {
    for (const { rpcUrl, horizonUrl } of Object.values(STELLAR_NETWORKS)) {
      expect(redactUrl(rpcUrl)).toBe(rpcUrl);
      expect(redactUrl(horizonUrl)).toBe(horizonUrl);
    }
  });

  it('keeps the port and recognised path segments', () => {
    expect(redactUrl('http://localhost:8000/soroban/rpc')).toBe(
      'http://localhost:8000/soroban/rpc',
    );
  });

  it.each([
    ['https://user:hunter2@rpc.example.com', 'https://[redacted]@rpc.example.com'],
    ['https://hunter2@rpc.example.com', 'https://[redacted]@rpc.example.com'],
    ['https://rpc.example.com/?token=hunter2', 'https://rpc.example.com?[redacted]'],
    ['https://rpc.example.com?hunter2', 'https://rpc.example.com?[redacted]'],
    ['https://rpc.example.com/v2/hunter2', 'https://rpc.example.com/v2/[redacted]'],
    ['https://rpc.example.com/rpc#hunter2', 'https://rpc.example.com/rpc#[redacted]'],
  ])('masks credentials in %s', (input, expected) => {
    expect(redactUrl(input)).toBe(expected);
  });

  it.each(['', 'not a url', 'https://', 'https://user:hunter2@', 'user:hunter2@rpc.example.com'])(
    'replaces malformed value %j without echoing it',
    (input) => {
      expect(redactUrl(input)).toBe(INVALID_URL_LABEL);
    },
  );
});
