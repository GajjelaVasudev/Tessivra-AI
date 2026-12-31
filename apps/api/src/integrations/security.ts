import net from "node:net";
import { AppError } from "../middleware/error-handler.js";

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata",
  "169.254.169.254",
]);

function isPrivateOrBlockedIpv4(ip: string): boolean {
  const octets = ip.split(".").map((n) => Number.parseInt(n, 10));
  if (octets.length !== 4 || octets.some((o) => Number.isNaN(o) || o < 0 || o > 255)) {
    return true;
  }
  const a = octets[0] ?? 0;
  const b = octets[1] ?? 0;

  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  return false;
}

function isPrivateOrBlockedIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === "::" || normalized === "::1") return true;
  if (
    normalized.startsWith("fe80:") ||
    normalized.startsWith("fc") ||
    normalized.startsWith("fd")
  ) {
    return true;
  }
  if (normalized.startsWith("::ffff:")) {
    const mappedV4 = normalized.slice("::ffff:".length);
    return isPrivateOrBlockedIpv4(mappedV4);
  }
  return false;
}

export interface ValidateExternalUrlOptions {
  requireHttps?: boolean;
  allowedHostnames?: readonly string[];
}

/**
 * Validates external URLs supplied in connector configs, webhook callbacks, or resource metadata
 * against SSRF attacks (private IP ranges, link-local cloud metadata, localhost, embedded creds).
 */
export function validateExternalResourceUrl(
  rawUrl: string,
  options: ValidateExternalUrlOptions = {},
): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new AppError(400, "INVALID_EXTERNAL_URL", "External URL is malformed");
  }

  const requireHttps = options.requireHttps ?? true;
  if (requireHttps && parsed.protocol !== "https:") {
    throw new AppError(400, "INSECURE_EXTERNAL_URL", "External URL must use HTTPS scheme");
  }
  if (!requireHttps && parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new AppError(400, "INVALID_EXTERNAL_URL", "Unsupported URL scheme");
  }

  if (parsed.username || parsed.password) {
    throw new AppError(
      400,
      "INVALID_EXTERNAL_URL",
      "External URL must not include embedded credentials",
    );
  }

  const rawHost = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (
    !rawHost ||
    BLOCKED_HOSTNAMES.has(rawHost) ||
    rawHost.endsWith(".local") ||
    rawHost.endsWith(".internal")
  ) {
    throw new AppError(400, "SSRF_BLOCKED_HOST", "Blocked internal or metadata hostname");
  }

  const ipFamily = net.isIP(rawHost);
  if (ipFamily === 4 && isPrivateOrBlockedIpv4(rawHost)) {
    throw new AppError(
      400,
      "SSRF_BLOCKED_HOST",
      "Private or link-local IPv4 addresses are blocked",
    );
  }
  if (ipFamily === 6 && isPrivateOrBlockedIpv6(rawHost)) {
    throw new AppError(400, "SSRF_BLOCKED_HOST", "Private or loopback IPv6 addresses are blocked");
  }

  if (options.allowedHostnames && options.allowedHostnames.length > 0) {
    const allowed = options.allowedHostnames.some(
      (h) => rawHost === h.toLowerCase() || rawHost.endsWith(`.${h.toLowerCase()}`),
    );
    if (!allowed) {
      throw new AppError(
        400,
        "DISALLOWED_EXTERNAL_HOST",
        "External URL host is outside the approved provider allow-list",
      );
    }
  }

  return parsed;
}

/**
 * Sanitizes untrusted external text metadata (e.g. Drive titles, event summaries) by stripping
 * dangerous ASCII control characters while preserving ordinary whitespace.
 */
export function sanitizeExternalText(raw: string, maxLength = 500): string {
  let out = "";
  for (let i = 0; i < raw.length && out.length < maxLength; i += 1) {
    const code = raw.charCodeAt(i);
    if (
      (code >= 0 && code <= 8) ||
      code === 11 ||
      code === 12 ||
      (code >= 14 && code <= 31) ||
      code === 127
    ) {
      continue;
    }
    out += raw[i] ?? "";
  }
  return out.trim();
}
