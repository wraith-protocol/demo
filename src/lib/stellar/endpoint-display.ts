export interface EndpointView {
  /** Host and optional port, e.g. `horizon-testnet.stellar.org`. */
  host: string;
  /** Path without query or fragment, e.g. `/horizon`. */
  path: string;
  /** True when userinfo, a query or a fragment had to be dropped. */
  redacted: boolean;
  /** Text that is safe to render and to copy. */
  display: string;
}

const INVALID_ENDPOINT: EndpointView = {
  host: 'invalid endpoint',
  path: '',
  redacted: true,
  display: 'invalid endpoint',
};

/**
 * Describe an operator-configured Horizon or Soroban endpoint without leaking
 * credentials. Operators still need the host and path to compare against their
 * own configuration, so those are kept verbatim; userinfo, query strings and
 * fragments are dropped and the value is marked as redacted.
 */
export function describeEndpoint(raw: string): EndpointView {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ...INVALID_ENDPOINT };
  }

  const path = url.pathname === '/' ? '' : url.pathname;
  const redacted = url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '';
  const base = `${url.protocol}//${url.host}${path}`;

  return {
    host: url.host,
    path,
    redacted,
    display: redacted ? `${base} (credentials hidden)` : base,
  };
}
