import { describe, expect, it } from 'vitest';
import { describeEndpoint } from './endpoint-display';

describe('describeEndpoint', () => {
  it('drops userinfo, query credentials and fragments', () => {
    const view = describeEndpoint('https://ops:hunter2@horizon.example.com:8443/horizon?api_key=SECRET123#frag');

    expect(view.host).toBe('horizon.example.com:8443');
    expect(view.path).toBe('/horizon');
    expect(view.redacted).toBe(true);
    expect(view.display).toBe('https://horizon.example.com:8443/horizon (credentials hidden)');
    expect(view.display).not.toContain('SECRET123');
    expect(view.display).not.toContain('hunter2');
  });

  it('keeps an ordinary public endpoint useful', () => {
    const view = describeEndpoint('https://horizon-testnet.stellar.org');

    expect(view.host).toBe('horizon-testnet.stellar.org');
    expect(view.path).toBe('');
    expect(view.redacted).toBe(false);
    expect(view.display).toBe('https://horizon-testnet.stellar.org');
  });

  it('redacts a query-only override', () => {
    const view = describeEndpoint('https://rpc.example.com/soroban?token=abc');

    expect(view.redacted).toBe(true);
    expect(view.display).toBe('https://rpc.example.com/soroban (credentials hidden)');
  });

  it('handles a malformed URL without throwing', () => {
    expect(describeEndpoint('not a url').display).toBe('invalid endpoint');
    expect(describeEndpoint('').host).toBe('invalid endpoint');
  });
});
