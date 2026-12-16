import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from "node:dns";
import { BlockList, isIP } from "node:net";
import { Agent, fetch as undiciFetch } from "undici";

/**
 * A fetch for URLs that strangers typed in. Without it, "use my own endpoint"
 * would let anyone make this server call its own network: a database, another
 * service, or the cloud metadata address that hands out credentials.
 *
 *   - HTTPS only
 *   - the address is checked as the socket connects, not before, so a name that
 *     resolves differently the second time gains nothing
 *   - redirects are refused, since they could lead anywhere
 *   - the response is cut off at a size limit
 */
const MAX_RESPONSE_BYTES = 20 * 1024 * 1024;
const CONNECT_TIMEOUT_MS = 10_000;
const RESPONSE_TIMEOUT_MS = 300_000;

type Subnet = readonly [net: string, bits: number];

function blockList(family: "ipv4" | "ipv6", subnets: readonly Subnet[]): BlockList {
  const list = new BlockList();
  for (const [net, bits] of subnets) list.addSubnet(net, bits, family);
  return list;
}

const PRIVATE_V4 = blockList("ipv4", [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
]);
const GLOBAL_V6 = blockList("ipv6", [["2000::", 3]]);
/** Inside the global range, but documentation, or a tunnel to an IPv4 address. */
const SPECIAL_V6 = blockList("ipv6", [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]]);

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !PRIVATE_V4.check(address, "ipv4");
  // Everything outside the global range is refused, IPv4-mapped forms included.
  if (family === 6) return GLOBAL_V6.check(address, "ipv6") && !SPECIAL_V6.check(address, "ipv6");
  return false;
}

type Resolve = (host: string, opts: LookupOptions, cb: (err: Error | null, found: LookupAddress[]) => void) => void;
type LookupCallback = (err: Error | null, address?: string | LookupAddress[], family?: number) => void;

const systemResolve: Resolve = (host, opts, cb) =>
  dnsLookup(host, { ...opts, all: true }, (err, found) => cb(err, found as LookupAddress[]));

/** DNS lookup that only ever returns public addresses. `resolve` is a test seam. */
export function publicLookup(resolve: Resolve = systemResolve) {
  return (host: string, opts: LookupOptions, cb: LookupCallback): void => {
    resolve(host, opts, (err, found) => {
      if (err) return cb(err);
      const first = found[0];
      // One private address among public ones is already suspicious: refuse all.
      if (!first || !found.every((a) => isPublicAddress(a.address))) {
        return cb(new Error(`${host} is not a public address`));
      }
      if (opts.all) return cb(null, found);
      cb(null, first.address, first.family);
    });
  };
}

export function checkPublicUrl(input: string): URL {
  const url = new URL(input);
  if (url.protocol !== "https:") throw new Error("only https:// addresses are allowed");
  // Sockets skip the lookup for a literal IP address, so check it here.
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && !isPublicAddress(host)) throw new Error(`${host} is not a public address`);
  return url;
}

export function limitBytes(body: ReadableStream<Uint8Array>, max: number): ReadableStream<Uint8Array> {
  let seen = 0;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > max) controller.error(new Error("the response is too large"));
        else controller.enqueue(chunk);
      },
    }),
  );
}

export function createPublicFetch(maxBytes = MAX_RESPONSE_BYTES): typeof fetch {
  const agent = new Agent({
    connect: { lookup: publicLookup() as never, timeout: CONNECT_TIMEOUT_MS },
    headersTimeout: RESPONSE_TIMEOUT_MS,
    bodyTimeout: RESPONSE_TIMEOUT_MS,
  });
  return async (input, init) => {
    const url = checkPublicUrl(input instanceof Request ? input.url : String(input));
    const res = await undiciFetch(url, {
      ...(init as Record<string, unknown> | undefined),
      redirect: "error",
      dispatcher: agent,
    });
    const body = res.body ? limitBytes(res.body as unknown as ReadableStream<Uint8Array>, maxBytes) : null;
    return new Response(body, { status: res.status, statusText: res.statusText, headers: [...res.headers] });
  };
}
