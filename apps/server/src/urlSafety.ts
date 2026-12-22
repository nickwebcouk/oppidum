/**
 * Normalise and percent-encode a user-configured outbound URL before use.
 * Only http(s) URLs without embedded credentials or IPv6 literals are allowed.
 */
export function sanitizeOutboundUrl(input: string): string {
  let parsed: URL;
  try {
    parsed = new URL(String(input || ''));
  } catch {
    throw new Error('Invalid URL.');
  }
  const protocol = parsed.protocol === 'https:' ? 'https:' : parsed.protocol === 'http:' ? 'http:' : null;
  if (!protocol) throw new Error('Only http:// and https:// URLs are allowed.');
  if (parsed.username || parsed.password) throw new Error('URLs must not include credentials.');
  const rawHostname = parsed.hostname;
  if (!rawHostname || rawHostname.includes(':') || rawHostname.includes('[') || rawHostname.includes(']')) {
    throw new Error('Invalid or unsupported hostname.');
  }
  const hostname = encodeURIComponent(rawHostname);
  const port = parsed.port ? `:${encodeURIComponent(parsed.port)}` : '';
  const path =
    parsed.pathname
      .split('/')
      .map((segment) => {
        let decoded = segment;
        try {
          decoded = decodeURIComponent(segment);
        } catch {
          /* keep the raw segment if it was not valid percent-encoding */
        }
        return encodeURIComponent(decoded);
      })
      .join('/') || '/';
  let query = '';
  if (parsed.search) {
    query =
      '?' +
      parsed.search
        .slice(1)
        .split('&')
        .map((pair) => {
          const index = pair.indexOf('=');
          if (index < 0) return encodeURIComponent(pair);
          return `${encodeURIComponent(pair.slice(0, index))}=${encodeURIComponent(pair.slice(index + 1))}`;
        })
        .join('&');
  }
  const hash = parsed.hash ? `#${encodeURIComponent(parsed.hash.slice(1))}` : '';
  return `${protocol}//${hostname}${port}${path}${query}${hash}`;
}
