import { lookup } from "node:dns";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { Agent } from "undici";

export interface FetchOptions extends RequestInit {
  timeoutMs: number;
}

export interface RetryOptions {
  retries?: number;
  baseDelayMs?: number;
}

const nonPublic = new BlockList();
for (const [network, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 3]
] as const) nonPublic.addSubnet(network, bits);
nonPublic.addSubnet("2001::", 23, "ipv6");
nonPublic.addSubnet("2001:db8::", 32, "ipv6");
nonPublic.addSubnet("2002::", 16, "ipv6");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");

export function publicAddress(address: string): boolean {
  switch (isIP(address)) {
    case 4: return !nonPublic.check(address, "ipv4");
    case 6: return globalV6.check(address, "ipv6") && !nonPublic.check(address, "ipv6");
    default: return false;
  }
}

// Check the addresses returned by the socket's own lookup. A separate preflight
// DNS lookup would allow the address to change between validation and connect.
const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, answers) => {
    if (error) return callback(error, "");
    if (!answers.length || answers.some(({ address }) => !publicAddress(address))) {
      return callback(new Error("Destination is outside the permitted network."), "");
    }
    if (options.all) callback(null, answers);
    else callback(null, answers[0].address, answers[0].family);
  });
};

const dispatcher = new Agent({ connect: { lookup: publicLookup }, connections: 4 });
const maxResponseBytes = 5 * 1024 * 1024;
class PolicyError extends Error {}

function checkedUrl(value: string): URL {
  const url = new URL(value);
  const hosted = process.env.NODE_ENV === "production" || process.env.VERCEL;
  if ((url.protocol !== "https:" && (hosted || url.protocol !== "http:")) ||
      url.username || url.password || url.port || isIP(url.hostname.replace(/^\[|\]$/g, "")) ||
      !url.hostname.includes(".") || /(?:^|\.)(?:localhost|local|internal)\.?$/i.test(url.hostname)) {
    throw new PolicyError("Use a public HTTPS hostname on its standard port.");
  }
  return url;
}

async function limitedResponse(response: Response): Promise<Response> {
  if (!response.body) return response;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    if (Number(response.headers.get("content-length")) > maxResponseBytes) throw new PolicyError("Response exceeded 5 MiB.");
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxResponseBytes) throw new PolicyError("Response exceeded 5 MiB.");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return new Response(Buffer.concat(chunks), { headers: response.headers, status: response.status, statusText: response.statusText });
}

export async function fetchWithTimeout(url: string, options: FetchOptions): Promise<Response> {
  let target = checkedUrl(url);
  const { timeoutMs, ...init } = options;
  const timeout = AbortSignal.timeout(Math.min(timeoutMs, 30_000));
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
  const request = { ...init, signal, dispatcher, redirect: "manual" as const };
  for (let hops = 0; ; hops += 1) {
    const response = await fetch(target.href, request);
    if (![301, 302, 303, 307, 308].includes(response.status)) return limitedResponse(response);
    await response.body?.cancel();
    const location = response.headers.get("location");
    if (!location || hops >= 3 || (init.method ?? "GET") !== "GET") throw new PolicyError("Redirect denied.");
    const next = checkedUrl(new URL(location, target).href);
    if (next.origin !== target.origin) throw new PolicyError("Cross-origin redirect denied.");
    target = next;
  }
}

export async function fetchWithRetry(url: string, options: FetchOptions, retry: RetryOptions = {}): Promise<Response> {
  const retries = Math.min(retry.retries ?? 3, 3);
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetchWithTimeout(url, options);
      if (response.status < 500) return response;
      if (attempt === retries) throw new PolicyError("Source returned HTTP " + response.status);
    } catch (error) {
      if (error instanceof PolicyError || options.signal?.aborted) throw error;
      if (attempt === retries) throw new Error("Source request failed or timed out.");
    }
    await new Promise(resolve => setTimeout(resolve, (retry.baseDelayMs ?? 500) * 2 ** attempt));
  }
  throw new Error("Source request failed.");
}

async function get(url: string, userAgent: string, timeoutMs: number, accept: string): Promise<Response> {
  const response = await fetchWithRetry(url, { timeoutMs, headers: { "user-agent": userAgent, accept } });
  if (!response.ok) throw new Error("Source returned HTTP " + response.status);
  return response;
}

export async function fetchText(url: string, userAgent: string, timeoutMs: number): Promise<string> {
  return (await get(url, userAgent, timeoutMs, "text/html,application/xhtml+xml,application/xml,text/xml,*/*;q=0.8")).text();
}

export async function fetchJson(url: string, userAgent: string, timeoutMs: number): Promise<unknown> {
  const response = await get(url, userAgent, timeoutMs, "application/json,text/json,*/*;q=0.8");
  try {
    return await response.json();
  } catch {
    throw new Error("Source returned invalid JSON.");
  }
}
