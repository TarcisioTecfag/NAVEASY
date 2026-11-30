import { describe, expect, it } from 'vitest';
import type { NetworkEntry, SecurityAuditReport } from '../src/shared/types';
import {
  exportSecurityReportMarkdown,
  toCurlCommand,
  toFetchSnippet,
  toHarArchive,
} from '../src/shared/networkExport';

function makeNetworkEntry(overrides: Partial<NetworkEntry> = {}): NetworkEntry {
  return {
    id: 'net-1',
    requestId: 'req-1',
    viewportId: 'vp-1',
    profileId: 'default',
    url: 'https://api.example.com/v1/items?page=2&tag=dev',
    method: 'POST',
    resourceType: 'Fetch',
    status: 201,
    statusText: 'Created',
    mimeType: 'application/json',
    startedAt: Date.UTC(2026, 5, 15, 12, 0, 0),
    durationMs: 42,
    encodedDataLength: 31,
    requestHeaders: [
      { name: ':authority', value: 'api.example.com' },
      { name: 'Host', value: 'api.example.com' },
      { name: 'Content-Length', value: '24' },
      { name: 'Connection', value: 'keep-alive' },
      { name: 'Content-Type', value: 'application/json' },
      { name: 'Authorization', value: 'Bearer token-123' },
      { name: 'X-Quote', value: "O'Brien $(rm -rf /)" },
    ],
    responseHeaders: [
      { name: 'Content-Type', value: 'application/json; charset=utf-8' },
      { name: 'Location', value: 'https://api.example.com/v1/items/99' },
    ],
    requestPostData: '{"name":"Nav\'Easy","emoji":"🚀"}',
    responseBodyPreview: '{"id":99,"created":true}',
    responseBodyTruncated: false,
    responseBodyBase64: false,
    mocked: false,
    jwts: [],
    ...overrides,
  };
}

describe('networkExport — cURL, fetch(), HAR 1.2 & Security Markdown', () => {
  describe('toCurlCommand', () => {
    it('generates POSIX-safe single-quoted cURL command, filters pseudo/transport headers, and escapes quotes', () => {
      const entry = makeNetworkEntry();
      const cmd = toCurlCommand(entry);

      expect(cmd).toContain("curl -X POST 'https://api.example.com/v1/items?page=2&tag=dev'");
      expect(cmd).toContain("-H 'Content-Type: application/json'");
      expect(cmd).toContain("-H 'Authorization: Bearer token-123'");
      // Single quote safely escaped for POSIX shell; $(...) stays inert inside single quotes
      expect(cmd).toContain("-H 'X-Quote: O'\\''Brien $(rm -rf /)'");
      expect(cmd).toContain("--data-raw '{\"name\":\"Nav'\\''Easy\",\"emoji\":\"🚀\"}'");

      // Pseudo-headers & auto-managed headers excluded
      expect(cmd).not.toContain(':authority');
      expect(cmd).not.toContain('Content-Length');
      expect(cmd).not.toContain('Host:');
      expect(cmd).not.toContain('Connection:');
    });

    it('sanitizes CRLF/control characters in header values and omits --data-raw for GET without body', () => {
      const cmd = toCurlCommand(
        makeNetworkEntry({
          method: 'GET',
          requestPostData: undefined,
          requestHeaders: [{ name: 'X-Test', value: 'line1\r\nline2' }],
        }),
      );

      expect(cmd).toContain('curl -X GET');
      expect(cmd).toContain("-H 'X-Test: line1  line2'");
      expect(cmd).not.toContain('--data-raw');
      expect(cmd).not.toContain('\r');
    });
  });

  describe('toFetchSnippet', () => {
    it('builds copyable JS/TS fetch snippet with headers and POST body, omitting body on GET/HEAD', () => {
      const postSnippet = toFetchSnippet(makeNetworkEntry());
      expect(postSnippet).toContain(
        'const response = await fetch("https://api.example.com/v1/items?page=2&tag=dev"',
      );
      expect(postSnippet).toContain('"method": "POST"');
      expect(postSnippet).toContain('"Authorization": "Bearer token-123"');
      expect(postSnippet).toContain('"body": "{\\"name\\":\\"Nav\'Easy\\",\\"emoji\\":\\"🚀\\"}"');
      expect(postSnippet).not.toContain('"Host"');

      const getSnippet = toFetchSnippet(
        makeNetworkEntry({ method: 'GET', requestPostData: 'ignored-on-get' }),
      );
      expect(getSnippet).toContain('"method": "GET"');
      expect(getSnippet).not.toContain('"body"');
    });
  });

  describe('toHarArchive', () => {
    it('produces a valid HAR 1.2 archive with query params, postData, UTF-8 sizes, redirectURL, and _naveasy metadata', () => {
      const entry = makeNetworkEntry({
        mocked: true,
        mockRuleId: 'mock-42',
        mockRuleName: 'Create Item Mock',
      });
      const base64Entry = makeNetworkEntry({
        id: 'net-2',
        method: 'GET',
        requestPostData: undefined,
        responseBodyPreview: 'AQID',
        responseBodyBase64: true,
      });

      const har = toHarArchive([entry, base64Entry], '2.0.0') as {
        log: {
          version: string;
          creator: { name: string; version: string };
          entries: Array<Record<string, unknown>>;
        };
      };

      expect(har.log.version).toBe('1.2');
      expect(har.log.creator).toEqual({ name: 'NavEasy', version: '2.0.0' });
      expect(har.log.entries).toHaveLength(2);

      const first = har.log.entries[0] as {
        startedDateTime: string;
        time: number;
        request: {
          method: string;
          url: string;
          queryString: Array<{ name: string; value: string }>;
          bodySize: number;
          postData?: { mimeType: string; text: string };
        };
        response: {
          status: number;
          redirectURL: string;
          content: { size: number; mimeType: string; text: string; encoding?: string };
        };
        _naveasy: { mocked: boolean; mockRuleId: string | null };
      };

      expect(first.startedDateTime).toBe('2026-06-15T12:00:00.000Z');
      expect(first.time).toBe(42);
      expect(first.request.queryString).toEqual([
        { name: 'page', value: '2' },
        { name: 'tag', value: 'dev' },
      ]);
      // Multi-byte UTF-8 emoji is 4 bytes
      expect(first.request.bodySize).toBe(
        Buffer.byteLength(entry.requestPostData ?? '', 'utf8'),
      );
      expect(first.request.postData).toEqual({
        mimeType: 'application/json',
        text: entry.requestPostData,
      });
      expect(first.response.status).toBe(201);
      expect(first.response.redirectURL).toBe('https://api.example.com/v1/items/99');
      expect(first.response.content.encoding).toBeUndefined();
      expect(first._naveasy).toMatchObject({
        mocked: true,
        mockRuleId: 'mock-42',
      });

      const second = har.log.entries[1] as {
        response: { content: { encoding?: string } };
      };
      expect(second.response.content.encoding).toBe('base64');
    });
  });

  describe('exportSecurityReportMarkdown', () => {
    it('formats TLS details, checks, API findings, mixed content, cookies, and escapes pipe chars', () => {
      const report: SecurityAuditReport = {
        viewportId: 'vp-1',
        url: 'https://app.example.com/',
        origin: 'https://app.example.com',
        isHttps: true,
        isLocalhost: false,
        auditedAt: Date.UTC(2026, 5, 15, 12, 0, 0),
        score: 82,
        grade: 'B',
        tls: {
          protocol: 'TLS 1.3',
          cipher: 'AES_256_GCM',
          subjectName: 'app.example.com',
          issuer: "Let's Encrypt",
          sanList: ['app.example.com', 'www.example.com'],
          validFrom: 1700000000,
          validTo: 1800000000,
          daysRemaining: 90,
        },
        checks: [
          {
            id: 'csp',
            title: 'Content-Security-Policy',
            status: 'warn',
            summary: "Contains 'unsafe-inline' | wildcard",
            recommendation: 'Remove unsafe directives\nUse nonces',
            penalty: 8,
          },
        ],
        apiFindings: [
          {
            url: 'https://api.example.com/v1/me',
            method: 'GET',
            status: 200,
            category: 'cors',
            severity: 'fail',
            title: 'Wildcard CORS with Credentials',
            detail: 'ACAO * + ACAC true',
          },
        ],
        mixedContent: [
          {
            url: 'http://cdn.example.com/logo.png',
            resourceType: 'Image',
            category: 'passive',
          },
        ],
        cookies: [
          {
            name: 'sid',
            domain: 'app.example.com',
            httpOnly: true,
            secure: true,
            sameSite: 'Strict',
            issues: [],
            severity: 'pass',
          },
        ],
        summary: { pass: 7, warn: 1, fail: 1, info: 0 },
      };

      const md = exportSecurityReportMarkdown(report);
      expect(md).toContain('# NavEasy — Relatório de Auditoria de Segurança');
      expect(md).toContain('**82/100 (Grade B)**');
      expect(md).toContain('## Certificado & TLS');
      expect(md).toContain('`TLS 1.3`');
      expect(md).toContain('`app.example.com`');
      expect(md).toContain("Contains 'unsafe-inline' \\| wildcard");
      expect(md).toContain('Remove unsafe directives Use nonces');
      expect(md).toContain('## Achados em Chamadas de API (XHR / Fetch)');
      expect(md).toContain('Wildcard CORS with Credentials');
      expect(md).toContain('## Mixed Content');
      expect(md).toContain('http://cdn.example.com/logo.png');
      expect(md).toContain('## Auditoria de Cookies');
      expect(md).toContain('`sid`');

      const localMd = exportSecurityReportMarkdown({
        ...report,
        isHttps: false,
        isLocalhost: true,
        tls: null,
        apiFindings: [],
        mixedContent: [],
        cookies: [],
      });
      expect(localMd).toContain('HTTP (Localhost Dev)');
    });
  });
});
