import dns from 'node:dns';
import net from 'node:net';

/**
 * Protection against the server being tricked into calling internal places. The bucket
 * address is typed by a person, so it is untrusted. These checks apply to the address the
 * socket really connects to (see safe-http.ts), not just to the name that was typed.
 */

type Range = { bytes: number[]; bits: number };

function v4(text: string, bits: number): Range {
  return { bytes: text.split('.').map(Number), bits };
}

const BLOCKED_V4: Range[] = [
  v4('0.0.0.0', 8), // this network
  v4('10.0.0.0', 8), // private
  v4('100.64.0.0', 10), // shared address space
  v4('127.0.0.0', 8), // loopback
  v4('169.254.0.0', 16), // link-local, includes cloud metadata 169.254.169.254
  v4('172.16.0.0', 12), // private
  v4('192.0.0.0', 24), // protocol assignments
  v4('192.0.2.0', 24), // documentation
  v4('192.88.99.0', 24), // 6to4 relay
  v4('192.168.0.0', 16), // private
  v4('198.18.0.0', 15), // benchmarking
  v4('198.51.100.0', 24), // documentation
  v4('203.0.113.0', 24), // documentation
  v4('224.0.0.0', 4), // multicast
  v4('240.0.0.0', 4), // reserved and broadcast
];

function matches(bytes: number[], range: Range): boolean {
  let bits = range.bits;
  for (let i = 0; bits > 0; i += 1, bits -= 8) {
    const mask = bits >= 8 ? 0xff : (0xff << (8 - bits)) & 0xff;
    if (((bytes[i] ?? 0) & mask) !== ((range.bytes[i] ?? 0) & mask)) return false;
  }
  return true;
}

/** Parses any valid IPv6 text form into 16 bytes, or null. */
export function ipv6Bytes(text: string): number[] | null {
  if (net.isIPv6(text) === false) return null;
  let address = text;
  const zone = address.indexOf('%');
  if (zone !== -1) address = address.slice(0, zone);
  let tail: number[] = [];
  const lastColon = address.lastIndexOf(':');
  const last = address.slice(lastColon + 1);
  if (last.includes('.')) {
    const parts = last.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return null;
    }
    tail = parts;
    address = `${address.slice(0, lastColon + 1)}0:0`;
  }
  const halves = address.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? (halves[0] as string).split(':') : [];
  const rest = halves.length === 2 && halves[1] ? (halves[1] as string).split(':') : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? head.length !== 8 : missing < 0) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...rest];
  if (groups.length !== 8) return null;
  const out: number[] = [];
  for (const group of groups) {
    const value = Number.parseInt(group as string, 16);
    if (!Number.isInteger(value) || value < 0 || value > 0xffff) return null;
    out.push(value >> 8, value & 0xff);
  }
  if (tail.length === 4) {
    out[12] = tail[0] as number;
    out[13] = tail[1] as number;
    out[14] = tail[2] as number;
    out[15] = tail[3] as number;
  }
  return out;
}

function blockedV4(bytes: number[]): boolean {
  return BLOCKED_V4.some((range) => matches(bytes, range));
}

function blockedV6(bytes: number[]): boolean {
  const first = bytes[0] as number;
  const second = bytes[1] as number;
  if (bytes.every((b) => b === 0)) return true; // ::
  if (bytes.slice(0, 15).every((b) => b === 0) && bytes[15] === 1) return true; // ::1
  // IPv4-mapped (::ffff:a.b.c.d) and the deprecated IPv4-compatible form (::a.b.c.d)
  const zerosThenFfff =
    bytes.slice(0, 10).every((b) => b === 0) && bytes[10] === 0xff && bytes[11] === 0xff;
  const compatible = bytes.slice(0, 12).every((b) => b === 0);
  if (zerosThenFfff || compatible) return blockedV4(bytes.slice(12));
  // NAT64 (64:ff9b::/96): the embedded IPv4 address decides
  if (
    first === 0x00 &&
    second === 0x64 &&
    bytes[2] === 0xff &&
    bytes[3] === 0x9b &&
    bytes.slice(4, 12).every((b) => b === 0)
  ) {
    return blockedV4(bytes.slice(12));
  }
  // 6to4 (2002::/16): the embedded IPv4 address decides
  if (first === 0x20 && second === 0x02) return blockedV4(bytes.slice(2, 6));
  if ((first & 0xfe) === 0xfc) return true; // fc00::/7 unique local, includes fd00:ec2::254
  if (first === 0xfe && (second & 0xc0) === 0x80) return true; // fe80::/10 link-local
  if (first === 0xfe && (second & 0xc0) === 0xc0) return true; // fec0::/10 site-local
  if (first === 0xff) return true; // multicast
  if (first === 0x20 && second === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) return true; // documentation
  if (first === 0x20 && second === 0x01 && bytes[2] === 0x00 && bytes[3] === 0x00) return true; // Teredo
  if (first === 0x01 && second === 0x00 && bytes.slice(2, 8).every((b) => b === 0)) return true; // discard 100::/64
  return false;
}

/** True when the address must never be called from this server. Unparseable means blocked. */
export function isBlockedAddress(address: string): boolean {
  if (net.isIPv4(address)) return blockedV4(address.split('.').map(Number));
  const bytes = ipv6Bytes(address);
  return bytes === null ? true : blockedV6(bytes);
}

export interface ParsedEndpoint {
  protocol: 'https:' | 'http:';
  host: string;
  port: number;
}

/**
 * Reads the endpoint the owner typed: a host with an optional port, nothing else. A
 * leading http:// is understood only when private endpoints are deliberately allowed.
 */
export function parseEndpoint(raw: string, allowPrivate: boolean): ParsedEndpoint | string {
  let text = raw.trim();
  let protocol: 'https:' | 'http:' = 'https:';
  if (/^https:\/\//i.test(text)) text = text.slice(8);
  else if (/^http:\/\//i.test(text)) {
    if (!allowPrivate) return 'The endpoint must use https.';
    protocol = 'http:';
    text = text.slice(7);
  } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    return 'The endpoint must be a host name, with no address scheme other than https.';
  }
  if (text === '' || /[\s/?#@\\]/.test(text)) {
    return 'Enter the host only, without a path, bucket name or credentials.';
  }
  let hostPart = text;
  let port = protocol === 'https:' ? 443 : 80;
  const bracket = /^\[([0-9a-fA-F:.]+)\](?::(\d{1,5}))?$/.exec(text);
  if (bracket) {
    hostPart = bracket[1] as string;
    if (bracket[2]) port = Number(bracket[2]);
  } else {
    const colon = text.lastIndexOf(':');
    if (colon !== -1 && text.indexOf(':') === colon) {
      hostPart = text.slice(0, colon);
      port = Number(text.slice(colon + 1));
      if (!/^\d{1,5}$/.test(text.slice(colon + 1))) return 'The port is not valid.';
    } else if (colon !== -1) {
      return 'Enter an IPv6 address in square brackets.';
    }
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) return 'The port is not valid.';
  const host = hostPart.toLowerCase();
  const literal = net.isIP(host) !== 0;
  if (
    !literal &&
    !/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/.test(
      host,
    )
  ) {
    return 'That is not a valid host name.';
  }
  if (!allowPrivate && literal && isBlockedAddress(host)) return 'That address is not allowed.';
  return { protocol, host, port };
}

export type LookupFn = (
  hostname: string,
  options: dns.LookupAllOptions,
) => Promise<dns.LookupAddress[]>;

const defaultLookup: LookupFn = (hostname, options) => dns.promises.lookup(hostname, options);

export class AddressNotAllowedError extends Error {
  constructor() {
    super('address not allowed');
    this.name = 'AddressNotAllowedError';
  }
}

/**
 * A `lookup` function for sockets. The socket connects to exactly the address returned
 * here, so the check and the connection cannot disagree: a name that later points
 * somewhere else is resolved again, and checked again, on every new connection.
 */
export function guardedLookup(allowPrivate: boolean, resolver: LookupFn = defaultLookup) {
  return (
    hostname: string,
    options: dns.LookupOptions,
    callback: (
      error: NodeJS.ErrnoException | null,
      address?: string | dns.LookupAddress[],
      family?: number,
    ) => void,
  ): void => {
    resolver(hostname, { all: true, verbatim: true } as dns.LookupAllOptions)
      .then((addresses) => {
        if (addresses.length === 0) throw new Error('no address');
        if (!allowPrivate && addresses.some((entry) => isBlockedAddress(entry.address))) {
          throw new AddressNotAllowedError();
        }
        if ((options as { all?: boolean }).all) callback(null, addresses);
        else
          callback(
            null,
            (addresses[0] as dns.LookupAddress).address,
            (addresses[0] as dns.LookupAddress).family,
          );
      })
      .catch((error: NodeJS.ErrnoException) => callback(error));
  };
}
