import { ParseUnsafeError } from "./errors.js";

export type HostScope = "internal" | "external";

export type ParsedUrl = {
  host: string;
  scope: HostScope;
  /**
   * True when the URL parser resolved the host to a literal IP address (v4 or
   * v6, in any spelling). PKA-128: the opt-in strict hostname policy keys on
   * this — classification fully accounts for a literal address, but a NAME's
   * resolved destination is something this hook never sees.
   */
  literal: boolean;
};

/**
 * Classify a URL's host as internal or external.
 *
 * LIMITATION (deliberate, documented in README): classification is by NAME, not
 * by resolved address. We never resolve DNS here. A public hostname that
 * resolves — or is re-bound — to loopback/private/link-local/metadata still
 * classifies `external`. Resolving in a PreToolUse hook cannot fix that: the
 * hook does not own the socket, so the address it resolved may differ from the
 * one the runtime connects to, which would give false assurance rather than
 * protection. `net/external` is therefore NOT an SSRF boundary against
 * attacker-chosen hostnames; that guarantee belongs at the resource side.
 * Every literal-IP spelling, including alternate encodings and IPv4 embedded in
 * IPv6, IS fully classified here.
 */
/**
 * Strip the trailing DNS root label(s) so `example.com.` and `example.com` are
 * one name. Used both on the host we classify and on operator WebFetch rule
 * patterns, so an operator who writes either spelling matches either spelling
 * (PKA-114) — otherwise a dotted pattern silently stops matching once the host
 * is canonicalised, and the restriction vanishes into the permissive default.
 */
export function canonicaliseHostName(host: string): string {
  return host.replace(/\.+$/, "");
}

/**
 * Canonicalise an operator WebFetch rule PATTERN into the shape the host it is
 * matched against already has.
 *
 * `parseAndClassifyUrl` lower-cases the host AND lets the WHATWG parser punycode
 * IDN labels, so a pattern spelled `Sensitive.Example.COM` or
 * `münchen.example.com` never matched the host it names: the operator rule
 * silently dropped out and the call fell through to the permissive
 * `net/external/<host>` built-in — an operator-side fail-open (PKA-114). The
 * pattern therefore gets the same two transforms, plus the DNS root dot strip.
 *
 * A pattern is not always a host: `*.example.com` and `.example.com` are glob /
 * prefix spellings. The parser accepts those unchanged, but it also REWRITES
 * anything carrying host-terminating syntax (`example.com/*` silently becomes
 * `example.com`) and throws on others (`?`, `[`). So the parse is used only when
 * it round-trips to exactly the host; otherwise the pattern keeps behaving
 * exactly as it did, lower-cased.
 */
export function canonicaliseHostPattern(pattern: string): string {
  const lowered = pattern.toLowerCase();
  try {
    const parsed = new URL(`http://${lowered}`);
    if (parsed.href === `http://${parsed.hostname}/`) {
      return canonicaliseHostName(parsed.hostname);
    }
  } catch {
    // Not readable as a host — a glob metacharacter the URL parser rejects.
  }
  return canonicaliseHostName(lowered);
}

export function parseAndClassifyUrl(input: string): ParsedUrl {
  if (input.includes("\0")) {
    throw new ParseUnsafeError("URL contains null byte");
  }
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new ParseUnsafeError(`unparseable URL: ${input}`);
  }
  let rawHost = url.hostname.toLowerCase();
  if (!rawHost) {
    throw new ParseUnsafeError(`URL has no host: ${input}`);
  }
  // Strip surrounding brackets from IPv6 (Node retains them in hostname).
  if (rawHost.startsWith("[") && rawHost.endsWith("]")) {
    rawHost = rawHost.slice(1, -1);
  }
  // PKA-114: a trailing DNS root dot names the SAME destination — `localhost.`
  // is `localhost` — so canonicalise it away BEFORE classifying, otherwise the
  // absolute spelling of a reserved internal name reads as external and an
  // external-only grant authorizes it. Canonicalising (rather than only
  // matching) also makes both spellings produce one resource string, so a
  // grant covers the destination however it was written. Repeated dots are
  // malformed as DNS but are stripped too: they must not become a cheaper
  // spelling of the same bypass.
  rawHost = canonicaliseHostName(rawHost);
  if (!rawHost) {
    throw new ParseUnsafeError(`URL has no host: ${input}`);
  }
  return { host: rawHost, scope: classifyHost(rawHost), literal: isLiteralIp(rawHost) };
}

/**
 * Whether the (already canonicalised) host is a literal IP address.
 *
 * The WHATWG URL parser has already normalised every alternate spelling —
 * decimal, hex, octal, short form, bracketed and embedded IPv6 — into either a
 * dotted-quad or a compressed IPv6 string, so recognising those two shapes
 * recognises all of them. Anything else is a name (PKA-128).
 */
function isLiteralIp(host: string): boolean {
  if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  // An IPv6 literal always carries a colon; a DNS name never can.
  return host.includes(":");
}

function classifyHost(host: string): HostScope {
  if (host === "localhost") return "internal";
  // RFC 6761 §6.3 reserves `localhost.` AND every name under it, and requires
  // resolvers to map them to loopback (systemd-resolved, dnsmasq, Chrome and
  // Firefox all do). `".localhost"` does not end with `".local"`, so without
  // this line `api.localhost` classified external and a `send:net/external/*`
  // grant reached a loopback service — the PKA-114 bypass class, one label
  // over. The caller has already canonicalised the trailing DNS root dot away,
  // so the absolute spelling `api.localhost.` is covered by the same check.
  if (host.endsWith(".localhost")) return "internal";
  if (host.endsWith(".local")) return "internal";
  if (host.endsWith(".internal")) return "internal";
  // PKA-101: an IPv6 address can carry an IPv4 one, so the IPv4 rules must run
  // against the embedded address, not the IPv6 spelling.
  const ipv4 = embeddedIPv4(host) ?? host;
  if (isLoopbackIPv4(ipv4)) return "internal";
  if (isPrivateIPv4(ipv4)) return "internal";
  if (isLinkLocalIPv4(ipv4)) return "internal";
  // PKA-114: wildcard/unspecified binds and multicast are not external targets.
  if (isUnspecifiedOrReservedIPv4(ipv4)) return "internal";
  if (isMulticastIPv4(ipv4)) return "internal";
  if (isLoopbackIPv6(host)) return "internal";
  if (isUnspecifiedIPv6(host)) return "internal";
  if (isUniqueLocalIPv6(host)) return "internal";
  if (isLinkLocalIPv6(host)) return "internal";
  if (isMulticastIPv6(host)) return "internal";
  return "external";
}

/**
 * The IPv4 embedded in an IPv6 address, in dotted form — or null.
 *
 * The WHATWG URL parser rewrites an embedded IPv4 into compressed hex
 * (`::ffff:169.254.169.254` becomes `::ffff:a9fe:a9fe`), so matching only the
 * dotted spelling misses every such address and loopback, RFC1918 and the cloud
 * metadata endpoint all read as external (PKA-101). Both spellings are decoded.
 *
 * Decoded, exactly and only these forms:
 *   - IPv4-mapped `::ffff:a.b.c.d` and its hex spelling `::ffff:H:H`
 *   - deprecated IPv4-compatible `::a.b.c.d` and its hex spelling `::H:H`
 *   - NAT64 well-known prefix (RFC 6052) `64:ff9b::H:H`
 *   - 6to4 (RFC 3056) `2002:H:H` followed by `:` or end of host
 *
 * Every one of those requires BOTH IPv4 half-words to survive as literal hex
 * groups. A spelling the parser zero-compresses instead therefore does NOT
 * decode and classifies by the IPv6 rules — i.e. external. Concretely:
 * `[2002:c0a8::]`, `[2002:a00::]` and `[2002:7f00::]` (6to4 wrappers of the
 * 192.168 / 10. / 127. NETWORK addresses, which are not reachable endpoints)
 * and the RFC 8215 local-use NAT64 prefix `64:ff9b:1::/48` (not the well-known
 * prefix) all read external. Widening that needs new canonical vectors in
 * vinctor-conformance first; the list above is what canon currently pins.
 */
function embeddedIPv4(host: string): string | null {
  const hex = /^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  if (hex) {
    return hexPairToIPv4(hex[1]!, hex[2]!);
  }
  const nat64 = /^64:ff9b::([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  if (nat64) {
    return hexPairToIPv4(nat64[1]!, nat64[2]!);
  }
  const sixToFour = /^2002:([0-9a-f]{1,4}):([0-9a-f]{1,4})(?::|$)/.exec(host);
  if (sixToFour) {
    return hexPairToIPv4(sixToFour[1]!, sixToFour[2]!);
  }
  const dotted = /^::(?:ffff:)?(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(host);
  return dotted ? dotted[1]! : null;
}

function hexPairToIPv4(highHex: string, lowHex: string): string {
  const high = Number.parseInt(highHex, 16);
  const low = Number.parseInt(lowHex, 16);
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
}

function isLoopbackIPv4(host: string): boolean {
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

function isPrivateIPv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function isLinkLocalIPv4(host: string): boolean {
  return /^169\.254\.\d{1,3}\.\d{1,3}$/.test(host);
}

function isUnspecifiedOrReservedIPv4(host: string): boolean {
  // 0.0.0.0/8 ("this host on this network", RFC 1122) — includes the unspecified
  // wildcard 0.0.0.0 — and the limited broadcast 255.255.255.255 are not routable
  // external destinations (PKA-114).
  return /^0\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) || host === "255.255.255.255";
}

function isMulticastIPv4(host: string): boolean {
  // 224.0.0.0/4 (first octet 224–239).
  const m = /^(\d{1,3})\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (!m) return false;
  const a = Number(m[1]);
  return a >= 224 && a <= 239;
}

function isLoopbackIPv6(host: string): boolean {
  // Matches "::1" or "0:0:...:1" canonicalizations. Node's URL leaves "::1" unchanged.
  return host === "::1" || /^(0:){7}1$/.test(host);
}

function isUnspecifiedIPv6(host: string): boolean {
  // The unspecified address `::` (the WHATWG parser compresses 0:0:…:0 to `::`).
  return host === "::";
}

function isMulticastIPv6(host: string): boolean {
  // ff00::/8 — any address whose first octet is 0xff.
  return /^ff[0-9a-f]{0,2}:/.test(host);
}

function isUniqueLocalIPv6(host: string): boolean {
  // fc00::/7 — first byte 1111110x, so first 2 hex chars are fc or fd.
  return /^f[cd][0-9a-f]{0,2}:/.test(host);
}

function isLinkLocalIPv6(host: string): boolean {
  // fe80::/10 — first 10 bits 1111111010, so first 16 bits are fe80..febf.
  return /^fe[89ab][0-9a-f]?:/.test(host);
}
