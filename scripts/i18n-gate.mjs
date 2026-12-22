import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function flattenLocale(value, prefix = '') {
  const entries = {};
  for (const [key, child] of Object.entries(value)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (child && typeof child === 'object' && !Array.isArray(child)) {
      Object.assign(entries, flattenLocale(child, fullKey));
    } else {
      entries[fullKey] = String(child);
    }
  }
  return entries;
}

export function placeholders(value) {
  return [...value.matchAll(/\{\{([^{}]+)\}\}/g)].map((match) => match[1]).sort();
}

export function checkLocales(directory, baseLocale = 'en', requiredSections = []) {
  const localeFiles = readdirSync(directory)
    .filter((name) => name.endsWith('.json'))
    .sort();
  if (!localeFiles.includes(`${baseLocale}.json`)) {
    return [`Missing base locale: ${baseLocale}.json`];
  }

  const base = JSON.parse(readFileSync(path.join(directory, `${baseLocale}.json`), 'utf8'));
  const baseEntries = flattenLocale(base);
  const errors = [];

  for (const localeFile of localeFiles) {
    const locale = localeFile.slice(0, -5);
    let data;
    try {
      data = JSON.parse(readFileSync(path.join(directory, localeFile), 'utf8'));
    } catch (error) {
      errors.push(`${localeFile}: invalid JSON (${error.message})`);
      continue;
    }
    const entries = flattenLocale(data);

    for (const key of Object.keys(baseEntries)) {
      if (!(key in entries)) {
        const isRequired =
          requiredSections.length === 0 ||
          requiredSections.some((section) => key === section || key.startsWith(`${section}.`));
        if (isRequired) errors.push(`${localeFile}: missing key "${key}"`);
        continue;
      }
      const expected = placeholders(baseEntries[key]);
      const actual = placeholders(entries[key]);
      if (expected.join('|') !== actual.join('|')) {
        errors.push(
          `${localeFile}: placeholder mismatch for "${key}" (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`,
        );
      }
    }
  }

  return errors;
}

export function main() {
  const directory = path.resolve(process.cwd(), 'src/i18n');
  const errors = checkLocales(directory, 'en', ['notifications', 'appUpdate']);
  if (errors.length > 0) {
    console.error(`i18n check failed:\n- ${errors.join('\n- ')}`);
    return 1;
  }
  console.log('i18n check passed');
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main();
}
