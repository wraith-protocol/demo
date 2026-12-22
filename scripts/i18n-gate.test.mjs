import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkLocales, flattenLocale, placeholders } from './i18n-gate.mjs';

const directories = [];

afterEach(() => {
  while (directories.length) {
    rmSync(directories.pop(), { recursive: true, force: true });
  }
});

describe('i18n gate', () => {
  it('flattens locale trees', () => {
    expect(
      flattenLocale({ notifications: { title: 'Notifications', count: '{{count}} items' } }),
    ).toEqual({
      'notifications.title': 'Notifications',
      'notifications.count': '{{count}} items',
    });
  });

  it('reports missing keys and mismatched placeholders', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'i18n-gate-'));
    directories.push(directory);
    writeFileSync(
      path.join(directory, 'en.json'),
      JSON.stringify({ result: '{{count}} found', missing: 'Present' }),
    );
    writeFileSync(
      path.join(directory, 'es.json'),
      JSON.stringify({ result: '{{total}} encontrado' }),
    );

    expect(checkLocales(directory)).toEqual([
      'es.json: placeholder mismatch for "result" (expected ["count"], got ["total"])',
      'es.json: missing key "missing"',
    ]);
  });

  it('returns placeholder names in sorted order', () => {
    expect(placeholders('{{second}} then {{first}}')).toEqual(['first', 'second']);
  });
});
