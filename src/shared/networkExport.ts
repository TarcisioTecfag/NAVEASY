// Pure network & security export utilities (zero Electron/DOM dependencies).
// Usable in both renderer (clipboard copy) and main process (save dialog export) and unit tests.

import type { NetworkEntry, NetworkHeader, SecurityAuditReport } from './types';

const STRIP_CTRL_RE = /[\u0000-\u001f\u007f]/g;
const SKIP_REQUEST_HEADERS_FOR_CODEGEN = new Set([
  'content-length',
  'host',
  'connection',
]);

function sanitizeHeaderToken(value: string): string {
  return value.replace(STRIP_CTRL_RE, '').trim();
}

function escapePosixSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function filterCodegenHeaders(headers: NetworkHeader[]): NetworkHeader[] {
  const result: NetworkHeader[] = [];
  for (const h of headers) {
    const cleanName = sanitizeHeaderToken(h.name);
    if (!cleanName || cleanName.startsWith(':')) continue;
    if (SKIP_REQUEST_HEADERS_FOR_CODEGEN.has(cleanName.toLowerCase())) continue;
    const cleanValue = h.value.replace(/[\r\n\u0000]/g, ' ');
    result.push({ name: cleanName, value: cleanValue });
  }
  return result;
}

/**
 * Generates a safe POSIX-escaped `curl` command reproducing the captured network request.
 */
export function toCurlCommand(entry: NetworkEntry): string {
  const method = (entry.method || 'GET').toUpperCase().replace(STRIP_CTRL_RE, '');
  const parts: string[] = [
    `curl -X ${method} ${escapePosixSingleQuote(entry.url)}`,
  ];

  const headers = filterCodegenHeaders(entry.requestHeaders ?? []);
  for (const h of headers) {
    parts.push(`  -H ${escapePosixSingleQuote(`${h.name}: ${h.value}`)}`);
  }

  if (entry.requestPostData !== undefined && entry.requestPostData.length > 0) {
    parts.push(`  --data-raw ${escapePosixSingleQuote(entry.requestPostData)}`);
  }

  return parts.join(' \\\n');
}

/**
 * Generates a clean, copy-pasteable JavaScript/TypeScript `fetch()` snippet.
 */
export function toFetchSnippet(entry: NetworkEntry): string {
  const method = (entry.method || 'GET').toUpperCase();
  const headers = filterCodegenHeaders(entry.requestHeaders ?? []);
  const headerObj: Record<string, string> = {};
  for (const h of headers) {
    headerObj[h.name] = h.value;
  }

  const init: Record<string, unknown> = { method };
  if (Object.keys(headerObj).length > 0) {
    init.headers = headerObj;
  }
  if (
    entry.requestPostData !== undefined &&
    entry.requestPostData.length > 0 &&
    method !== 'GET' &&
    method !== 'HEAD'
  ) {
    init.body = entry.requestPostData;
  }

  return `const response = await fetch(${JSON.stringify(entry.url)}, ${JSON.stringify(init, null, 2)});\nconst data = await response.text();\nconsole.log(response.status, data);`;
}

function parseQueryString(url: string): Array<{ name: string; value: string }> {
  try {
    const parsed = new URL(url);
    const items: Array<{ name: string; value: string }> = [];
    parsed.searchParams.forEach((value, name) => {
      items.push({ name, value });
    });
    return items;
  } catch {
    return [];
  }
}

function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

/**
 * Builds a valid HAR 1.2 archive object from captured NavEasy network entries.
 */
export function toHarArchive(
  entries: NetworkEntry[],
  appVersion = '0.1.0',
): Record<string, unknown> {
  const harEntries = entries.map((entry) => {
    const startedDateTime = new Date(entry.startedAt || Date.now()).toISOString();
    const duration =
      typeof entry.durationMs === 'number' && Number.isFinite(entry.durationMs)
        ? Math.max(0, entry.durationMs)
        : 0;
    const reqHeaders = (entry.requestHeaders ?? []).map((h) => ({
      name: h.name,
      value: h.value,
    }));
    const resHeaders = (entry.responseHeaders ?? []).map((h) => ({
      name: h.name,
      value: h.value,
    }));
    const reqContentType =
      reqHeaders.find((h) => h.name.toLowerCase() === 'content-type')?.value ??
      'text/plain';
    const reqBodySize = entry.requestPostData
      ? utf8ByteLength(entry.requestPostData)
      : 0;
    const resBodyText = entry.responseBodyPreview ?? '';
    const resBodySize =
      typeof entry.encodedDataLength === 'number'
        ? entry.encodedDataLength
        : utf8ByteLength(resBodyText);

    const requestObj: Record<string, unknown> = {
      method: (entry.method || 'GET').toUpperCase(),
      url: entry.url,
      httpVersion: 'HTTP/1.1',
      cookies: [],
      headers: reqHeaders,
      queryString: parseQueryString(entry.url),
      headersSize: -1,
      bodySize: reqBodySize,
    };

    if (entry.requestPostData !== undefined && entry.requestPostData.length > 0) {
      requestObj.postData = {
        mimeType: reqContentType,
        text: entry.requestPostData,
      };
    }

    const contentObj: Record<string, unknown> = {
      size: resBodySize,
      mimeType: entry.mimeType || 'application/octet-stream',
      text: resBodyText,
    };
    if (entry.responseBodyBase64) {
      contentObj.encoding = 'base64';
    }

    return {
      startedDateTime,
      time: duration,
      request: requestObj,
      response: {
        status: entry.status ?? 0,
        statusText: entry.statusText ?? (entry.failed ? entry.errorText ?? 'Failed' : ''),
        httpVersion: 'HTTP/1.1',
        cookies: [],
        headers: resHeaders,
        content: contentObj,
        redirectURL:
          resHeaders.find((h) => h.name.toLowerCase() === 'location')?.value ?? '',
        headersSize: -1,
        bodySize: resBodySize,
      },
      cache: {},
      timings: {
        blocked: -1,
        dns: -1,
        connect: -1,
        send: 0,
        wait: duration,
        receive: 0,
        ssl: -1,
      },
      _naveasy: {
        id: entry.id,
        viewportId: entry.viewportId,
        profileId: entry.profileId,
        resourceType: entry.resourceType,
        mocked: entry.mocked,
        mockRuleId: entry.mockRuleId ?? null,
        mockRuleName: entry.mockRuleName ?? null,
      },
    };
  });

  return {
    log: {
      version: '1.2',
      creator: {
        name: 'NavEasy',
        version: appVersion,
      },
      pages: [],
      entries: harEntries,
    },
  };
}

function escapeMdCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/**
 * Formats a `SecurityAuditReport` as a clean, shareable Markdown document.
 */
export function exportSecurityReportMarkdown(report: SecurityAuditReport): string {
  const lines: string[] = [];
  const auditedIso = new Date(report.auditedAt || Date.now()).toISOString();

  lines.push('# NavEasy — Relatório de Auditoria de Segurança');
  lines.push('');
  lines.push(`- **URL:** \`${report.url}\``);
  lines.push(`- **Origem:** \`${report.origin}\``);
  lines.push(`- **Nota / Conceito:** **${report.score}/100 (Grade ${report.grade})**`);
  lines.push(
    `- **Transporte:** ${report.isHttps ? 'HTTPS' : report.isLocalhost ? 'HTTP (Localhost Dev)' : 'HTTP (Inseguro)'}`,
  );
  lines.push(`- **Auditado em:** ${auditedIso}`);
  lines.push(
    `- **Resumo:** ${report.summary.pass} pass · ${report.summary.warn} warn · ${report.summary.fail} fail · ${report.summary.info} info`,
  );
  lines.push('');

  if (report.tls) {
    lines.push('## Certificado & TLS');
    lines.push('');
    lines.push(`- **Protocolo:** \`${report.tls.protocol}\``);
    lines.push(`- **Cipher:** \`${report.tls.cipher}\``);
    lines.push(`- **Subject:** \`${report.tls.subjectName}\``);
    lines.push(`- **Issuer:** \`${report.tls.issuer}\``);
    if (report.tls.validFrom && report.tls.validTo) {
      lines.push(
        `- **Validade:** ${new Date(report.tls.validFrom * 1000).toISOString()} até ${new Date(report.tls.validTo * 1000).toISOString()}`,
      );
    }
    if (typeof report.tls.daysRemaining === 'number') {
      lines.push(`- **Dias restantes:** ${report.tls.daysRemaining}`);
    }
    if (report.tls.sanList.length > 0) {
      lines.push(`- **SANs:** ${report.tls.sanList.map((s) => `\`${s}\``).join(', ')}`);
    }
    lines.push('');
  }

  lines.push('## Verificações de Segurança');
  lines.push('');
  lines.push('| Status | Check | Resumo | Recomendação |');
  lines.push('|---|---|---|---|');
  for (const check of report.checks) {
    lines.push(
      `| **${check.status.toUpperCase()}** | ${escapeMdCell(check.title)} | ${escapeMdCell(check.summary)} | ${escapeMdCell(check.recommendation ?? '—')} |`,
    );
  }
  lines.push('');

  if (report.apiFindings && report.apiFindings.length > 0) {
    lines.push('## Achados em Chamadas de API (XHR / Fetch)');
    lines.push('');
    lines.push('| Severidade | Método | URL | Achado | Detalhe |');
    lines.push('|---|---|---|---|---|');
    for (const finding of report.apiFindings) {
      lines.push(
        `| **${finding.severity.toUpperCase()}** | \`${finding.method}\` | \`${escapeMdCell(finding.url)}\` | ${escapeMdCell(finding.title)} | ${escapeMdCell(finding.detail)} |`,
      );
    }
    lines.push('');
  }

  if (report.mixedContent.length > 0) {
    lines.push('## Mixed Content');
    lines.push('');
    lines.push('| Categoria | Tipo | URL |');
    lines.push('|---|---|---|');
    for (const item of report.mixedContent) {
      lines.push(
        `| **${item.category.toUpperCase()}** | ${escapeMdCell(item.resourceType)} | \`${escapeMdCell(item.url)}\` |`,
      );
    }
    lines.push('');
  }

  if (report.cookies.length > 0) {
    lines.push('## Auditoria de Cookies');
    lines.push('');
    lines.push('| Cookie | Domínio | HttpOnly | Secure | SameSite | Problemas |');
    lines.push('|---|---|---|---|---|---|');
    for (const c of report.cookies) {
      lines.push(
        `| \`${escapeMdCell(c.name)}\` | ${escapeMdCell(c.domain ?? '—')} | ${c.httpOnly ? 'Sim' : 'Não'} | ${c.secure ? 'Sim' : 'Não'} | ${escapeMdCell(c.sameSite ?? 'Ausente')} | ${escapeMdCell(c.issues.join('; ') || 'OK')} |`,
      );
    }
    lines.push('');
  }

  return lines.join('\n');
}
