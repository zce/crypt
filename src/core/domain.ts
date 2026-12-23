import { getRegistrableDomain, toAsciiHostname } from './psl';

export interface ParsedUrlInfo {
  /** Original URL text, trimmed. */
  raw: string;
  /** URL string after parsing (scheme added when it was missing). */
  normalizedUrl: string;
  /** Lowercase ASCII hostname, no port. */
  host: string;
  registrableDomain: string | null;
}

const HIERARCHICAL_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
const OTHER_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const HOST_WITH_PORT = /^[a-z0-9.-]+:\d+(?:[/?#]|$)/i;
const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);
const IPV4_PATTERN = /^(?:\d{1,3}\.){3}\d{1,3}$/;

function isValidIpv4(host: string): boolean {
  if (!IPV4_PATTERN.test(host)) return false;
  return host.split('.').every((part) => Number(part) <= 255);
}

function isBracketedIpv6(host: string): boolean {
  return host.startsWith('[') && host.endsWith(']');
}

/**
 * Parses a user-supplied URL for host and registrable-domain extraction.
 * Scheme-less values are treated as https; bare single-label tokens without a
 * scheme (e.g. "bad") are rejected, while IP hosts are kept for exact matching
 * without a registrable domain. Default ports never enter the hostname.
 */
export function parseUrl(rawUrl: string): ParsedUrlInfo | null {
  const raw = rawUrl.trim();
  if (!raw) return null;
  const hasHierarchicalScheme = HIERARCHICAL_SCHEME.test(raw);
  const hasOtherScheme = !hasHierarchicalScheme && OTHER_SCHEME.test(raw) && !HOST_WITH_PORT.test(raw);
  const hadScheme = hasHierarchicalScheme || hasOtherScheme;
  const candidate = hadScheme ? raw : 'https://' + raw;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if (!ALLOWED_PROTOCOLS.has(url.protocol)) return null;
  const host = normalizeHost(url.hostname);
  if (!host) return null;
  if (!hadScheme && !host.includes('.') && host !== 'localhost' && !isValidIpv4(host) && !isBracketedIpv6(host)) {
    return null;
  }
  return {
    raw,
    normalizedUrl: url.href,
    host,
    registrableDomain: getRegistrableDomain(host),
  };
}

/**
 * Normalizes a hostname: lowercase, punycode, no trailing dot. IPv4 and
 * bracketed IPv6 literals are accepted as hosts (they have no registrable domain).
 */
export function normalizeHost(hostname: string): string | null {
  const host = hostname.trim().toLowerCase();
  if (!host) return null;
  if (isBracketedIpv6(host)) {
    try {
      return new URL('http://' + host + '/').hostname.toLowerCase();
    } catch {
      return null;
    }
  }
  if (IPV4_PATTERN.test(host)) return isValidIpv4(host) ? host : null;
  try {
    return toAsciiHostname(host);
  } catch {
    return null;
  }
}

export interface NormalizedEndpoints {
  urls: string[];
  hosts: string[];
  registrableDomains: string[];
}

/** Deduplicates original URLs and derives hosts / registrable domains in first-seen order. */
export function normalizeEndpoints(rawUrls: string[]): NormalizedEndpoints {
  const urls: string[] = [];
  const hosts: string[] = [];
  const registrableDomains: string[] = [];
  const seenUrls = new Set<string>();
  const seenHosts = new Set<string>();
  const seenDomains = new Set<string>();
  for (const input of rawUrls) {
    const raw = input.trim();
    if (!raw || seenUrls.has(raw)) continue;
    seenUrls.add(raw);
    urls.push(raw);
    const parsed = parseUrl(raw);
    if (!parsed) continue;
    if (!seenHosts.has(parsed.host)) {
      seenHosts.add(parsed.host);
      hosts.push(parsed.host);
    }
    if (parsed.registrableDomain && !seenDomains.has(parsed.registrableDomain)) {
      seenDomains.add(parsed.registrableDomain);
      registrableDomains.push(parsed.registrableDomain);
    }
  }
  return { urls, hosts, registrableDomains };
}

export type HostMatchStrength = 0 | 1 | 2 | 3;

/**
 * Scores how well a vault item matches a tab URL:
 * 3 = exact hostname, 2 = subdomain relationship, 1 = same registrable domain, 0 = no match.
 * PSL boundaries are respected, so alice.github.io never matches bob.github.io.
 */
export function matchHostStrength(
  item: { hosts: string[]; registrableDomains: string[] },
  tab: { host: string; registrableDomain: string | null },
): HostMatchStrength {
  let best: HostMatchStrength = 0;
  for (const host of item.hosts) {
    if (host === tab.host) return 3;
    // Subdomain matching is skipped for public-suffix / IP / single-label tab hosts,
    // so visiting github.io itself never matches alice.github.io's login.
    if (tab.registrableDomain !== null && !host.startsWith('[') && !tab.host.startsWith('[')) {
      if (tab.host.endsWith('.' + host) || host.endsWith('.' + tab.host)) best = Math.max(best, 2) as HostMatchStrength;
    }
  }
  if (best > 0) return best;
  if (tab.registrableDomain && item.registrableDomains.includes(tab.registrableDomain)) return 1;
  return 0;
}
