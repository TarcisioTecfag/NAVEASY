// Pure TypeScript JWT decoder and automatic page security auditor (v2).
// ZERO Electron imports so every function can be unit-tested directly in Vitest/Node.

import type {
  ApiSecurityFinding,
  CookieAuditItem,
  JwtClaims,
  JwtDecodeResult,
  MixedContentItem,
  NetworkHeader,
  SecurityAuditCookieInput,
  SecurityAuditInput,
  SecurityAuditReport,
  SecurityCheckItem,
  SecurityGrade,
  TlsSecurityDetails,
} from '../shared/types';

const MAX_JWT_LENGTH = 16384;
const BASE64URL_SEGMENT_RE = /^[A-Za-z0-9_-]+={0,2}$/;
const BASE64URL_OPTIONAL_SEGMENT_RE = /^[A-Za-z0-9_-]*={0,2}$/;
const JWT_TOKEN_CANDIDATE_RE =
  /^[A-Za-z0-9_-]{2,}\.[A-Za-z0-9_-]{2,}\.[A-Za-z0-9_-]*$/;
const EMBEDDED_JWT_RE =
  /\bey[A-Za-z0-9_-]{2,}\.(?:ey[A-Za-z0-9_-]{2,}|e30)\.[A-Za-z0-9_-]*/g;

const HSTS_MIN_RECOMMENDED_AGE = 15_552_000; // 180 days
const HSTS_IDEAL_AGE = 31_536_000; // 365 days
const TLS_EXPIRING_SOON_DAYS = 15;

const SAFE_REFERRER_POLICIES = new Set([
  'no-referrer',
  'same-origin',
  'strict-origin',
  'strict-origin-when-cross-origin',
  'origin',
  'origin-when-cross-origin',
]);

const PASSIVE_MIXED_TYPES = new Set([
  'image',
  'img',
  'media',
  'audio',
  'video',
  'track',
]);

const ACTIVE_MIXED_TYPES = new Set([
  'script',
  'stylesheet',
  'css',
  'js',
  'xhr',
  'fetch',
  'document',
  'subdocument',
  'iframe',
  'frame',
  'object',
  'embed',
  'font',
  'websocket',
  'eventsource',
  'manifest',
  'worker',
  'serviceworker',
  'sharedworker',
  'xslt',
  'ping',
  'cspviolationreport',
]);

const PASSIVE_EXTENSION_RE =
  /\.(?:png|jpe?g|gif|webp|avif|bmp|ico|svg|mp4|webm|ogg|ogv|mp3|wav|m4a|flac|vtt)(?:[?#].*)?$/i;

const SENSITIVE_PERMISSIONS_FEATURES = new Set([
  'camera',
  'microphone',
  'geolocation',
  'payment',
  'usb',
  'bluetooth',
  'serial',
  'hid',
  'display-capture',
]);

const SERVER_VERSION_LEAK_RE = /\/?\d+\.\d+/;
const WEAK_TLS_PROTOCOL_RE = /\b(?:ssl|tls\s*1\.0|tls\s*1\.1|tlsv1\.0|tlsv1\.1|tlsv1(?!\.\d))\b/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isLocalhostHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '::1' ||
    lower.endsWith('.localhost')
  );
}

function decodeBase64UrlToUtf8(
  segment: string,
): { ok: true; text: string } | { ok: false; error: string } {
  if (!segment || !BASE64URL_SEGMENT_RE.test(segment)) {
    return { ok: false, error: 'Invalid base64url characters in JWT segment' };
  }
  const stripped = segment.replace(/=+$/, '');
  if (stripped.length === 0 || stripped.length % 4 === 1) {
    return { ok: false, error: 'Invalid base64url length in JWT segment' };
  }
  const base64 = stripped.replace(/-/g, '+').replace(/_/g, '/');
  const padding = (4 - (base64.length % 4)) % 4;
  const padded = base64 + '='.repeat(padding);
  try {
    const buffer = Buffer.from(padded, 'base64');
    if (buffer.length === 0) {
      return { ok: false, error: 'Decoded JWT segment is empty' };
    }
    return { ok: true, text: buffer.toString('utf8') };
  } catch {
    return { ok: false, error: 'Failed to decode base64url segment' };
  }
}

function unixSecondsToIso(seconds: number | undefined): string | null {
  if (seconds === undefined || !Number.isFinite(seconds)) {
    return null;
  }
  const ms = seconds * 1000;
  if (!Number.isFinite(ms)) {
    return null;
  }
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function invalidJwtResult(
  raw: string,
  error: string,
  source?: string,
): JwtDecodeResult {
  return {
    raw,
    valid: false,
    error,
    source,
    header: null,
    payload: null,
    signature: '',
    signatureVerified: false,
    isAlgNone: false,
    isExpired: false,
    isNotYetValid: false,
    issuedAt: null,
    expiresAt: null,
    notBefore: null,
    claims: {},
    warnings: [],
  };
}

/**
 * Safely decodes a JWT (`header.payload.signature`) via base64url without executing code
 * or throwing on malformed tokens. Always marks `signatureVerified: false`.
 */
export function decodeJwtSafe(
  token: string,
  source?: string,
  nowMs: number = Date.now(),
): JwtDecodeResult {
  if (typeof token !== 'string') {
    return invalidJwtResult('', 'JWT token must be a string', source);
  }

  let trimmed = token.trim();
  if (/^bearer\s+/i.test(trimmed)) {
    trimmed = trimmed.replace(/^bearer\s+/i, '').trim();
  }

  if (trimmed.length === 0) {
    return invalidJwtResult('', 'JWT token is empty', source);
  }

  if (trimmed.length > MAX_JWT_LENGTH) {
    return invalidJwtResult(
      `${trimmed.slice(0, 256)}...`,
      `JWT token exceeds maximum allowed length (${MAX_JWT_LENGTH} characters)`,
      source,
    );
  }

  const segments = trimmed.split('.');
  if (segments.length !== 3) {
    return invalidJwtResult(
      trimmed,
      `JWT must contain exactly 3 dot-separated segments (found ${segments.length})`,
      source,
    );
  }

  const [headerSeg, payloadSeg, signatureSeg] = segments;

  if (!BASE64URL_OPTIONAL_SEGMENT_RE.test(signatureSeg)) {
    return invalidJwtResult(
      trimmed,
      'JWT signature segment contains invalid base64url characters',
      source,
    );
  }

  const decodedHeader = decodeBase64UrlToUtf8(headerSeg);
  if (!decodedHeader.ok) {
    return invalidJwtResult(
      trimmed,
      `Invalid header: ${decodedHeader.error}`,
      source,
    );
  }

  const decodedPayload = decodeBase64UrlToUtf8(payloadSeg);
  if (!decodedPayload.ok) {
    return invalidJwtResult(
      trimmed,
      `Invalid payload: ${decodedPayload.error}`,
      source,
    );
  }

  let parsedHeader: unknown;
  try {
    parsedHeader = JSON.parse(decodedHeader.text);
  } catch {
    return invalidJwtResult(trimmed, 'JWT header is not valid JSON', source);
  }

  if (!isPlainObject(parsedHeader)) {
    return invalidJwtResult(
      trimmed,
      'JWT header must be a JSON object',
      source,
    );
  }

  let parsedPayload: unknown;
  try {
    parsedPayload = JSON.parse(decodedPayload.text);
  } catch {
    return invalidJwtResult(trimmed, 'JWT payload is not valid JSON', source);
  }

  if (!isPlainObject(parsedPayload)) {
    return invalidJwtResult(
      trimmed,
      'JWT payload must be a JSON object',
      source,
    );
  }

  const algorithm =
    typeof parsedHeader.alg === 'string' && parsedHeader.alg.trim().length > 0
      ? parsedHeader.alg.trim()
      : undefined;
  const isAlgNone =
    algorithm !== undefined && algorithm.toLowerCase() === 'none';

  const claims: JwtClaims = {};
  if (typeof parsedPayload.sub === 'string') {
    claims.sub = parsedPayload.sub;
  }
  if (typeof parsedPayload.iss === 'string') {
    claims.iss = parsedPayload.iss;
  }
  if (typeof parsedPayload.aud === 'string') {
    claims.aud = parsedPayload.aud;
  } else if (
    Array.isArray(parsedPayload.aud) &&
    parsedPayload.aud.every((item) => typeof item === 'string')
  ) {
    claims.aud = parsedPayload.aud as string[];
  }
  if (
    typeof parsedPayload.exp === 'number' &&
    Number.isFinite(parsedPayload.exp)
  ) {
    claims.exp = parsedPayload.exp;
  }
  if (
    typeof parsedPayload.iat === 'number' &&
    Number.isFinite(parsedPayload.iat)
  ) {
    claims.iat = parsedPayload.iat;
  }
  if (
    typeof parsedPayload.nbf === 'number' &&
    Number.isFinite(parsedPayload.nbf)
  ) {
    claims.nbf = parsedPayload.nbf;
  }

  const nowSec = nowMs / 1000;
  const isExpired = claims.exp !== undefined && nowSec >= claims.exp;
  const isNotYetValid = claims.nbf !== undefined && nowSec < claims.nbf;

  const issuedAt = unixSecondsToIso(claims.iat);
  const expiresAt = unixSecondsToIso(claims.exp);
  const notBefore = unixSecondsToIso(claims.nbf);

  const warnings: string[] = [];
  if (isAlgNone) {
    warnings.push(
      'CRITICAL: JWT uses alg "none" (unsecured/unsigned token vulnerable to forgery).',
    );
  } else if (!algorithm) {
    warnings.push('JWT header is missing the "alg" claim.');
  }

  if (signatureSeg.length === 0 && !isAlgNone) {
    warnings.push('JWT signature segment is empty.');
  }

  if (isExpired) {
    warnings.push(
      expiresAt
        ? `Token is expired (expired at ${expiresAt}).`
        : 'Token is expired.',
    );
  }

  if (isNotYetValid) {
    warnings.push(
      notBefore
        ? `Token is not yet valid (valid starting at ${notBefore}).`
        : 'Token is not yet valid (nbf is in the future).',
    );
  }

  if (claims.exp === undefined) {
    warnings.push('Token has no expiration ("exp") claim.');
  }

  return {
    raw: trimmed,
    valid: true,
    source,
    header: parsedHeader,
    payload: parsedPayload,
    signature: signatureSeg,
    signatureVerified: false,
    algorithm,
    isAlgNone,
    isExpired,
    isNotYetValid,
    issuedAt,
    expiresAt,
    notBefore,
    claims,
    warnings,
  };
}

function toHeaderEntries(
  headers: NetworkHeader[] | Record<string, string | string[]>,
): NetworkHeader[] {
  if (Array.isArray(headers)) {
    return headers.filter(
      (h): h is NetworkHeader =>
        typeof h?.name === 'string' && typeof h?.value === 'string',
    );
  }
  if (!isPlainObject(headers)) {
    return [];
  }
  const result: NetworkHeader[] = [];
  for (const [name, rawVal] of Object.entries(headers)) {
    if (Array.isArray(rawVal)) {
      for (const v of rawVal) {
        if (typeof v === 'string') {
          result.push({ name, value: v });
        }
      }
    } else if (typeof rawVal === 'string') {
      result.push({ name, value: rawVal });
    }
  }
  return result;
}

function trySafeDecodeUriComponent(value: string): string {
  if (!value.includes('%')) {
    return value;
  }
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Extracts and safely decodes all valid JWTs discovered in HTTP headers
 * (`Authorization: Bearer ...`, `Cookie`, `Set-Cookie`, and custom JWT headers).
 */
export function extractJwtsFromHeaders(
  headers: NetworkHeader[] | Record<string, string | string[]>,
): JwtDecodeResult[] {
  const entries = toHeaderEntries(headers);
  const seen = new Set<string>();
  const results: JwtDecodeResult[] = [];

  const tryRecord = (candidate: string, source: string): void => {
    const cleaned = candidate.trim().replace(/^["']|["']$/g, '');
    if (!cleaned || cleaned.length > MAX_JWT_LENGTH) {
      return;
    }
    const decoded = decodeJwtSafe(cleaned, source);
    if (decoded.valid && !seen.has(decoded.raw)) {
      seen.add(decoded.raw);
      results.push(decoded);
    }
  };

  for (const { name, value } of entries) {
    const lowerName = name.trim().toLowerCase();
    const trimmedValue = value.trim();
    if (!lowerName || !trimmedValue) {
      continue;
    }

    if (lowerName === 'authorization' || lowerName === 'proxy-authorization') {
      const bearerMatch = /^bearer\s+([^\s,;]+)/i.exec(trimmedValue);
      if (bearerMatch) {
        tryRecord(bearerMatch[1], `header:${name}`);
      } else if (JWT_TOKEN_CANDIDATE_RE.test(trimmedValue)) {
        tryRecord(trimmedValue, `header:${name}`);
      }
      continue;
    }

    if (lowerName === 'cookie' || lowerName === 'set-cookie') {
      const lines = trimmedValue.split(/\r?\n/);
      for (const line of lines) {
        const parts = line.split(';');
        const pairs = lowerName === 'set-cookie' ? parts.slice(0, 1) : parts;
        for (const pair of pairs) {
          const eqIdx = pair.indexOf('=');
          if (eqIdx <= 0) continue;
          const cookieName = pair.slice(0, eqIdx).trim();
          const rawCookieVal = pair.slice(eqIdx + 1).trim();
          const unquoted = rawCookieVal.replace(/^["']|["']$/g, '');
          const decodedVal = trySafeDecodeUriComponent(unquoted);
          const candidate = decodedVal.replace(/^bearer\s+/i, '').trim();
          if (JWT_TOKEN_CANDIDATE_RE.test(candidate)) {
            tryRecord(candidate, `cookie:${cookieName}`);
          }
        }
      }
      continue;
    }

    const strippedBearer = trimmedValue.replace(/^bearer\s+/i, '').trim();
    if (JWT_TOKEN_CANDIDATE_RE.test(strippedBearer)) {
      tryRecord(strippedBearer, `header:${name}`);
      continue;
    }

    EMBEDDED_JWT_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = EMBEDDED_JWT_RE.exec(trimmedValue)) !== null) {
      tryRecord(match[0], `header:${name}`);
    }
  }

  return results;
}

// ============================================================================
// Page Security Auditor (v2)
// ============================================================================

export function normalizeHeadersMap(
  headers: Record<string, string | string[]> | NetworkHeader[],
): Map<string, string[]> {
  const map = new Map<string, string[]>();
  const entries = toHeaderEntries(headers);
  for (const { name, value } of entries) {
    const key = name.trim().toLowerCase();
    if (!key) continue;
    const list = map.get(key) ?? [];
    if (key === 'set-cookie') {
      for (const line of value.split(/\r?\n/)) {
        const trimmedLine = line.trim();
        if (trimmedLine) {
          list.push(trimmedLine);
        }
      }
    } else {
      list.push(value.trim());
    }
    map.set(key, list);
  }
  return map;
}

export function parseSetCookieHeader(
  headerValue: string,
): SecurityAuditCookieInput | null {
  const trimmed = headerValue.trim();
  if (!trimmed) return null;

  const segments = trimmed.split(';');
  const first = segments[0]?.trim() ?? '';
  const eqIdx = first.indexOf('=');
  if (eqIdx <= 0) return null;

  const name = first.slice(0, eqIdx).trim();
  if (!name) return null;

  let domain: string | undefined;
  let path: string | undefined;
  let httpOnly = false;
  let secure = false;
  let sameSite: string | null = null;

  for (let i = 1; i < segments.length; i += 1) {
    const attr = segments[i].trim();
    if (!attr) continue;
    const attrEq = attr.indexOf('=');
    const attrName = (attrEq === -1 ? attr : attr.slice(0, attrEq))
      .trim()
      .toLowerCase();
    const attrVal = attrEq === -1 ? '' : attr.slice(attrEq + 1).trim();

    switch (attrName) {
      case 'httponly':
        httpOnly = true;
        break;
      case 'secure':
        secure = true;
        break;
      case 'samesite':
        sameSite = attrVal || null;
        break;
      case 'domain':
        domain = attrVal || undefined;
        break;
      case 'path':
        path = attrVal || undefined;
        break;
      default:
        break;
    }
  }

  return { name, domain, path, httpOnly, secure, sameSite };
}

function normalizeSameSite(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw.trim();
  if (!cleaned) return null;
  const lower = cleaned.toLowerCase();
  if (lower === 'strict') return 'Strict';
  if (lower === 'lax') return 'Lax';
  if (lower === 'none') return 'None';
  return cleaned;
}

function parseCspDirectives(cspValue: string): Map<string, string[]> {
  const directives = new Map<string, string[]>();
  const parts = cspValue.split(';');
  for (const part of parts) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    const directiveName = tokens[0].toLowerCase();
    if (!directives.has(directiveName)) {
      directives.set(directiveName, tokens.slice(1));
    }
  }
  return directives;
}

function classifyMixedContentCategory(
  url: string,
  resourceType?: string,
): 'active' | 'passive' {
  const normalizedType = (resourceType ?? '').trim().toLowerCase();
  if (normalizedType) {
    if (PASSIVE_MIXED_TYPES.has(normalizedType)) {
      return 'passive';
    }
    if (ACTIVE_MIXED_TYPES.has(normalizedType)) {
      return 'active';
    }
  }
  if (PASSIVE_EXTENSION_RE.test(url)) {
    return 'passive';
  }
  return 'active';
}

function computeGrade(score: number): SecurityGrade {
  if (score >= 90) return 'A';
  if (score >= 80) return 'B';
  if (score >= 70) return 'C';
  if (score >= 60) return 'D';
  return 'F';
}

function enrichTlsDetails(
  raw: TlsSecurityDetails,
  nowMs: number,
): TlsSecurityDetails {
  const nowSec = nowMs / 1000;
  const validTo = Number.isFinite(raw.validTo) ? raw.validTo : 0;
  const validFrom = Number.isFinite(raw.validFrom) ? raw.validFrom : 0;
  const daysRemaining =
    validTo > 0 ? Math.floor((validTo - nowSec) / 86_400) : undefined;
  const isExpired =
    validTo > 0 ? nowSec > validTo : Boolean(raw.isExpired);
  const isExpiringSoon =
    !isExpired &&
    daysRemaining !== undefined &&
    daysRemaining < TLS_EXPIRING_SOON_DAYS;
  const isWeakProtocol =
    raw.isWeakProtocol ?? WEAK_TLS_PROTOCOL_RE.test(raw.protocol || '');

  return {
    ...raw,
    sanList: Array.isArray(raw.sanList) ? [...raw.sanList] : [],
    validFrom,
    validTo,
    daysRemaining,
    isExpired,
    isExpiringSoon,
    isWeakProtocol,
  };
}

/**
 * Automatically audits a page's transport security, TLS certificate, HTTP security headers,
 * Permissions-Policy, COOP/CORP, server version leaks, CORS policy, XHR/Fetch API findings,
 * mixed content subresources, and cookie flags.
 */
export function auditPageSecurity(
  input: SecurityAuditInput,
  nowMs: number = Date.now(),
): SecurityAuditReport {
  const url = typeof input.url === 'string' ? input.url.trim() : '';
  const viewportId = input.viewportId ?? 'default';

  let parsedUrl: URL | null = null;
  try {
    parsedUrl = new URL(url);
  } catch {
    parsedUrl = null;
  }

  const isHttps = parsedUrl
    ? parsedUrl.protocol === 'https:'
    : url.toLowerCase().startsWith('https://');
  const isLocalhost = parsedUrl ? isLocalhostHostname(parsedUrl.hostname) : false;
  const origin = parsedUrl ? parsedUrl.origin : url;

  const headerMap = normalizeHeadersMap(input.headers ?? {});
  const getHeaderValues = (name: string): string[] =>
    headerMap.get(name.toLowerCase()) ?? [];
  const getHeaderJoined = (name: string, sep = ', '): string | null => {
    const vals = getHeaderValues(name);
    return vals.length > 0 ? vals.join(sep) : null;
  };

  const checks: SecurityCheckItem[] = [];

  // 1. HTTPS Transport Check (localhost-aware)
  if (isHttps) {
    checks.push({
      id: 'https',
      title: 'HTTPS Transport',
      status: 'pass',
      summary: 'Page is served over encrypted HTTPS.',
      penalty: 0,
    });
  } else if (isLocalhost) {
    checks.push({
      id: 'https',
      title: 'HTTPS Transport',
      status: 'info',
      summary:
        'Local development environment (HTTP on localhost). Enable HTTPS in staging/production.',
      recommendation:
        'Use HTTPS with a valid TLS certificate in production environments.',
      penalty: 0,
    });
  } else {
    checks.push({
      id: 'https',
      title: 'HTTPS Transport',
      status: 'fail',
      summary: 'Page is served over unencrypted HTTP.',
      recommendation:
        'Serve the site over HTTPS with a valid TLS certificate and redirect HTTP traffic to HTTPS.',
      penalty: 20,
    });
  }

  // 2. TLS & Certificate Check
  const tlsDetails =
    isHttps && input.tls ? enrichTlsDetails(input.tls, nowMs) : null;

  if (!isHttps) {
    checks.push({
      id: 'tls',
      title: 'TLS & Certificate',
      status: 'info',
      summary: 'TLS certificate inspection applies only to HTTPS responses.',
      penalty: 0,
    });
  } else if (!tlsDetails) {
    checks.push({
      id: 'tls',
      title: 'TLS & Certificate',
      status: 'info',
      summary: 'TLS certificate details were not reported for this response.',
      penalty: 0,
    });
  } else if (tlsDetails.isExpired) {
    checks.push({
      id: 'tls',
      title: 'TLS & Certificate',
      status: 'fail',
      summary: `TLS certificate for "${tlsDetails.subjectName}" is expired (${tlsDetails.protocol}, ${tlsDetails.cipher}).`,
      recommendation: 'Renew and deploy a valid TLS certificate immediately.',
      penalty: 25,
    });
  } else if (tlsDetails.isWeakProtocol) {
    checks.push({
      id: 'tls',
      title: 'TLS & Certificate',
      status: 'fail',
      summary: `Deprecated TLS protocol negotiated (${tlsDetails.protocol} / ${tlsDetails.cipher}).`,
      recommendation:
        'Disable TLS 1.0/1.1 and SSL; enforce TLS 1.2 or TLS 1.3 with modern AEAD ciphers.',
      penalty: 20,
    });
  } else if (tlsDetails.isExpiringSoon) {
    checks.push({
      id: 'tls',
      title: 'TLS & Certificate',
      status: 'warn',
      summary: `TLS certificate expires soon (${tlsDetails.daysRemaining} day(s) remaining; ${tlsDetails.protocol}, issuer: ${tlsDetails.issuer}).`,
      recommendation:
        'Renew the TLS certificate before expiration (recommended > 15 days margin).',
      penalty: 8,
    });
  } else {
    const daysText =
      typeof tlsDetails.daysRemaining === 'number'
        ? `, valid for ${tlsDetails.daysRemaining}d`
        : '';
    checks.push({
      id: 'tls',
      title: 'TLS & Certificate',
      status: 'pass',
      summary: `Strong TLS connection (${tlsDetails.protocol}, ${tlsDetails.cipher}${daysText}).`,
      penalty: 0,
    });
  }

  // 3. Content-Security-Policy (CSP)
  const cspValues = getHeaderValues('content-security-policy');
  const cspRaw = cspValues.length > 0 ? cspValues.join('; ') : null;
  const cspReportOnly = getHeaderJoined(
    'content-security-policy-report-only',
    '; ',
  );
  let cspHasRestrictiveFrameAncestors = false;

  if (!cspRaw) {
    checks.push({
      id: 'csp',
      title: 'Content-Security-Policy',
      status: 'fail',
      headerName: 'Content-Security-Policy',
      headerValue: null,
      summary: cspReportOnly
        ? 'Only Content-Security-Policy-Report-Only is set; no enforcing CSP header is present.'
        : 'Content-Security-Policy header is missing.',
      recommendation:
        "Add a strict Content-Security-Policy defining default-src 'self', script-src without 'unsafe-inline'/'unsafe-eval', and frame-ancestors.",
      penalty: 20,
    });
  } else {
    const directives = parseCspDirectives(cspRaw);
    const weaknesses: string[] = [];
    let cspPenalty = 0;

    const scriptValues =
      directives.get('script-src') ?? directives.get('default-src') ?? [];
    const defaultValues = directives.get('default-src') ?? [];
    const styleValues = directives.get('style-src') ?? [];
    const frameAncestorsValues = directives.get('frame-ancestors');

    const hasUnsafeInline =
      scriptValues.some((v) => v.toLowerCase() === "'unsafe-inline'") ||
      defaultValues.some((v) => v.toLowerCase() === "'unsafe-inline'") ||
      styleValues.some((v) => v.toLowerCase() === "'unsafe-inline'");

    const hasUnsafeEval =
      scriptValues.some((v) => v.toLowerCase() === "'unsafe-eval'") ||
      defaultValues.some((v) => v.toLowerCase() === "'unsafe-eval'");

    const wildcardDirectives: string[] = [];
    for (const [dirName, vals] of directives.entries()) {
      if (vals.some((v) => v === '*')) {
        wildcardDirectives.push(dirName);
      }
    }

    if (hasUnsafeInline) {
      weaknesses.push("allows 'unsafe-inline'");
      cspPenalty += 6;
    }
    if (hasUnsafeEval) {
      weaknesses.push("allows 'unsafe-eval'");
      cspPenalty += 6;
    }
    if (wildcardDirectives.length > 0) {
      weaknesses.push(`uses wildcard '*' in ${wildcardDirectives.join(', ')}`);
      cspPenalty += 6;
    }
    if (!directives.has('default-src')) {
      weaknesses.push("missing 'default-src' fallback directive");
      cspPenalty += 4;
    }
    if (!frameAncestorsValues || frameAncestorsValues.length === 0) {
      weaknesses.push("missing 'frame-ancestors' directive");
      cspPenalty += 3;
    } else if (!frameAncestorsValues.includes('*')) {
      cspHasRestrictiveFrameAncestors = true;
    }

    cspPenalty = Math.min(15, cspPenalty);

    if (weaknesses.length === 0) {
      checks.push({
        id: 'csp',
        title: 'Content-Security-Policy',
        status: 'pass',
        headerName: 'Content-Security-Policy',
        headerValue: cspRaw,
        summary: 'Strong Content-Security-Policy header is configured.',
        penalty: 0,
      });
    } else {
      checks.push({
        id: 'csp',
        title: 'Content-Security-Policy',
        status: 'warn',
        headerName: 'Content-Security-Policy',
        headerValue: cspRaw,
        summary: `Weak Content-Security-Policy: ${weaknesses.join('; ')}.`,
        recommendation:
          "Remove 'unsafe-inline', 'unsafe-eval', and wildcard '*' sources; define default-src 'self' and frame-ancestors.",
        penalty: cspPenalty,
      });
    }
  }

  // 4. Strict-Transport-Security (HSTS)
  const hstsRaw = getHeaderJoined('strict-transport-security');
  if (!isHttps) {
    checks.push({
      id: 'hsts',
      title: 'Strict-Transport-Security (HSTS)',
      status: 'info',
      headerName: 'Strict-Transport-Security',
      headerValue: hstsRaw,
      summary: 'HSTS is ignored by browsers on non-HTTPS origins.',
      recommendation:
        'Enable HTTPS and set Strict-Transport-Security: max-age=31536000; includeSubDomains; preload.',
      penalty: 0,
    });
  } else if (!hstsRaw) {
    checks.push({
      id: 'hsts',
      title: 'Strict-Transport-Security (HSTS)',
      status: 'fail',
      headerName: 'Strict-Transport-Security',
      headerValue: null,
      summary:
        'Strict-Transport-Security (HSTS) header is missing on HTTPS page.',
      recommendation:
        'Add Strict-Transport-Security: max-age=31536000; includeSubDomains; preload.',
      penalty: 15,
    });
  } else {
    const maxAgeMatch = /(?:^|;\s*)max-age\s*=\s*"?(\d+)"?/i.exec(hstsRaw);
    const maxAge = maxAgeMatch
      ? Number.parseInt(maxAgeMatch[1], 10)
      : Number.NaN;
    const hasIncludeSubDomains = /(?:^|;\s*)includesubdomains(?:\s*;|$)/i.test(
      hstsRaw,
    );
    const hasPreload = /(?:^|;\s*)preload(?:\s*;|$)/i.test(hstsRaw);

    if (!Number.isFinite(maxAge) || maxAge <= 0) {
      checks.push({
        id: 'hsts',
        title: 'Strict-Transport-Security (HSTS)',
        status: 'fail',
        headerName: 'Strict-Transport-Security',
        headerValue: hstsRaw,
        summary: 'HSTS header is missing a valid positive max-age directive.',
        recommendation:
          'Set Strict-Transport-Security: max-age=31536000; includeSubDomains; preload.',
        penalty: 15,
      });
    } else if (maxAge < HSTS_MIN_RECOMMENDED_AGE) {
      checks.push({
        id: 'hsts',
        title: 'Strict-Transport-Security (HSTS)',
        status: 'warn',
        headerName: 'Strict-Transport-Security',
        headerValue: hstsRaw,
        summary: `HSTS max-age (${maxAge}s) is below the recommended minimum (${HSTS_MIN_RECOMMENDED_AGE}s / 6 months; ${HSTS_IDEAL_AGE}s / 1 year preferred).`,
        recommendation:
          'Increase HSTS max-age to at least 31536000 (1 year) with includeSubDomains.',
        penalty: 8,
      });
    } else if (!hasIncludeSubDomains) {
      checks.push({
        id: 'hsts',
        title: 'Strict-Transport-Security (HSTS)',
        status: 'warn',
        headerName: 'Strict-Transport-Security',
        headerValue: hstsRaw,
        summary: `HSTS max-age (${maxAge}s) is sufficient, but includeSubDomains is missing.`,
        recommendation:
          'Add includeSubDomains (and optionally preload) to protect subdomains.',
        penalty: 4,
      });
    } else {
      const preloadNote = hasPreload
        ? ' with includeSubDomains and preload'
        : ' with includeSubDomains (consider adding preload)';
      const durationNote =
        maxAge < HSTS_IDEAL_AGE
          ? ` (${maxAge}s; 31536000s / 1 year ideal)`
          : ` (${maxAge}s)`;
      checks.push({
        id: 'hsts',
        title: 'Strict-Transport-Security (HSTS)',
        status: 'pass',
        headerName: 'Strict-Transport-Security',
        headerValue: hstsRaw,
        summary: `HSTS is enabled${durationNote}${preloadNote}.`,
        penalty: 0,
      });
    }
  }

  // 5. X-Frame-Options
  const xfoRaw = getHeaderJoined('x-frame-options');
  const xfoNormalized = xfoRaw?.trim().toUpperCase() ?? null;

  if (xfoNormalized === 'DENY' || xfoNormalized === 'SAMEORIGIN') {
    checks.push({
      id: 'x-frame-options',
      title: 'X-Frame-Options',
      status: 'pass',
      headerName: 'X-Frame-Options',
      headerValue: xfoRaw,
      summary: `Clickjacking protection active via X-Frame-Options: ${xfoNormalized}.`,
      penalty: 0,
    });
  } else if (cspHasRestrictiveFrameAncestors) {
    checks.push({
      id: 'x-frame-options',
      title: 'X-Frame-Options',
      status: 'pass',
      headerName: 'X-Frame-Options',
      headerValue: xfoRaw,
      summary:
        'Clickjacking protection is enforced by CSP frame-ancestors directive.',
      penalty: 0,
    });
  } else if (xfoRaw) {
    checks.push({
      id: 'x-frame-options',
      title: 'X-Frame-Options',
      status: 'warn',
      headerName: 'X-Frame-Options',
      headerValue: xfoRaw,
      summary: `X-Frame-Options has an invalid or deprecated value ("${xfoRaw}").`,
      recommendation:
        'Set X-Frame-Options: DENY or SAMEORIGIN and define CSP frame-ancestors.',
      penalty: 6,
    });
  } else {
    checks.push({
      id: 'x-frame-options',
      title: 'X-Frame-Options',
      status: 'fail',
      headerName: 'X-Frame-Options',
      headerValue: null,
      summary:
        'Missing X-Frame-Options header and CSP frame-ancestors directive (clickjacking risk).',
      recommendation:
        'Set X-Frame-Options: DENY (or SAMEORIGIN) and CSP frame-ancestors.',
      penalty: 10,
    });
  }

  // 6. X-Content-Type-Options
  const xctoRaw = getHeaderJoined('x-content-type-options');
  const xctoValues = getHeaderValues('x-content-type-options')
    .flatMap((v) => v.split(','))
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);

  if (xctoValues.length > 0 && xctoValues.every((v) => v === 'nosniff')) {
    checks.push({
      id: 'x-content-type-options',
      title: 'X-Content-Type-Options',
      status: 'pass',
      headerName: 'X-Content-Type-Options',
      headerValue: xctoRaw,
      summary: 'MIME-type sniffing protection is enabled (nosniff).',
      penalty: 0,
    });
  } else {
    checks.push({
      id: 'x-content-type-options',
      title: 'X-Content-Type-Options',
      status: 'fail',
      headerName: 'X-Content-Type-Options',
      headerValue: xctoRaw,
      summary: xctoRaw
        ? `X-Content-Type-Options is set to "${xctoRaw}" instead of "nosniff".`
        : 'X-Content-Type-Options header is missing.',
      recommendation: 'Set X-Content-Type-Options: nosniff.',
      penalty: 10,
    });
  }

  // 7. Referrer-Policy
  const referrerRaw = getHeaderJoined('referrer-policy');
  if (!referrerRaw) {
    checks.push({
      id: 'referrer-policy',
      title: 'Referrer-Policy',
      status: 'warn',
      headerName: 'Referrer-Policy',
      headerValue: null,
      summary: 'Referrer-Policy header is missing.',
      recommendation:
        'Set Referrer-Policy: strict-origin-when-cross-origin or no-referrer.',
      penalty: 6,
    });
  } else {
    const tokens = referrerRaw
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
    const effectivePolicy = tokens[tokens.length - 1] ?? '';

    if (effectivePolicy === 'unsafe-url') {
      checks.push({
        id: 'referrer-policy',
        title: 'Referrer-Policy',
        status: 'fail',
        headerName: 'Referrer-Policy',
        headerValue: referrerRaw,
        summary:
          'Referrer-Policy is set to "unsafe-url", leaking full URLs (including query strings) across origins.',
        recommendation:
          'Change Referrer-Policy to strict-origin-when-cross-origin or no-referrer.',
        penalty: 8,
      });
    } else if (effectivePolicy === 'no-referrer-when-downgrade') {
      checks.push({
        id: 'referrer-policy',
        title: 'Referrer-Policy',
        status: 'warn',
        headerName: 'Referrer-Policy',
        headerValue: referrerRaw,
        summary:
          'Referrer-Policy uses "no-referrer-when-downgrade", which sends full URLs on HTTPS-to-HTTPS cross-origin navigation.',
        recommendation:
          'Use strict-origin-when-cross-origin or no-referrer instead.',
        penalty: 6,
      });
    } else if (SAFE_REFERRER_POLICIES.has(effectivePolicy)) {
      checks.push({
        id: 'referrer-policy',
        title: 'Referrer-Policy',
        status: 'pass',
        headerName: 'Referrer-Policy',
        headerValue: referrerRaw,
        summary: `Referrer-Policy is safely configured (${effectivePolicy}).`,
        penalty: 0,
      });
    } else {
      checks.push({
        id: 'referrer-policy',
        title: 'Referrer-Policy',
        status: 'warn',
        headerName: 'Referrer-Policy',
        headerValue: referrerRaw,
        summary: `Referrer-Policy has an unrecognized directive ("${effectivePolicy}").`,
        recommendation:
          'Set Referrer-Policy: strict-origin-when-cross-origin or no-referrer.',
        penalty: 5,
      });
    }
  }

  // 8. Permissions-Policy (advisory when absent, warns on overly broad wildcards)
  const permissionsRaw = getHeaderJoined('permissions-policy');
  if (!permissionsRaw) {
    checks.push({
      id: 'permissions-policy',
      title: 'Permissions-Policy',
      status: 'info',
      headerName: 'Permissions-Policy',
      headerValue: null,
      summary:
        'Permissions-Policy header is not set (consider restricting camera, microphone, and geolocation).',
      recommendation:
        'Add Permissions-Policy: camera=(), microphone=(), geolocation=() to disable unused browser APIs.',
      penalty: 0,
    });
  } else {
    const wildcardSensitive: string[] = [];
    for (const part of permissionsRaw.split(',')) {
      const eqIdx = part.indexOf('=');
      if (eqIdx <= 0) continue;
      const feature = part.slice(0, eqIdx).trim().toLowerCase();
      const allowlist = part.slice(eqIdx + 1).trim();
      if (
        SENSITIVE_PERMISSIONS_FEATURES.has(feature) &&
        (allowlist === '*' || /\(\s*\*\s*\)/.test(allowlist))
      ) {
        wildcardSensitive.push(feature);
      }
    }

    if (wildcardSensitive.length > 0) {
      checks.push({
        id: 'permissions-policy',
        title: 'Permissions-Policy',
        status: 'warn',
        headerName: 'Permissions-Policy',
        headerValue: permissionsRaw,
        summary: `Permissions-Policy grants wildcard (*) access to sensitive feature(s): ${wildcardSensitive.join(', ')}.`,
        recommendation:
          'Restrict sensitive features to () or (self) instead of wildcard (*).',
        penalty: 4,
      });
    } else {
      checks.push({
        id: 'permissions-policy',
        title: 'Permissions-Policy',
        status: 'pass',
        headerName: 'Permissions-Policy',
        headerValue: permissionsRaw,
        summary: 'Permissions-Policy header restricts powerful browser features.',
        penalty: 0,
      });
    }
  }

  // 9. Cross-Origin-Opener-Policy (COOP)
  const coopRaw = getHeaderJoined('cross-origin-opener-policy');
  const coopNormalized = coopRaw?.split(';')[0]?.trim().toLowerCase() ?? null;
  if (!coopNormalized) {
    checks.push({
      id: 'coop',
      title: 'Cross-Origin-Opener-Policy (COOP)',
      status: 'info',
      headerName: 'Cross-Origin-Opener-Policy',
      headerValue: null,
      summary:
        'Cross-Origin-Opener-Policy header is not set (optional cross-origin browsing context isolation).',
      recommendation:
        'Consider setting Cross-Origin-Opener-Policy: same-origin to isolate top-level windows from XS-Leaks.',
      penalty: 0,
    });
  } else if (
    coopNormalized === 'same-origin' ||
    coopNormalized === 'same-origin-allow-popups'
  ) {
    checks.push({
      id: 'coop',
      title: 'Cross-Origin-Opener-Policy (COOP)',
      status: 'pass',
      headerName: 'Cross-Origin-Opener-Policy',
      headerValue: coopRaw,
      summary: `Cross-Origin-Opener-Policy is configured (${coopNormalized}).`,
      penalty: 0,
    });
  } else {
    checks.push({
      id: 'coop',
      title: 'Cross-Origin-Opener-Policy (COOP)',
      status: 'warn',
      headerName: 'Cross-Origin-Opener-Policy',
      headerValue: coopRaw,
      summary: `Cross-Origin-Opener-Policy is set to "${coopNormalized}", which does not isolate the browsing context.`,
      recommendation:
        'Set Cross-Origin-Opener-Policy: same-origin or same-origin-allow-popups.',
      penalty: 3,
    });
  }

  // 10. Cross-Origin-Resource-Policy (CORP)
  const corpRaw = getHeaderJoined('cross-origin-resource-policy');
  const corpNormalized = corpRaw?.trim().toLowerCase() ?? null;
  if (!corpNormalized) {
    checks.push({
      id: 'corp',
      title: 'Cross-Origin-Resource-Policy (CORP)',
      status: 'info',
      headerName: 'Cross-Origin-Resource-Policy',
      headerValue: null,
      summary:
        'Cross-Origin-Resource-Policy header is not set (optional Spectre/cross-origin read mitigation).',
      recommendation:
        'Consider setting Cross-Origin-Resource-Policy: same-origin or same-site.',
      penalty: 0,
    });
  } else if (corpNormalized === 'same-origin' || corpNormalized === 'same-site') {
    checks.push({
      id: 'corp',
      title: 'Cross-Origin-Resource-Policy (CORP)',
      status: 'pass',
      headerName: 'Cross-Origin-Resource-Policy',
      headerValue: corpRaw,
      summary: `Cross-Origin-Resource-Policy restricts cross-origin embedding (${corpNormalized}).`,
      penalty: 0,
    });
  } else if (corpNormalized === 'cross-origin') {
    checks.push({
      id: 'corp',
      title: 'Cross-Origin-Resource-Policy (CORP)',
      status: 'info',
      headerName: 'Cross-Origin-Resource-Policy',
      headerValue: corpRaw,
      summary:
        'Cross-Origin-Resource-Policy explicitly allows cross-origin loading (cross-origin).',
      penalty: 0,
    });
  } else {
    checks.push({
      id: 'corp',
      title: 'Cross-Origin-Resource-Policy (CORP)',
      status: 'warn',
      headerName: 'Cross-Origin-Resource-Policy',
      headerValue: corpRaw,
      summary: `Unrecognized Cross-Origin-Resource-Policy value ("${corpRaw}").`,
      recommendation:
        'Use same-origin, same-site, or cross-origin for Cross-Origin-Resource-Policy.',
      penalty: 3,
    });
  }

  // 11. Server / Stack Information Disclosure
  const serverRaw = getHeaderJoined('server');
  const poweredByRaw = getHeaderJoined('x-powered-by');
  const aspNetVerRaw = getHeaderJoined('x-aspnet-version');
  const aspNetMvcRaw = getHeaderJoined('x-aspnetmvc-version');
  const leakedHeaders: string[] = [];

  if (serverRaw && SERVER_VERSION_LEAK_RE.test(serverRaw)) {
    leakedHeaders.push(`Server: ${serverRaw}`);
  }
  if (poweredByRaw) {
    leakedHeaders.push(`X-Powered-By: ${poweredByRaw}`);
  }
  if (aspNetVerRaw) {
    leakedHeaders.push(`X-AspNet-Version: ${aspNetVerRaw}`);
  }
  if (aspNetMvcRaw) {
    leakedHeaders.push(`X-AspNetMvc-Version: ${aspNetMvcRaw}`);
  }

  if (leakedHeaders.length > 0) {
    checks.push({
      id: 'server-leak',
      title: 'Server & Stack Disclosure',
      status: 'warn',
      headerName: poweredByRaw ? 'X-Powered-By' : 'Server',
      headerValue: leakedHeaders.join(' | '),
      summary: `Response exposes backend stack/version details (${leakedHeaders.join('; ')}).`,
      recommendation:
        'Remove X-Powered-By / version headers and strip exact software versions from the Server header.',
      penalty: 3,
    });
  } else {
    checks.push({
      id: 'server-leak',
      title: 'Server & Stack Disclosure',
      status: 'pass',
      headerName: 'Server',
      headerValue: serverRaw,
      summary: 'No detailed server version or X-Powered-By stack headers leaked.',
      penalty: 0,
    });
  }

  // 12. Document CORS Policy
  const acaoRaw = getHeaderJoined('access-control-allow-origin');
  const acacRaw = getHeaderJoined('access-control-allow-credentials');
  const allowCredentials = acacRaw?.trim().toLowerCase() === 'true';
  const acaoTrimmed = acaoRaw?.trim() ?? null;

  if (!acaoTrimmed) {
    checks.push({
      id: 'cors',
      title: 'CORS Policy',
      status: 'pass',
      headerName: 'Access-Control-Allow-Origin',
      headerValue: null,
      summary:
        'No Access-Control-Allow-Origin header present (strict Same-Origin Policy applies).',
      penalty: 0,
    });
  } else if (acaoTrimmed === '*' && allowCredentials) {
    checks.push({
      id: 'cors',
      title: 'CORS Policy',
      status: 'fail',
      headerName: 'Access-Control-Allow-Origin',
      headerValue: `${acaoTrimmed} (Credentials: true)`,
      summary:
        'CRITICAL CORS misconfiguration: Access-Control-Allow-Origin "*" combined with Access-Control-Allow-Credentials: true.',
      recommendation:
        'Never combine wildcard "*" with Access-Control-Allow-Credentials: true. Allowlist explicit trusted origins.',
      penalty: 25,
    });
  } else if (acaoTrimmed.toLowerCase() === 'null') {
    checks.push({
      id: 'cors',
      title: 'CORS Policy',
      status: allowCredentials ? 'fail' : 'warn',
      headerName: 'Access-Control-Allow-Origin',
      headerValue: allowCredentials ? 'null (Credentials: true)' : 'null',
      summary:
        'Dangerous CORS policy: Access-Control-Allow-Origin "null" can be bypassed using sandboxed iframes.',
      recommendation:
        'Replace "null" with an explicit allowlist of trusted origins.',
      penalty: allowCredentials ? 20 : 10,
    });
  } else if (acaoTrimmed === '*') {
    checks.push({
      id: 'cors',
      title: 'CORS Policy',
      status: 'warn',
      headerName: 'Access-Control-Allow-Origin',
      headerValue: acaoTrimmed,
      summary:
        'Overly broad CORS header (Access-Control-Allow-Origin: *) allows any origin to read responses.',
      recommendation:
        'Restrict Access-Control-Allow-Origin to explicit trusted origins if responses contain sensitive data.',
      penalty: 8,
    });
  } else if (
    allowCredentials &&
    acaoTrimmed.toLowerCase().startsWith('http://')
  ) {
    checks.push({
      id: 'cors',
      title: 'CORS Policy',
      status: 'warn',
      headerName: 'Access-Control-Allow-Origin',
      headerValue: `${acaoTrimmed} (Credentials: true)`,
      summary: `CORS grants credentialed access to insecure HTTP origin "${acaoTrimmed}".`,
      recommendation:
        'Only allow HTTPS origins when Access-Control-Allow-Credentials: true is enabled.',
      penalty: 8,
    });
  } else {
    checks.push({
      id: 'cors',
      title: 'CORS Policy',
      status: 'pass',
      headerName: 'Access-Control-Allow-Origin',
      headerValue: acaoTrimmed,
      summary: `CORS restricts access to specific origin (${acaoTrimmed}).`,
      penalty: 0,
    });
  }

  // 13. API Responses Security Audit (XHR / Fetch CORS & Set-Cookie)
  const apiResponses = input.apiResponses ?? [];
  const apiFindings: ApiSecurityFinding[] = [];
  const seenApiFindings = new Set<string>();

  const pushApiFinding = (finding: ApiSecurityFinding): void => {
    const key = `${finding.method}|${finding.url}|${finding.category}|${finding.title}`;
    if (!seenApiFindings.has(key)) {
      seenApiFindings.add(key);
      apiFindings.push(finding);
    }
  };

  for (const apiRes of apiResponses) {
    const apiUrl = typeof apiRes?.url === 'string' ? apiRes.url.trim() : '';
    if (!apiUrl) continue;
    const apiMethod = (apiRes.method || 'GET').toUpperCase();
    const apiIsHttps = apiUrl.toLowerCase().startsWith('https://');
    const apiHeaderMap = normalizeHeadersMap(apiRes.headers ?? {});
    const getApiHeader = (name: string): string | null => {
      const vals = apiHeaderMap.get(name.toLowerCase()) ?? [];
      return vals.length > 0 ? vals.join(', ') : null;
    };

    const apiAcao = getApiHeader('access-control-allow-origin')?.trim() ?? null;
    const apiAcac =
      getApiHeader('access-control-allow-credentials')?.trim().toLowerCase() ===
      'true';

    if (apiAcao === '*' && apiAcac) {
      pushApiFinding({
        url: apiUrl,
        method: apiMethod,
        status: apiRes.status,
        category: 'cors',
        severity: 'fail',
        title: 'Critical API CORS wildcard with credentials',
        detail:
          'API returns Access-Control-Allow-Origin: * together with Access-Control-Allow-Credentials: true.',
        recommendation:
          'Explicitly allowlist trusted origins instead of "*" when credentials are enabled.',
      });
    } else if (apiAcao?.toLowerCase() === 'null') {
      pushApiFinding({
        url: apiUrl,
        method: apiMethod,
        status: apiRes.status,
        category: 'cors',
        severity: apiAcac ? 'fail' : 'warn',
        title: 'Dangerous API CORS "null" origin',
        detail: apiAcac
          ? 'API allows origin "null" with Access-Control-Allow-Credentials: true.'
          : 'API returns Access-Control-Allow-Origin: null.',
        recommendation: 'Avoid allowing the "null" origin on API endpoints.',
      });
    } else if (apiAcao === '*') {
      pushApiFinding({
        url: apiUrl,
        method: apiMethod,
        status: apiRes.status,
        category: 'cors',
        severity: 'warn',
        title: 'Wildcard API CORS policy (*)',
        detail:
          'API returns Access-Control-Allow-Origin: *, allowing any web origin to read responses.',
        recommendation:
          'Restrict Access-Control-Allow-Origin to explicit trusted origins if responses are non-public.',
      });
    }

    const apiSetCookies: string[] = [
      ...(apiHeaderMap.get('set-cookie') ?? []),
      ...(apiRes.setCookieHeaders ?? []).flatMap((line) =>
        typeof line === 'string' ? line.split(/\r?\n/) : [],
      ),
    ];

    for (const rawCookie of apiSetCookies) {
      const parsedCookie = parseSetCookieHeader(rawCookie);
      if (!parsedCookie) continue;
      const sameSite = normalizeSameSite(parsedCookie.sameSite);
      const secure = Boolean(parsedCookie.secure);
      const httpOnly = Boolean(parsedCookie.httpOnly);

      if (sameSite?.toLowerCase() === 'none' && !secure) {
        pushApiFinding({
          url: apiUrl,
          method: apiMethod,
          status: apiRes.status,
          category: 'cookie',
          severity: 'fail',
          title: `API cookie "${parsedCookie.name}" has SameSite=None without Secure`,
          detail:
            'Set-Cookie from API endpoint specifies SameSite=None without the mandatory Secure attribute.',
          recommendation:
            'Always pair SameSite=None with the Secure flag on HTTPS endpoints.',
        });
      } else if (apiIsHttps && !secure) {
        pushApiFinding({
          url: apiUrl,
          method: apiMethod,
          status: apiRes.status,
          category: 'cookie',
          severity: 'fail',
          title: `API cookie "${parsedCookie.name}" missing Secure flag`,
          detail:
            'HTTPS API endpoint sets a cookie without the Secure flag.',
          recommendation: 'Add the Secure attribute to all HTTPS API cookies.',
        });
      } else if (!httpOnly || !sameSite) {
        const missingFlags: string[] = [];
        if (!httpOnly) missingFlags.push('HttpOnly');
        if (!sameSite) missingFlags.push('SameSite');
        pushApiFinding({
          url: apiUrl,
          method: apiMethod,
          status: apiRes.status,
          category: 'cookie',
          severity: 'warn',
          title: `API cookie "${parsedCookie.name}" missing ${missingFlags.join(' & ')}`,
          detail: `Set-Cookie from API endpoint omits ${missingFlags.join(' and ')}.`,
          recommendation:
            'Set HttpOnly and SameSite=Lax (or Strict) on session/auth API cookies.',
        });
      }
    }
  }

  if (apiResponses.length === 0) {
    checks.push({
      id: 'api-security',
      title: 'API Security (XHR / Fetch)',
      status: 'info',
      summary: 'No XHR/Fetch API calls observed yet for this page.',
      penalty: 0,
    });
  } else if (apiFindings.length === 0) {
    checks.push({
      id: 'api-security',
      title: 'API Security (XHR / Fetch)',
      status: 'pass',
      summary: `Audited ${apiResponses.length} API call(s) with no CORS or cookie misconfigurations found.`,
      penalty: 0,
    });
  } else {
    const apiFailCount = apiFindings.filter((f) => f.severity === 'fail').length;
    const apiWarnCount = apiFindings.filter((f) => f.severity === 'warn').length;
    if (apiFailCount > 0) {
      checks.push({
        id: 'api-security',
        title: 'API Security (XHR / Fetch)',
        status: 'fail',
        summary: `Found ${apiFailCount} critical and ${apiWarnCount} warning security issue(s) across ${apiResponses.length} API call(s).`,
        recommendation:
          'Fix critical CORS and Set-Cookie flag issues on your XHR/Fetch API endpoints.',
        penalty: Math.min(20, apiFailCount * 10 + apiWarnCount * 3),
      });
    } else {
      checks.push({
        id: 'api-security',
        title: 'API Security (XHR / Fetch)',
        status: 'warn',
        summary: `Found ${apiWarnCount} warning(s) across ${apiResponses.length} XHR/Fetch API call(s).`,
        recommendation:
          'Tighten CORS origins and cookie attributes on API responses.',
        penalty: Math.min(10, apiWarnCount * 4),
      });
    }
  }

  // 14. Mixed Content
  const mixedContent: MixedContentItem[] = [];
  if (!isHttps) {
    checks.push({
      id: 'mixed-content',
      title: 'Mixed Content',
      status: 'info',
      summary: 'Mixed content detection applies only to HTTPS pages.',
      penalty: 0,
    });
  } else {
    const seenSubUrls = new Set<string>();
    for (const sub of input.subresources ?? []) {
      const subUrl = typeof sub?.url === 'string' ? sub.url.trim() : '';
      if (!subUrl || !/^http:\/\//i.test(subUrl)) {
        continue;
      }
      if (seenSubUrls.has(subUrl)) {
        continue;
      }
      seenSubUrls.add(subUrl);
      const resourceType = sub.resourceType?.trim() || 'Other';
      const category = classifyMixedContentCategory(subUrl, resourceType);
      mixedContent.push({ url: subUrl, resourceType, category });
    }

    const activeCount = mixedContent.filter(
      (m) => m.category === 'active',
    ).length;
    const passiveCount = mixedContent.filter(
      (m) => m.category === 'passive',
    ).length;

    if (mixedContent.length === 0) {
      checks.push({
        id: 'mixed-content',
        title: 'Mixed Content',
        status: 'pass',
        summary: 'No HTTP subresources detected on this HTTPS page.',
        penalty: 0,
      });
    } else if (activeCount > 0) {
      checks.push({
        id: 'mixed-content',
        title: 'Mixed Content',
        status: 'fail',
        summary: `Detected ${activeCount} active and ${passiveCount} passive HTTP mixed content subresource(s) on an HTTPS page.`,
        recommendation:
          'Upgrade all active (scripts, stylesheets, XHR/fetch, iframes) and passive subresources to HTTPS.',
        penalty: 20,
      });
    } else {
      checks.push({
        id: 'mixed-content',
        title: 'Mixed Content',
        status: 'warn',
        summary: `Detected ${passiveCount} passive HTTP mixed content subresource(s) (images/media) on an HTTPS page.`,
        recommendation:
          'Serve all images and media over HTTPS or add CSP upgrade-insecure-requests.',
        penalty: 10,
      });
    }
  }

  // 15. Cookie Security Flags
  const cookieInputs: SecurityAuditCookieInput[] = [];
  for (const rawSetCookie of getHeaderValues('set-cookie')) {
    const parsed = parseSetCookieHeader(rawSetCookie);
    if (parsed) cookieInputs.push(parsed);
  }
  for (const rawSetCookie of input.setCookieHeaders ?? []) {
    if (typeof rawSetCookie !== 'string') continue;
    for (const line of rawSetCookie.split(/\r?\n/)) {
      const parsed = parseSetCookieHeader(line);
      if (parsed) cookieInputs.push(parsed);
    }
  }
  for (const cookie of input.cookies ?? []) {
    if (cookie && typeof cookie.name === 'string' && cookie.name.trim()) {
      cookieInputs.push(cookie);
    }
  }

  const dedupedCookies = new Map<string, SecurityAuditCookieInput>();
  for (const c of cookieInputs) {
    const key = `${c.name}|${(c.domain ?? '').toLowerCase()}|${c.path ?? ''}`;
    const existing = dedupedCookies.get(key);
    if (!existing) {
      dedupedCookies.set(key, { ...c });
    } else {
      dedupedCookies.set(key, {
        name: c.name,
        domain: c.domain ?? existing.domain,
        path: c.path ?? existing.path,
        httpOnly: existing.httpOnly || c.httpOnly,
        secure: existing.secure || c.secure,
        sameSite: c.sameSite ?? existing.sameSite,
      });
    }
  }

  const cookies: CookieAuditItem[] = [];
  for (const c of dedupedCookies.values()) {
    const httpOnly = Boolean(c.httpOnly);
    const secure = Boolean(c.secure);
    const sameSite = normalizeSameSite(c.sameSite);
    const issues: string[] = [];
    let isCritical = false;

    if (!httpOnly) {
      issues.push(
        'Missing HttpOnly flag (cookie can be read via document.cookie / XSS).',
      );
    }
    if (isHttps && !secure) {
      issues.push(
        'Missing Secure flag on HTTPS origin (cookie may leak over HTTP).',
      );
      isCritical = true;
    }
    if (!sameSite) {
      issues.push(
        'Missing SameSite attribute (specify Lax or Strict to protect against CSRF).',
      );
    } else if (sameSite.toLowerCase() === 'none' && !secure) {
      issues.push(
        'Invalid SameSite=None without Secure flag (browsers reject or expose cookie cross-site).',
      );
      isCritical = true;
    }

    if (c.name.startsWith('__Secure-') && !secure) {
      issues.push('__Secure- prefixed cookie must set the Secure flag.');
      isCritical = true;
    }
    if (c.name.startsWith('__Host-') && (!secure || c.domain || c.path !== '/')) {
      issues.push(
        '__Host- prefixed cookie requires Secure, Path=/, and no Domain attribute.',
      );
      isCritical = true;
    }

    const severity: CookieAuditItem['severity'] =
      issues.length === 0 ? 'pass' : isCritical ? 'fail' : 'warn';

    cookies.push({
      name: c.name,
      domain: c.domain,
      path: c.path,
      httpOnly,
      secure,
      sameSite,
      issues,
      severity,
    });
  }

  if (cookies.length === 0) {
    checks.push({
      id: 'cookies',
      title: 'Cookie Security Flags',
      status: 'info',
      summary: 'No cookies observed for this page.',
      penalty: 0,
    });
  } else {
    const failCookies = cookies.filter((c) => c.severity === 'fail').length;
    const warnCookies = cookies.filter((c) => c.severity === 'warn').length;

    if (failCookies > 0) {
      const cookiePenalty = Math.min(15, failCookies * 8 + warnCookies * 3);
      checks.push({
        id: 'cookies',
        title: 'Cookie Security Flags',
        status: 'fail',
        summary: `${failCookies} of ${cookies.length} cookie(s) have critical flag failures (missing Secure on HTTPS or SameSite=None without Secure).`,
        recommendation:
          'Set HttpOnly, Secure, and SameSite=Lax (or Strict) on cookies; SameSite=None always requires Secure.',
        penalty: cookiePenalty,
      });
    } else if (warnCookies > 0) {
      const cookiePenalty = Math.min(10, warnCookies * 4);
      checks.push({
        id: 'cookies',
        title: 'Cookie Security Flags',
        status: 'warn',
        summary: `${warnCookies} of ${cookies.length} cookie(s) are missing HttpOnly or SameSite flags.`,
        recommendation:
          'Enable HttpOnly and explicit SameSite attributes on sensitive/session cookies.',
        penalty: cookiePenalty,
      });
    } else {
      checks.push({
        id: 'cookies',
        title: 'Cookie Security Flags',
        status: 'pass',
        summary: `All ${cookies.length} observed cookie(s) set HttpOnly, Secure, and SameSite flags properly.`,
        penalty: 0,
      });
    }
  }

  const totalPenalty = checks.reduce((acc, item) => acc + (item.penalty ?? 0), 0);
  const score = Math.max(0, Math.min(100, 100 - totalPenalty));
  const grade = computeGrade(score);

  const summary = {
    pass: 0,
    warn: 0,
    fail: 0,
    info: 0,
  };
  for (const check of checks) {
    summary[check.status] += 1;
  }

  return {
    viewportId,
    url,
    origin,
    isHttps,
    isLocalhost,
    auditedAt: nowMs,
    score,
    grade,
    checks,
    cookies,
    mixedContent,
    tls: tlsDetails,
    apiFindings,
    summary,
  };
}
