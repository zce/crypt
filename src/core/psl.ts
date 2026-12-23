import { PSL_COMMIT, PSL_RULES, PSL_VERSION } from './psl-data';

export { PSL_COMMIT, PSL_VERSION };

const exactRules = new Set<string>();
const wildcardRules = new Set<string>();
const exceptionRules = new Set<string>();

for (const rule of PSL_RULES) {
  if (rule.startsWith('!')) exceptionRules.add(rule.slice(1));
  else if (rule.startsWith('*.')) wildcardRules.add(rule.slice(2));
  else exactRules.add(rule);
}

const IPV4_PATTERN = /^(?:\d{1,3}\.){3}\d{1,3}$/;

/**
 * Converts a hostname to lowercase ASCII (punycode) without a trailing dot.
 * Returns null for IP literals, malformed labels, and non-hostname input.
 */
export function toAsciiHostname(hostname: string): string | null {
  let host = hostname.trim().toLowerCase();
  if (!host) return null;
  if (host.endsWith('.')) host = host.slice(0, -1);
  if (!host || host.length > 253) return null;
  if (host.includes(':') || host.includes('/') || host.includes('@') || /\s/.test(host)) return null;
  if (IPV4_PATTERN.test(host)) return null;
  let ascii: string;
  try {
    ascii = new URL(`http://${host}`).hostname;
  } catch {
    return null;
  }
  ascii = ascii.replace(/\.$/, '');
  if (!ascii || ascii.includes(':') || ascii.startsWith('[')) return null;
  const labels = ascii.split('.');
  for (const label of labels) {
    if (!label || label.length > 63) return null;
    if (!/^[a-z0-9-]+$/.test(label)) return null;
    if (label.startsWith('-') || label.endsWith('-')) return null;
  }
  return ascii;
}

export interface PublicSuffixResult {
  /** Lowercase ASCII hostname after normalization. */
  hostname: string;
  /** Public suffix (e.g. "co.uk", "github.io", "ck"). */
  publicSuffix: string;
  /** eTLD+1, or null when the hostname is itself a public suffix or an IP literal. */
  registrableDomain: string | null;
}

/**
 * Finds the public suffix using the offline PSL algorithm:
 * exceptions prevail, otherwise the matching rule with the most labels wins,
 * and the implicit "*" default rule matches the final label.
 */
export function resolvePublicSuffix(hostname: string): PublicSuffixResult | null {
  const ascii = toAsciiHostname(hostname);
  if (!ascii) return null;
  const labels = ascii.split('.');
  const count = labels.length;

  let suffixLength = 1; // Implicit "*" rule.

  for (let i = 0; i < count; i += 1) {
    const candidate = labels.slice(i).join('.');
    if (exceptionRules.has(candidate)) {
      const exceptionSuffixLength = count - i - 1;
      const publicSuffixLabels = labels.slice(i + 1);
      const publicSuffix = publicSuffixLabels.join('.');
      const registrableDomain =
        exceptionSuffixLength + 1 <= count ? labels.slice(count - exceptionSuffixLength - 1).join('.') : null;
      return { hostname: ascii, publicSuffix, registrableDomain };
    }
  }

  for (let i = 0; i < count; i += 1) {
    const candidate = labels.slice(i).join('.');
    if (exactRules.has(candidate)) {
      const length = count - i;
      if (length > suffixLength) suffixLength = length;
    }
    // A wildcard rule "*.base" needs one extra label to the left of "base".
    if (i >= 1 && wildcardRules.has(candidate)) {
      const length = count - i + 1;
      if (length > suffixLength) suffixLength = length;
    }
  }

  const publicSuffix = labels.slice(count - suffixLength).join('.');
  const registrableDomain = count > suffixLength ? labels.slice(count - suffixLength - 1).join('.') : null;
  return { hostname: ascii, publicSuffix, registrableDomain };
}

/** Returns the registrable domain (eTLD+1) for a hostname, or null if none exists. */
export function getRegistrableDomain(hostname: string): string | null {
  return resolvePublicSuffix(hostname)?.registrableDomain ?? null;
}

/** True when a hostname is itself a public suffix (e.g. "co.uk", "github.io"). */
export function isPublicSuffix(hostname: string): boolean {
  const result = resolvePublicSuffix(hostname);
  return result !== null && result.registrableDomain === null;
}
