import { ApiError } from "./errors";

const BLOCKED_EXACT_HOSTS = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
]);

const BLOCKED_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".localdomain",
  ".home.arpa",
];

// Blocked IPv4 CIDR ranges as [networkUint32, prefixLength]
const BLOCKED_IPV4_CIDRS: ReadonlyArray<readonly [number, number]> = [
  [0x00000000, 8], // 0.0.0.0/8 (this network)
  [0x0a000000, 8], // 10.0.0.0/8 (RFC 1918 private)
  [0x64400000, 10], // 100.64.0.0/10 (CGNAT RFC 6598)
  [0x7f000000, 8], // 127.0.0.0/8 (loopback)
  [0xa9fe0000, 16], // 169.254.0.0/16 (link-local & cloud metadata)
  [0xac100000, 12], // 172.16.0.0/12 (RFC 1918 private)
  [0xc0a80000, 16], // 192.168.0.0/16 (RFC 1918 private)
  [0xe0000000, 4], // 224.0.0.0/4 (multicast)
  [0xf0000000, 4], // 240.0.0.0/4 (reserved / broadcast)
];

function extractRawHost(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  const schemeMatch = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#\\]+)/.exec(trimmed);
  if (!schemeMatch || !schemeMatch[1]) return null;
  const authority = schemeMatch[1];
  const atIndex = authority.lastIndexOf("@");
  const hostPort = atIndex >= 0 ? authority.slice(atIndex + 1) : authority;
  if (hostPort.startsWith("[")) {
    const closeIdx = hostPort.indexOf("]");
    return closeIdx > 0 ? hostPort.slice(0, closeIdx + 1) : hostPort;
  }
  const colonIdx = hostPort.indexOf(":");
  return colonIdx >= 0 ? hostPort.slice(0, colonIdx) : hostPort;
}

function isNonCanonicalNumericHost(rawHost: string): boolean {
  const cleaned = rawHost.replace(/\.+$/, "");
  if (!cleaned || cleaned.startsWith("[")) return false;

  // Reject pure integer, hex, or octal hostnames (e.g., 2130706433, 0x7f000001, 017700000001)
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(cleaned)) {
    return true;
  }

  // Check dotted numeric forms (1..4 parts using decimal, octal, or hex)
  const parts = cleaned.split(".");
  if (parts.length >= 2 && parts.length <= 4) {
    const allNumeric = parts.every((p) => /^(?:0x[0-9a-f]+|\d+)$/i.test(p));
    if (allNumeric) {
      // Shorthand forms like 127.1 or 10.0.1 are non-canonical
      if (parts.length !== 4) return true;
      // Hex parts (0x...) or leading-zero octal parts (0177, 00) are non-canonical
      for (const p of parts) {
        if (/^0x/i.test(p)) return true;
        if (p.length > 1 && p.startsWith("0")) return true;
      }
    }
  }

  return false;
}

function parseStrictIpv4(host: string): number | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return null;
    const num = Number.parseInt(part, 10);
    if (num < 0 || num > 255) return null;
    value = ((value << 8) | num) >>> 0;
  }
  return value;
}

function isBlockedIpv4(ipUint32: number): boolean {
  for (const [network, prefixLen] of BLOCKED_IPV4_CIDRS) {
    const mask = prefixLen === 0 ? 0 : (~0 << (32 - prefixLen)) >>> 0;
    if ((ipUint32 & mask) === (network & mask)) {
      return true;
    }
  }
  return false;
}

function expandIpv6(raw: string): number[] | null {
  let addr = raw.toLowerCase();
  if (addr.includes("%")) {
    // Reject zone identifiers (e.g., fe80::1%eth0)
    return null;
  }

  // Convert trailing IPv4 dotted-quad into two 16-bit hex groups
  const lastColon = addr.lastIndexOf(":");
  if (addr.includes(".")) {
    if (lastColon < 0) return null;
    const ipv4Part = addr.slice(lastColon + 1);
    const ipv4 = parseStrictIpv4(ipv4Part);
    if (ipv4 === null) return null;
    const high = ((ipv4 >>> 16) & 0xffff).toString(16);
    const low = (ipv4 & 0xffff).toString(16);
    addr = `${addr.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const halves = addr.split("::");
  if (halves.length > 2) return null;

  const parseGroups = (segment: string): number[] | null => {
    if (!segment) return [];
    const tokens = segment.split(":");
    const result: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      result.push(Number.parseInt(token, 16));
    }
    return result;
  };

  if (halves.length === 2) {
    const left = parseGroups(halves[0] ?? "");
    const right = parseGroups(halves[1] ?? "");
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    return [...left, ...new Array<number>(missing).fill(0), ...right];
  }

  const groups = parseGroups(addr);
  if (!groups || groups.length !== 8) return null;
  return groups;
}

function isBlockedIpv6Groups(groups: number[]): boolean {
  const g0 = groups[0] ?? 0;
  const g1 = groups[1] ?? 0;
  const g2 = groups[2] ?? 0;
  const g3 = groups[3] ?? 0;
  const g4 = groups[4] ?? 0;
  const g5 = groups[5] ?? 0;
  const g6 = groups[6] ?? 0;
  const g7 = groups[7] ?? 0;

  // ::/128 (unspecified)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 0) {
    return true;
  }
  // ::1/128 (loopback)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 1) {
    return true;
  }
  // ::/96 (deprecated IPv4-compatible IPv6)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return true;
  }
  // ::ffff:0:0/96 (IPv4-mapped IPv6 — always block)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return true;
  }
  // ::ffff:0:0:0/96 (SIIT IPv4-translated IPv6)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) {
    return true;
  }
  // 64:ff9b::/96 (NAT64 well-known prefix — can embed private/metadata IPv4)
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return true;
  }
  // 64:ff9b:1::/48 (NAT64 local-use prefix)
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0x0001) {
    return true;
  }
  // 2001:0000::/32 (Teredo tunneling — can encapsulate private IPv4)
  if (g0 === 0x2001 && g1 === 0x0000) {
    return true;
  }
  // 2002::/16 (6to4 tunneling — can encapsulate private IPv4)
  if (g0 === 0x2002) {
    return true;
  }
  // fc00::/7 (Unique Local Address: fc00..fdff)
  if ((g0 & 0xfe00) === 0xfc00) {
    return true;
  }
  // fe80::/10 (Link-local: fe80..febf)
  if ((g0 & 0xffc0) === 0xfe80) {
    return true;
  }
  // fec0::/10 (Deprecated site-local)
  if ((g0 & 0xffc0) === 0xfec0) {
    return true;
  }
  // ff00::/8 (Multicast)
  if ((g0 & 0xff00) === 0xff00) {
    return true;
  }
  return false;
}

export function validatePublicUrl(rawUrl: string): URL {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    throw new ApiError(400, "INVALID_URL", "URL must be a non-empty string.");
  }

  if (/[\x00-\x1f\x7f]/.test(rawUrl)) {
    throw new ApiError(400, "SSRF_BLOCKED", "Control characters are not allowed in URLs.");
  }

  const trimmed = rawUrl.trim();

  // Reject backslashes in the authority component to prevent WHATWG vs RFC 3986 host confusion.
  const afterScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#]*)/.exec(trimmed);
  if (afterScheme?.[1]?.includes("\\")) {
    throw new ApiError(400, "SSRF_BLOCKED", "Backslashes are not allowed in URL authority.");
  }

  // Check scheme immediately so file://, javascript:, data:, etc. always yield SSRF_BLOCKED.
  const schemePrefixMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(trimmed);
  if (schemePrefixMatch && schemePrefixMatch[1]) {
    const scheme = schemePrefixMatch[1].toLowerCase();
    if (scheme !== "http" && scheme !== "https") {
      throw new ApiError(
        400,
        "SSRF_BLOCKED",
        `Unsupported URL scheme "${scheme}:". Only http: and https: are allowed.`,
      );
    }
  }

  // Check raw host encoding BEFORE WHATWG URL normalization hides octal/hex/integer IPs.
  const rawHost = extractRawHost(trimmed);
  if (!rawHost) {
    throw new ApiError(400, "INVALID_URL", "Malformed URL.");
  }

  if (rawHost.includes("%")) {
    throw new ApiError(400, "SSRF_BLOCKED", "Percent-encoded or zoned hosts are not permitted.");
  }

  if (isNonCanonicalNumericHost(rawHost)) {
    throw new ApiError(
      400,
      "SSRF_BLOCKED",
      "Non-canonical numeric IP address encodings (integer, octal, hex, shorthand) are blocked.",
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ApiError(400, "INVALID_URL", "Malformed URL.");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ApiError(
      400,
      "SSRF_BLOCKED",
      `Unsupported URL scheme "${parsed.protocol}". Only http: and https: are allowed.`,
    );
  }

  if (parsed.username || parsed.password) {
    throw new ApiError(400, "SSRF_BLOCKED", "URLs containing embedded credentials are not allowed.");
  }

  // Normalize hostname: lowercase, strip trailing dot(s).
  const hostname = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  if (!hostname) {
    throw new ApiError(400, "INVALID_URL", "URL hostname is empty.");
  }

  // Check IPv6 literal (WHATWG URL wraps IPv6 in square brackets).
  if (hostname.startsWith("[") && hostname.endsWith("]")) {
    const inner = hostname.slice(1, -1);
    const groups = expandIpv6(inner);
    if (!groups || isBlockedIpv6Groups(groups)) {
      throw new ApiError(400, "SSRF_BLOCKED", "Target IPv6 address is blocked by SSRF policy.");
    }
    return parsed;
  }

  // Also check rawHost in case an unbracketed or malformed IPv6 was given.
  if (rawHost.includes(":")) {
    throw new ApiError(400, "SSRF_BLOCKED", "Target IPv6 address is blocked by SSRF policy.");
  }

  // Block reserved local/internal hostnames.
  if (BLOCKED_EXACT_HOSTS.has(hostname)) {
    throw new ApiError(400, "SSRF_BLOCKED", `Hostname "${hostname}" is blocked by SSRF policy.`);
  }
  for (const suffix of BLOCKED_HOST_SUFFIXES) {
    if (hostname.endsWith(suffix)) {
      throw new ApiError(400, "SSRF_BLOCKED", `Hostname suffix "${suffix}" is blocked by SSRF policy.`);
    }
  }

  // Check canonical IPv4 literal.
  const ipv4 = parseStrictIpv4(hostname);
  if (ipv4 !== null) {
    if (isBlockedIpv4(ipv4)) {
      throw new ApiError(400, "SSRF_BLOCKED", "Target IPv4 address is blocked by SSRF policy.");
    }
    return parsed;
  }

  // Reject single-label hostnames (e.g., http://intranet, http://redis) which only resolve internally.
  if (!hostname.includes(".")) {
    throw new ApiError(400, "SSRF_BLOCKED", "Single-label internal hostnames are not allowed.");
  }

  return parsed;
}
