import { z } from "zod";
import { AppError } from "./errors.js";

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata.google.internal",
  "metadata",
]);

function isIpv4(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
}

function ipv4ToInt(ip: string): number {
  const parts = ip.split(".").map(Number);
  return ((parts[0]! << 24) >>> 0) + (parts[1]! << 16) + (parts[2]! << 8) + parts[3]!;
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  const ranges: Array<[number, number]> = [
    [ipv4ToInt("0.0.0.0"), ipv4ToInt("0.255.255.255")],
    [ipv4ToInt("10.0.0.0"), ipv4ToInt("10.255.255.255")],
    [ipv4ToInt("100.64.0.0"), ipv4ToInt("100.127.255.255")],
    [ipv4ToInt("127.0.0.0"), ipv4ToInt("127.255.255.255")],
    [ipv4ToInt("169.254.0.0"), ipv4ToInt("169.254.255.255")],
    [ipv4ToInt("172.16.0.0"), ipv4ToInt("172.31.255.255")],
    [ipv4ToInt("192.0.0.0"), ipv4ToInt("192.0.0.255")],
    [ipv4ToInt("192.168.0.0"), ipv4ToInt("192.168.255.255")],
    [ipv4ToInt("198.18.0.0"), ipv4ToInt("198.19.255.255")],
    [ipv4ToInt("224.0.0.0"), ipv4ToInt("255.255.255.255")],
  ];
  return ranges.some(([start, end]) => n >= start && n <= end);
}

function isPrivateOrReservedIpv6(host: string): boolean {
  const h = host.toLowerCase();
  if (h === "::1" || h === "::") return true;
  if (h.startsWith("fc") || h.startsWith("fd")) return true; // ULA
  if (h.startsWith("fe80")) return true; // link-local
  if (h.startsWith("::ffff:")) {
    const mapped = h.slice("::ffff:".length);
    if (isIpv4(mapped)) return isPrivateOrReservedIpv4(mapped);
  }
  return false;
}

export function assertSafeUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new AppError("VALIDATION_ERROR", "Invalid URL", 400, { url: raw });
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new AppError(
      "UNSUPPORTED_URL",
      "Only http and https URLs are supported",
      400,
      { protocol: url.protocol },
    );
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!hostname) {
    throw new AppError("VALIDATION_ERROR", "URL must include a hostname", 400);
  }

  if (BLOCKED_HOSTNAMES.has(hostname) || hostname.endsWith(".localhost")) {
    throw new AppError(
      "UNSUPPORTED_URL",
      "URL host is not allowed",
      400,
      { hostname },
    );
  }

  if (isIpv4(hostname) && isPrivateOrReservedIpv4(hostname)) {
    throw new AppError(
      "UNSUPPORTED_URL",
      "Private or reserved IP addresses are not allowed",
      400,
      { hostname },
    );
  }

  if (hostname.includes(":") && isPrivateOrReservedIpv6(hostname)) {
    throw new AppError(
      "UNSUPPORTED_URL",
      "Private or reserved IP addresses are not allowed",
      400,
      { hostname },
    );
  }

  return url;
}

export function normalizeAuditUrl(url: URL): string {
  const normalized = new URL(url.toString());
  normalized.hash = "";
  // Stable cache key: lowercase host, keep path/query as-is except trailing slash on root
  normalized.hostname = normalized.hostname.toLowerCase();
  if (normalized.pathname === "") normalized.pathname = "/";
  return normalized.toString();
}

export const auditUrlSchema = z
  .object({
    url: z
      .string({ required_error: "url is required" })
      .trim()
      .min(1, "url is required")
      .max(2048, "url is too long"),
  })
  .transform((value) => {
    const parsed = assertSafeUrl(value.url);
    return { url: parsed, cacheKey: normalizeAuditUrl(parsed) };
  });

export type AuditInput = z.infer<typeof auditUrlSchema>;
