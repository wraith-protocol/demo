export const REDACTED = '[redacted]';
export const INVALID_URL_LABEL = '[invalid URL]';

/**
 * Path segments that describe an endpoint rather than authenticate to it.
 * Hosted RPC providers often carry the API key as a path segment, so anything
 * not listed here is masked instead of trying to guess what a key looks like.
 */
const PUBLIC_PATH_SEGMENT =
  /^(?:v\d{1,2}|api|rpc|http|https|jsonrpc|json-rpc|soroban|soroban-rpc|horizon|stellar|testnet|futurenet|mainnet|public|pubnet)$/i;

/**
 * Render an endpoint URL for display, clipboard or error text. Keeps the
 * scheme, host, port and recognised path segments; masks userinfo, query,
 * fragment and unrecognised path segments. Never throws, and never echoes a
 * value it cannot parse, because a malformed URL can still hold a credential.
 */
export function redactUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return INVALID_URL_LABEL;
  }
  // `user:secret@host` without a scheme parses with `user:` as the protocol.
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return INVALID_URL_LABEL;

  const userinfo = url.username || url.password ? `${REDACTED}@` : '';
  const path = url.pathname
    .split('/')
    .map((segment) => (!segment || PUBLIC_PATH_SEGMENT.test(segment) ? segment : REDACTED))
    .join('/')
    .replace(/\/+$/, '');
  const query = url.search ? `?${REDACTED}` : '';
  const fragment = url.hash ? `#${REDACTED}` : '';

  return `${url.protocol}//${userinfo}${url.host}${path}${query}${fragment}`;
}
