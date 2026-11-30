import type { JwtDecodeResult, SecurityGrade } from '@shared/types';

export function formatBytes(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes === 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatDuration(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return '…';
  if (ms < 1) return '<1 ms';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function formatTimeShort(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '';
  }
}

export function formatDateTimeIso(iso: string | null): string {
  if (!iso) return '—';
  try {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso;
    return `${date.toLocaleString('pt-BR')} (${iso})`;
  } catch {
    return iso;
  }
}

export function formatJsonPretty(raw?: string): {
  formatted: string;
  isJson: boolean;
} {
  if (!raw) return { formatted: '', isJson: false };
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      const parsed = JSON.parse(trimmed);
      return { formatted: JSON.stringify(parsed, null, 2), isJson: true };
    } catch {
      return { formatted: raw, isJson: false };
    }
  }
  return { formatted: raw, isJson: false };
}

export interface UrlSummary {
  protocol: string;
  host: string;
  path: string;
  isHttps: boolean;
  isLocalhost: boolean;
  isEmpty: boolean;
}

export function parseUrlSummary(rawUrl: string): UrlSummary {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return {
      protocol: '',
      host: '',
      path: '',
      isHttps: false,
      isLocalhost: false,
      isEmpty: true,
    };
  }
  try {
    const parsed = new URL(trimmed);
    const hostLower = parsed.hostname.toLowerCase();
    const isLocalhost =
      hostLower === 'localhost' ||
      hostLower === '127.0.0.1' ||
      hostLower === '::1' ||
      hostLower === '[::1]';
    return {
      protocol: parsed.protocol,
      host: parsed.host,
      path: `${parsed.pathname}${parsed.search}${parsed.hash}`,
      isHttps: parsed.protocol === 'https:',
      isLocalhost,
      isEmpty: false,
    };
  } catch {
    return {
      protocol: '',
      host: trimmed,
      path: '',
      isHttps: false,
      isLocalhost: false,
      isEmpty: false,
    };
  }
}

export function getMethodBadgeClass(method: string): string {
  switch (method.toUpperCase()) {
    case 'GET':
      return 'bg-accent-soft text-accent-text border-accent-border';
    case 'POST':
      return 'bg-ok-bg text-ok border-ok-border';
    case 'PUT':
    case 'PATCH':
      return 'bg-warn-bg text-warn border-warn-border';
    case 'DELETE':
      return 'bg-err-bg text-err border-err-border';
    default:
      return 'bg-elevated text-ink-secondary border-line';
  }
}

export function getStatusBadgeClass(status?: number, failed?: boolean): string {
  if (failed) {
    return 'bg-err-bg text-err border-err-border';
  }
  if (status === undefined) {
    return 'bg-elevated text-ink-muted border-line';
  }
  if (status >= 200 && status < 300) {
    return 'bg-ok-bg text-ok border-ok-border';
  }
  if (status >= 300 && status < 400) {
    return 'bg-accent-soft text-accent-text border-accent-border';
  }
  if (status >= 400 && status < 500) {
    return 'bg-warn-bg text-warn border-warn-border';
  }
  return 'bg-err-bg text-err border-err-border';
}

export function getGradeStyles(grade: SecurityGrade): {
  text: string;
  bg: string;
  border: string;
  bar: string;
} {
  switch (grade) {
    case 'A':
      return {
        text: 'text-ok',
        bg: 'bg-ok-bg',
        border: 'border-ok-border',
        bar: 'bg-ok-solid',
      };
    case 'B':
      return {
        text: 'text-accent-text',
        bg: 'bg-accent-soft',
        border: 'border-accent-border',
        bar: 'bg-accent',
      };
    case 'C':
      return {
        text: 'text-warn',
        bg: 'bg-warn-bg',
        border: 'border-warn-border',
        bar: 'bg-warn-solid',
      };
    case 'D':
      return {
        text: 'text-orange-status',
        bg: 'bg-orange-status-bg',
        border: 'border-orange-status-border',
        bar: 'bg-orange-status-solid',
      };
    case 'F':
    default:
      return {
        text: 'text-err',
        bg: 'bg-err-bg',
        border: 'border-err-border',
        bar: 'bg-err-solid',
      };
  }
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> | null {
  try {
    const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
    const pad = normalized.length % 4;
    const padded = pad ? normalized + '='.repeat(4 - pad) : normalized;
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const decoded = new TextDecoder('utf-8').decode(bytes);
    const parsed: unknown = JSON.parse(decoded);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Fallback decoder used ONLY when window.naveasy bridge is unavailable
 * (e.g., isolated Vite browser preview). In Electron, window.naveasy.decodeJwt is used.
 */
export function decodeJwtFallback(token: string): JwtDecodeResult {
  const cleaned = token.trim().replace(/^Bearer\s+/i, '');
  const parts = cleaned.split('.');
  if (parts.length !== 3) {
    return {
      raw: cleaned,
      valid: false,
      error: 'JWT inválido: esperado formato header.payload.signature (3 segmentos).',
      source: 'manual',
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
      warnings: ['Assinatura não verificada localmente'],
    };
  }

  const header = decodeBase64UrlJson(parts[0]);
  const payload = decodeBase64UrlJson(parts[1]);
  if (!header || !payload) {
    return {
      raw: cleaned,
      valid: false,
      error: 'Não foi possível decodificar Base64URL/JSON do header ou payload.',
      source: 'manual',
      header,
      payload,
      signature: parts[2],
      signatureVerified: false,
      isAlgNone: false,
      isExpired: false,
      isNotYetValid: false,
      issuedAt: null,
      expiresAt: null,
      notBefore: null,
      claims: {},
      warnings: ['Assinatura não verificada localmente'],
    };
  }

  const alg = typeof header.alg === 'string' ? header.alg : undefined;
  const isAlgNone = alg?.toLowerCase() === 'none';
  const nowSec = Math.floor(Date.now() / 1000);
  const exp = typeof payload.exp === 'number' ? payload.exp : undefined;
  const iat = typeof payload.iat === 'number' ? payload.iat : undefined;
  const nbf = typeof payload.nbf === 'number' ? payload.nbf : undefined;

  const isExpired = exp !== undefined ? exp <= nowSec : false;
  const isNotYetValid = nbf !== undefined ? nbf > nowSec : false;

  const warnings: string[] = ['Assinatura não verificada localmente'];
  if (isAlgNone) {
    warnings.push('CRÍTICO: algoritmo "none" detectado (token sem assinatura criptográfica).');
  }
  if (isExpired) {
    warnings.push('Token expirado (claim exp anterior ao horário atual).');
  }

  return {
    raw: cleaned,
    valid: true,
    source: 'manual',
    header,
    payload,
    signature: parts[2],
    signatureVerified: false,
    algorithm: alg,
    isAlgNone,
    isExpired,
    isNotYetValid,
    issuedAt: iat !== undefined ? new Date(iat * 1000).toISOString() : null,
    expiresAt: exp !== undefined ? new Date(exp * 1000).toISOString() : null,
    notBefore: nbf !== undefined ? new Date(nbf * 1000).toISOString() : null,
    claims: {
      sub: typeof payload.sub === 'string' ? payload.sub : undefined,
      iss: typeof payload.iss === 'string' ? payload.iss : undefined,
      aud:
        typeof payload.aud === 'string' || Array.isArray(payload.aud)
          ? (payload.aud as string | string[])
          : undefined,
      exp,
      iat,
      nbf,
    },
    warnings,
  };
}
