import { describe, expect, it } from 'vitest';
import {
  auditPageSecurity,
  decodeJwtSafe,
  extractJwtsFromHeaders,
} from '../src/main/securityAuditor';

function toBase64Url(value: unknown): string {
  const raw = typeof value === 'string' ? value : JSON.stringify(value);
  return Buffer.from(raw, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function makeJwt(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  signature = 'fake-signature-segment',
): string {
  return `${toBase64Url(header)}.${toBase64Url(payload)}.${signature}`;
}

describe('decodeJwtSafe & extractJwtsFromHeaders', () => {
  const fixedNowMs = Date.UTC(2026, 5, 15, 12, 0, 0); // 2026-06-15T12:00:00Z
  const fixedNowSec = Math.floor(fixedNowMs / 1000);

  it('decodes a valid non-expired JWT and always marks signatureVerified: false', () => {
    const token = makeJwt(
      { alg: 'RS256', typ: 'JWT', kid: 'key-1' },
      {
        sub: 'user-42',
        iss: 'https://auth.example.com',
        aud: ['api.example.com'],
        iat: fixedNowSec - 600,
        exp: fixedNowSec + 3600,
        role: 'admin',
      },
      'abc123_sig-XYZ',
    );

    const res = decodeJwtSafe(`Bearer ${token}`, 'header:Authorization', fixedNowMs);

    expect(res.valid).toBe(true);
    expect(res.error).toBeUndefined();
    expect(res.source).toBe('header:Authorization');
    expect(res.signatureVerified).toBe(false);
    expect(res.algorithm).toBe('RS256');
    expect(res.isAlgNone).toBe(false);
    expect(res.isExpired).toBe(false);
    expect(res.isNotYetValid).toBe(false);
    expect(res.header).toEqual({ alg: 'RS256', typ: 'JWT', kid: 'key-1' });
    expect(res.payload).toMatchObject({ sub: 'user-42', role: 'admin' });
    expect(res.claims).toEqual({
      sub: 'user-42',
      iss: 'https://auth.example.com',
      aud: ['api.example.com'],
      iat: fixedNowSec - 600,
      exp: fixedNowSec + 3600,
    });
    expect(res.issuedAt).toBe(new Date((fixedNowSec - 600) * 1000).toISOString());
    expect(res.expiresAt).toBe(new Date((fixedNowSec + 3600) * 1000).toISOString());
    expect(res.warnings).toEqual([]);
  });

  it('detects expired tokens and not-yet-valid (nbf) tokens accurately', () => {
    const expiredToken = makeJwt(
      { alg: 'HS256', typ: 'JWT' },
      { sub: 'u1', exp: fixedNowSec - 10 },
    );
    const expiredRes = decodeJwtSafe(expiredToken, 'manual', fixedNowMs);
    expect(expiredRes.valid).toBe(true);
    expect(expiredRes.signatureVerified).toBe(false);
    expect(expiredRes.isExpired).toBe(true);
    expect(expiredRes.warnings.some((w) => /expired/i.test(w))).toBe(true);

    const futureToken = makeJwt(
      { alg: 'HS256', typ: 'JWT' },
      { sub: 'u2', nbf: fixedNowSec + 300, exp: fixedNowSec + 900 },
    );
    const futureRes = decodeJwtSafe(futureToken, 'manual', fixedNowMs);
    expect(futureRes.valid).toBe(true);
    expect(futureRes.isExpired).toBe(false);
    expect(futureRes.isNotYetValid).toBe(true);
    expect(futureRes.warnings.some((w) => /not yet valid/i.test(w))).toBe(true);
  });

  it('flags alg: "none" (case-insensitive) with a critical warning', () => {
    const algNoneToken = makeJwt(
      { alg: 'none', typ: 'JWT' },
      { sub: 'attacker', exp: fixedNowSec + 3600 },
      '',
    );
    const res = decodeJwtSafe(algNoneToken, 'manual', fixedNowMs);

    expect(res.valid).toBe(true);
    expect(res.signatureVerified).toBe(false);
    expect(res.isAlgNone).toBe(true);
    expect(res.algorithm).toBe('none');
    expect(
      res.warnings.some((w) => /critical/i.test(w) && /none/i.test(w)),
    ).toBe(true);

    const algNoneUpper = makeJwt(
      { alg: 'NONE', typ: 'JWT' },
      { sub: 'attacker', exp: fixedNowSec + 3600 },
      '',
    );
    expect(decodeJwtSafe(algNoneUpper, 'manual', fixedNowMs).isAlgNone).toBe(true);
  });

  it('never throws on malformed, non-JSON, bad-base64, or oversized tokens', () => {
    const malformedInputs: Array<{ label: string; token: unknown }> = [
      { label: 'empty string', token: '' },
      { label: 'whitespace', token: '   ' },
      { label: 'non-string', token: 12345 },
      { label: 'missing dots (1 segment)', token: 'justastring' },
      { label: 'missing dots (2 segments)', token: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0' },
      { label: 'too many dots (4 segments)', token: 'a.b.c.d' },
      { label: 'bad base64 characters', token: '!!!.$$$.sig' },
      { label: 'invalid base64 length (mod 4 === 1)', token: 'a.eyJzdWIiOiIxIn0.sig' },
      { label: 'invalid signature chars', token: `${toBase64Url({ alg: 'HS256' })}.${toBase64Url({ sub: '1' })}.bad!sig` },
      { label: 'non-JSON header', token: `${toBase64Url('not-json')}.${toBase64Url({ sub: '1' })}.sig` },
      { label: 'non-JSON payload', token: `${toBase64Url({ alg: 'HS256' })}.${toBase64Url('{broken')}.sig` },
      { label: 'JSON array header', token: `${toBase64Url([1, 2, 3])}.${toBase64Url({ sub: '1' })}.sig` },
      { label: 'JSON primitive payload', token: `${toBase64Url({ alg: 'HS256' })}.${toBase64Url('42')}.sig` },
      { label: 'oversized token (> 16KB)', token: `${'a'.repeat(17000)}.${toBase64Url({ sub: '1' })}.sig` },
    ];

    for (const { label, token } of malformedInputs) {
      expect(() => decodeJwtSafe(token as string), `Should not throw for ${label}`).not.toThrow();
      const res = decodeJwtSafe(token as string);
      expect(res.valid, `Expected invalid for ${label}`).toBe(false);
      expect(res.signatureVerified).toBe(false);
      expect(res.error).toBeTruthy();
    }
  });

  it('extracts and deduplicates valid JWTs from Authorization, Cookie, and custom headers', () => {
    const authToken = makeJwt({ alg: 'HS256' }, { sub: 'auth-user', exp: fixedNowSec + 60 });
    const cookieToken = makeJwt({ alg: 'RS256' }, { sub: 'cookie-user', exp: fixedNowSec + 60 });

    const extracted = extractJwtsFromHeaders([
      { name: 'Authorization', value: `Bearer ${authToken}` },
      { name: 'Cookie', value: `session=${cookieToken}; theme=dark` },
      { name: 'X-Custom-Token', value: authToken }, // duplicate of authToken
      { name: 'X-Not-A-Jwt', value: 'hello.world' },
    ]);

    expect(extracted).toHaveLength(2);
    expect(extracted.map((j) => j.claims.sub)).toEqual(['auth-user', 'cookie-user']);
    expect(extracted.every((j) => j.signatureVerified === false)).toBe(true);
  });
});

describe('auditPageSecurity', () => {
  const strongHeaders: Record<string, string> = {
    'content-security-policy':
      "default-src 'self'; script-src 'self'; style-src 'self'; frame-ancestors 'none'",
    'STRICT-TRANSPORT-SECURITY': 'max-age=31536000; includeSubDomains; preload',
    'x-frame-options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  };

  it('awards a high score and Grade A to a properly hardened HTTPS page (case-insensitive headers)', () => {
    const report = auditPageSecurity({
      url: 'https://secure.example.com/dashboard',
      viewportId: 'vp-1',
      headers: strongHeaders,
      cookies: [
        {
          name: 'session_id',
          domain: 'secure.example.com',
          path: '/',
          httpOnly: true,
          secure: true,
          sameSite: 'Strict',
        },
      ],
      subresources: [
        { url: 'https://cdn.example.com/app.js', resourceType: 'Script' },
        { url: 'https://cdn.example.com/logo.png', resourceType: 'Image' },
      ],
    });

    expect(report.isHttps).toBe(true);
    expect(report.origin).toBe('https://secure.example.com');
    expect(report.score).toBe(100);
    expect(report.grade).toBe('A');
    expect(report.summary.fail).toBe(0);
    expect(report.summary.warn).toBe(0);
    expect(report.mixedContent).toEqual([]);
    expect(report.cookies).toHaveLength(1);
    expect(report.cookies[0].severity).toBe('pass');
    expect(report.cookies[0].issues).toEqual([]);
  });

  it('flags missing CSP, HSTS, X-Frame-Options, X-Content-Type-Options, and Referrer-Policy', () => {
    const report = auditPageSecurity({
      url: 'https://bare.example.com/',
      headers: {},
    });

    const byId = new Map(report.checks.map((c) => [c.id, c]));
    expect(byId.get('csp')?.status).toBe('fail');
    expect(byId.get('hsts')?.status).toBe('fail');
    expect(byId.get('x-frame-options')?.status).toBe('fail');
    expect(byId.get('x-content-type-options')?.status).toBe('fail');
    expect(byId.get('referrer-policy')?.status).toBe('warn');
    expect(report.score).toBeLessThan(60);
    expect(report.grade).toBe('F');
  });

  it('detects weak CSP directives (unsafe-inline, unsafe-eval, wildcard *)', () => {
    const { 'content-security-policy': _ignored, ...otherHeaders } = strongHeaders;
    const report = auditPageSecurity({
      url: 'https://weak-csp.example.com/',
      headers: {
        ...otherHeaders,
        'Content-Security-Policy':
          "script-src 'self' 'unsafe-inline' 'unsafe-eval' *; img-src *",
      },
    });

    const csp = report.checks.find((c) => c.id === 'csp');
    expect(csp?.status).toBe('warn');
    expect(csp?.summary).toContain('unsafe-inline');
    expect(csp?.summary).toContain('unsafe-eval');
    expect(csp?.summary).toContain('*');
    expect(csp?.penalty).toBeGreaterThan(0);
  });

  it('flags critical CORS misconfiguration (* + Access-Control-Allow-Credentials: true) and overly broad CORS', () => {
    const criticalReport = auditPageSecurity({
      url: 'https://api.example.com/',
      headers: {
        ...strongHeaders,
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Credentials': 'true',
      },
    });
    const criticalCors = criticalReport.checks.find((c) => c.id === 'cors');
    expect(criticalCors?.status).toBe('fail');
    expect(criticalCors?.penalty).toBeGreaterThanOrEqual(20);
    expect(criticalReport.score).toBeLessThan(80);

    const wildcardReport = auditPageSecurity({
      url: 'https://api.example.com/',
      headers: {
        ...strongHeaders,
        'Access-Control-Allow-Origin': '*',
      },
    });
    expect(wildcardReport.checks.find((c) => c.id === 'cors')?.status).toBe('warn');

    const nullOriginReport = auditPageSecurity({
      url: 'https://api.example.com/',
      headers: {
        ...strongHeaders,
        'Access-Control-Allow-Origin': 'null',
        'Access-Control-Allow-Credentials': 'true',
      },
    });
    expect(nullOriginReport.checks.find((c) => c.id === 'cors')?.status).toBe('fail');
  });

  it('detects active and passive HTTP mixed content on HTTPS pages', () => {
    const passiveOnly = auditPageSecurity({
      url: 'https://media.example.com/',
      headers: strongHeaders,
      subresources: [
        { url: 'http://cdn.example.com/banner.png', resourceType: 'Image' },
        { url: 'https://cdn.example.com/ok.js', resourceType: 'Script' },
      ],
    });
    expect(passiveOnly.mixedContent).toEqual([
      {
        url: 'http://cdn.example.com/banner.png',
        resourceType: 'Image',
        category: 'passive',
      },
    ]);
    expect(passiveOnly.checks.find((c) => c.id === 'mixed-content')?.status).toBe('warn');

    const activeAndPassive = auditPageSecurity({
      url: 'https://app.example.com/',
      headers: strongHeaders,
      subresources: [
        { url: 'http://insecure.example.com/widget.js', resourceType: 'Script' },
        { url: 'http://insecure.example.com/api/data', resourceType: 'Fetch' },
        { url: 'http://insecure.example.com/photo.jpg', resourceType: 'Image' },
      ],
    });
    expect(activeAndPassive.mixedContent).toHaveLength(3);
    expect(
      activeAndPassive.mixedContent.filter((m) => m.category === 'active'),
    ).toHaveLength(2);
    expect(
      activeAndPassive.mixedContent.filter((m) => m.category === 'passive'),
    ).toHaveLength(1);
    expect(
      activeAndPassive.checks.find((c) => c.id === 'mixed-content')?.status,
    ).toBe('fail');
  });

  it('audits cookie security flags (missing HttpOnly, missing Secure, missing SameSite, SameSite=None without Secure)', () => {
    const report = auditPageSecurity({
      url: 'https://shop.example.com/',
      headers: {
        ...strongHeaders,
        'Set-Cookie': [
          'no_httponly=1; Secure; SameSite=Lax',
          'no_secure=1; HttpOnly; SameSite=Strict',
          'no_samesite=1; HttpOnly; Secure',
          'bad_none=1; HttpOnly; SameSite=None',
          'perfect=1; HttpOnly; Secure; SameSite=Strict',
        ],
      },
    });

    const cookieByName = new Map(report.cookies.map((c) => [c.name, c]));

    const noHttpOnly = cookieByName.get('no_httponly');
    expect(noHttpOnly?.httpOnly).toBe(false);
    expect(noHttpOnly?.severity).toBe('warn');
    expect(noHttpOnly?.issues.some((i) => /HttpOnly/i.test(i))).toBe(true);

    const noSecure = cookieByName.get('no_secure');
    expect(noSecure?.secure).toBe(false);
    expect(noSecure?.severity).toBe('fail');
    expect(noSecure?.issues.some((i) => /Secure/i.test(i))).toBe(true);

    const noSameSite = cookieByName.get('no_samesite');
    expect(noSameSite?.sameSite).toBeNull();
    expect(noSameSite?.severity).toBe('warn');
    expect(noSameSite?.issues.some((i) => /SameSite/i.test(i))).toBe(true);

    const badNone = cookieByName.get('bad_none');
    expect(badNone?.sameSite).toBe('None');
    expect(badNone?.secure).toBe(false);
    expect(badNone?.severity).toBe('fail');
    expect(
      badNone?.issues.some((i) => /SameSite=None/i.test(i) && /Secure/i.test(i)),
    ).toBe(true);

    const perfect = cookieByName.get('perfect');
    expect(perfect?.severity).toBe('pass');
    expect(perfect?.issues).toEqual([]);

    expect(report.checks.find((c) => c.id === 'cookies')?.status).toBe('fail');
  });

  it('audits TLS certificate details (strong TLS 1.3, expiring soon < 15d, expired, and weak TLS 1.1)', () => {
    const nowMs = Date.UTC(2026, 5, 15, 12, 0, 0);
    const nowSec = Math.floor(nowMs / 1000);

    const strongTls = auditPageSecurity(
      {
        url: 'https://secure.example.com/',
        headers: strongHeaders,
        tls: {
          protocol: 'TLS 1.3',
          cipher: 'AES_256_GCM',
          subjectName: 'secure.example.com',
          issuer: "Let's Encrypt",
          sanList: ['secure.example.com'],
          validFrom: nowSec - 86400 * 30,
          validTo: nowSec + 86400 * 60,
        },
      },
      nowMs,
    );
    expect(strongTls.checks.find((c) => c.id === 'tls')?.status).toBe('pass');
    expect(strongTls.tls?.daysRemaining).toBe(60);
    expect(strongTls.tls?.isExpired).toBe(false);
    expect(strongTls.tls?.isExpiringSoon).toBe(false);

    const expiringSoon = auditPageSecurity(
      {
        url: 'https://soon.example.com/',
        headers: strongHeaders,
        tls: {
          protocol: 'TLS 1.3',
          cipher: 'AES_128_GCM',
          subjectName: 'soon.example.com',
          issuer: 'CA',
          sanList: [],
          validFrom: nowSec - 86400 * 80,
          validTo: nowSec + 86400 * 7,
        },
      },
      nowMs,
    );
    expect(expiringSoon.checks.find((c) => c.id === 'tls')?.status).toBe('warn');
    expect(expiringSoon.tls?.isExpiringSoon).toBe(true);

    const expiredTls = auditPageSecurity(
      {
        url: 'https://expired.example.com/',
        headers: strongHeaders,
        tls: {
          protocol: 'TLS 1.2',
          cipher: 'AES_128_GCM',
          subjectName: 'expired.example.com',
          issuer: 'CA',
          sanList: [],
          validFrom: nowSec - 86400 * 400,
          validTo: nowSec - 86400 * 2,
        },
      },
      nowMs,
    );
    expect(expiredTls.checks.find((c) => c.id === 'tls')?.status).toBe('fail');
    expect(expiredTls.tls?.isExpired).toBe(true);

    const weakProtocol = auditPageSecurity(
      {
        url: 'https://legacy.example.com/',
        headers: strongHeaders,
        tls: {
          protocol: 'TLS 1.1',
          cipher: 'AES_128_CBC',
          subjectName: 'legacy.example.com',
          issuer: 'CA',
          sanList: [],
          validFrom: nowSec - 86400,
          validTo: nowSec + 86400 * 90,
        },
      },
      nowMs,
    );
    expect(weakProtocol.checks.find((c) => c.id === 'tls')?.status).toBe('fail');
    expect(weakProtocol.tls?.isWeakProtocol).toBe(true);
  });

  it('audits Permissions-Policy, COOP, CORP, and Server/X-Powered-By version leaks', () => {
    const hardened = auditPageSecurity({
      url: 'https://hardened.example.com/',
      headers: {
        ...strongHeaders,
        'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Resource-Policy': 'same-origin',
        Server: 'cloudflare',
      },
    });
    expect(hardened.checks.find((c) => c.id === 'permissions-policy')?.status).toBe('pass');
    expect(hardened.checks.find((c) => c.id === 'coop')?.status).toBe('pass');
    expect(hardened.checks.find((c) => c.id === 'corp')?.status).toBe('pass');
    expect(hardened.checks.find((c) => c.id === 'server-leak')?.status).toBe('pass');

    const leaky = auditPageSecurity({
      url: 'https://leaky.example.com/',
      headers: {
        ...strongHeaders,
        'Permissions-Policy': 'camera=*, geolocation=(*)',
        'Cross-Origin-Opener-Policy': 'unsafe-none',
        'Cross-Origin-Resource-Policy': 'invalid-value',
        Server: 'nginx/1.25.4',
        'X-Powered-By': 'Express/4.19.2',
      },
    });
    expect(leaky.checks.find((c) => c.id === 'permissions-policy')?.status).toBe('warn');
    expect(leaky.checks.find((c) => c.id === 'coop')?.status).toBe('warn');
    expect(leaky.checks.find((c) => c.id === 'corp')?.status).toBe('warn');
    expect(leaky.checks.find((c) => c.id === 'server-leak')?.status).toBe('warn');
    expect(leaky.checks.find((c) => c.id === 'server-leak')?.summary).toContain('Express/4.19.2');
  });

  it('audits XHR/Fetch API responses for CORS misconfigurations and insecure Set-Cookie flags', () => {
    const report = auditPageSecurity({
      url: 'https://spa.example.com/',
      headers: strongHeaders,
      apiResponses: [
        {
          url: 'https://api.example.com/v1/session',
          method: 'POST',
          status: 200,
          headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Credentials': 'true',
            'Set-Cookie': 'api_tok=xyz; HttpOnly; SameSite=None',
          },
        },
        {
          url: 'https://api.example.com/v1/prefs',
          method: 'GET',
          status: 200,
          headers: {
            'Set-Cookie': 'prefs=1; Secure',
          },
        },
      ],
    });

    expect(report.checks.find((c) => c.id === 'api-security')?.status).toBe('fail');
    expect(report.apiFindings).toBeDefined();
    expect(
      report.apiFindings?.some((f) => f.category === 'cors' && f.severity === 'fail'),
    ).toBe(true);
    expect(
      report.apiFindings?.some((f) => f.category === 'cookie' && f.severity === 'fail'),
    ).toBe(true);
    expect(
      report.apiFindings?.some((f) => f.category === 'cookie' && f.severity === 'warn'),
    ).toBe(true);
  });

  it('distinguishes localhost HTTP dev origins from insecure public HTTP origins', () => {
    const localReport = auditPageSecurity({
      url: 'http://localhost:3000/app',
      headers: {},
    });
    expect(localReport.isHttps).toBe(false);
    expect(localReport.isLocalhost).toBe(true);
    expect(localReport.checks.find((c) => c.id === 'https')?.status).toBe('info');
    expect(localReport.checks.find((c) => c.id === 'https')?.penalty).toBe(0);
    // Other missing headers are still audited accurately
    expect(localReport.checks.find((c) => c.id === 'csp')?.status).toBe('fail');

    const publicHttpReport = auditPageSecurity({
      url: 'http://insecure.example.com/',
      headers: {},
    });
    expect(publicHttpReport.isLocalhost).toBe(false);
    expect(publicHttpReport.checks.find((c) => c.id === 'https')?.status).toBe('fail');
    expect(publicHttpReport.checks.find((c) => c.id === 'https')?.penalty).toBe(20);
  });
});
