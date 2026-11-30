import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cookie,
  Download,
  FileText,
  Info,
  KeyRound,
  Lock,
  RefreshCw,
  Shield,
  ShieldAlert,
  Terminal,
  Unlock,
  Webhook,
  XCircle,
} from 'lucide-react';
import type {
  SecurityAuditReport,
  SecurityCheckStatus,
  ViewportState,
} from '@shared/types';
import {
  formatTimeShort,
  getGradeStyles,
  getMethodBadgeClass,
} from '../utils/format';
import { DarkSelect } from './DarkSelect';

export interface SecurityTabProps {
  viewports: ViewportState[];
  activeViewportId: string | null;
  focusedViewportId?: string | null;
  reports: Record<string, SecurityAuditReport>;
  onReaudit: (viewportId: string) => Promise<SecurityAuditReport | null>;
  onExportReport: (viewportId: string, format: 'markdown' | 'json') => void;
}

function StatusIcon({ status }: { status: SecurityCheckStatus }) {
  switch (status) {
    case 'pass':
      return <CheckCircle2 className="h-4 w-4 shrink-0 text-ok" />;
    case 'warn':
      return <AlertTriangle className="h-4 w-4 shrink-0 text-warn" />;
    case 'fail':
      return <XCircle className="h-4 w-4 shrink-0 text-err" />;
    case 'info':
    default:
      return <Info className="h-4 w-4 shrink-0 text-accent-text" />;
  }
}

function statusBorderClass(status: SecurityCheckStatus): string {
  switch (status) {
    case 'pass':
      return 'border-ok-border bg-ok-bg';
    case 'warn':
      return 'border-warn-border bg-warn-bg';
    case 'fail':
      return 'border-err-border bg-err-bg';
    default:
      return 'border-line bg-surface';
  }
}

function formatUnixSecDate(sec?: number): string {
  if (!sec || !Number.isFinite(sec)) return '—';
  try {
    return new Date(sec * 1000).toLocaleDateString('pt-BR', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  } catch {
    return String(sec);
  }
}

export const SecurityTab: React.FC<SecurityTabProps> = ({
  viewports,
  activeViewportId,
  focusedViewportId,
  reports,
  onReaudit,
  onExportReport,
}) => {
  const [selectedViewportId, setSelectedViewportId] = useState<string>(
    focusedViewportId ?? activeViewportId ?? viewports[0]?.id ?? '',
  );
  const [auditing, setAuditing] = useState(false);

  useEffect(() => {
    if (focusedViewportId) {
      setSelectedViewportId(focusedViewportId);
    }
  }, [focusedViewportId]);

  useEffect(() => {
    if (
      !viewports.some((v) => v.id === selectedViewportId) &&
      viewports.length > 0
    ) {
      setSelectedViewportId(activeViewportId ?? viewports[0].id);
    }
  }, [viewports, selectedViewportId, activeViewportId]);

  const viewportOptions = useMemo(
    () =>
      viewports.map((vp) => {
        const r = reports[vp.id];
        return {
          value: vp.id,
          label: `${vp.label} (${vp.width}×${vp.height})`,
          badge: r ? `${r.grade}·${r.score}` : undefined,
        };
      }),
    [viewports, reports],
  );

  const report = selectedViewportId ? reports[selectedViewportId] ?? null : null;
  const gradeStyle = report ? getGradeStyles(report.grade) : null;

  const handleReaudit = async () => {
    if (!selectedViewportId) return;
    setAuditing(true);
    try {
      await onReaudit(selectedViewportId);
    } finally {
      setAuditing(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-canvas">
      {/* Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-surface px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-medium text-ink-muted">Tela:</span>
          <DarkSelect
            value={selectedViewportId}
            options={viewportOptions}
            onChange={setSelectedViewportId}
            overlayId="security-viewport-select"
            className="h-7 w-48"
            menuMinWidth={220}
          />

          <button
            type="button"
            disabled={!selectedViewportId || auditing}
            onClick={handleReaudit}
            className="flex h-7 items-center gap-1.5 rounded-md border border-accent-border bg-accent-soft px-2.5 text-[11px] font-medium text-accent-text transition hover:opacity-85 disabled:opacity-40"
          >
            <RefreshCw
              className={`h-3 w-3 ${auditing ? 'animate-spin' : ''}`}
            />
            {auditing ? 'Auditando...' : 'Re-auditar'}
          </button>

          {report && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => onExportReport(selectedViewportId, 'markdown')}
                title="Exportar relatório de segurança em Markdown (.md)"
                className="flex h-7 items-center gap-1 rounded-md border border-line bg-canvas px-2 text-[11px] text-ink-secondary transition hover:border-accent-border hover:text-accent-text"
              >
                <FileText className="h-3 w-3" />
                Markdown
              </button>
              <button
                type="button"
                onClick={() => onExportReport(selectedViewportId, 'json')}
                title="Exportar relatório completo em JSON (.json)"
                className="flex h-7 items-center gap-1 rounded-md border border-line bg-canvas px-2 text-[11px] text-ink-secondary transition hover:border-accent-border hover:text-accent-text"
              >
                <Download className="h-3 w-3" />
                JSON
              </button>
            </div>
          )}
        </div>

        {report && (
          <div className="flex items-center gap-2 text-[11px]">
            {report.isLocalhost && (
              <span className="inline-flex items-center gap-1 rounded border border-warn-border bg-warn-bg px-2 py-0.5 font-mono text-[10px] font-semibold text-warn">
                <Terminal className="h-3 w-3" />
                LOCALHOST DEV
              </span>
            )}
            <span
              className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                report.isHttps
                  ? 'border-ok-border bg-ok-bg text-ok'
                  : 'border-err-border bg-err-bg text-err'
              }`}
            >
              {report.isHttps ? (
                <Lock className="h-3 w-3" />
              ) : (
                <Unlock className="h-3 w-3" />
              )}
              {report.origin || report.url}
            </span>
            <span className="font-mono text-[10px] text-ink-muted">
              {formatTimeShort(report.auditedAt)}
            </span>
          </div>
        )}
      </div>

      {/* Audit Content */}
      <div className="min-h-0 flex-1 overflow-y-auto p-3.5">
        {!report ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-line bg-surface text-ink-muted">
              <Shield className="h-5 w-5" />
            </div>
            <div className="text-xs font-medium text-ink-secondary">
              Nenhuma auditoria disponível para esta tela
            </div>
            <div className="max-w-sm text-[11px] text-ink-muted">
              Carregue uma página HTTP/HTTPS nesta tela ou clique em{' '}
              <strong className="text-ink-secondary">Re-auditar</strong> para
              analisar TLS/Certificado, CSP, HSTS, Permissions-Policy, COOP/CORP,
              CORS em APIs, Mixed Content e flags de Cookies.
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Score + Grade Overview Card */}
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-line bg-surface p-4">
              <div className="flex items-center gap-4">
                <div
                  className={`flex h-14 w-14 flex-col items-center justify-center rounded-xl border-2 font-mono ${gradeStyle?.bg} ${gradeStyle?.border} ${gradeStyle?.text}`}
                >
                  <span className="text-2xl font-bold leading-none">
                    {report.grade}
                  </span>
                  <span className="mt-0.5 text-[10px] opacity-80">NOTA</span>
                </div>

                <div className="min-w-[180px]">
                  <div className="flex items-baseline gap-2">
                    <span className="text-xl font-bold text-ink">
                      {report.score}
                    </span>
                    <span className="text-xs text-ink-muted">/ 100 pontos</span>
                  </div>
                  <div className="mt-1.5 h-2 w-48 overflow-hidden rounded-full bg-elevated">
                    <div
                      className={`h-full transition-all ${gradeStyle?.bar}`}
                      style={{
                        width: `${Math.max(0, Math.min(100, report.score))}%`,
                      }}
                    />
                  </div>
                  <div className="mt-1 max-w-md truncate font-mono text-[10px] text-ink-muted">
                    {report.url}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <div className="rounded-lg border border-ok-border bg-ok-bg px-3 py-1.5 text-center">
                  <div className="font-mono text-sm font-bold text-ok">
                    {report.summary.pass}
                  </div>
                  <div className="text-[10px] text-ok">Pass</div>
                </div>
                <div className="rounded-lg border border-warn-border bg-warn-bg px-3 py-1.5 text-center">
                  <div className="font-mono text-sm font-bold text-warn">
                    {report.summary.warn}
                  </div>
                  <div className="text-[10px] text-warn">Alertas</div>
                </div>
                <div className="rounded-lg border border-err-border bg-err-bg px-3 py-1.5 text-center">
                  <div className="font-mono text-sm font-bold text-err">
                    {report.summary.fail}
                  </div>
                  <div className="text-[10px] text-err">Falhas</div>
                </div>
              </div>
            </div>

            {/* TLS & Certificate Details Card */}
            {report.tls && (
              <div
                className={`rounded-xl border p-3.5 ${
                  report.tls.isExpired || report.tls.isWeakProtocol
                    ? 'border-err-border bg-err-bg'
                    : report.tls.isExpiringSoon
                      ? 'border-warn-border bg-warn-bg'
                      : 'border-ok-border bg-surface'
                }`}
              >
                <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                  <h4 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink">
                    <KeyRound className="h-3.5 w-3.5 text-ok" />
                    TLS &amp; Certificado X.509
                  </h4>
                  <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                    <span
                      className={`rounded border px-2 py-0.5 font-semibold ${
                        report.tls.isWeakProtocol
                          ? 'border-err-border bg-err-bg text-err'
                          : 'border-ok-border bg-ok-bg text-ok'
                      }`}
                    >
                      {report.tls.protocol}
                    </span>
                    {typeof report.tls.daysRemaining === 'number' && (
                      <span
                        className={`rounded border px-2 py-0.5 font-semibold ${
                          report.tls.isExpired
                            ? 'border-err-border bg-err-bg text-err'
                            : report.tls.isExpiringSoon
                              ? 'border-warn-border bg-warn-bg text-warn'
                              : 'border-line-strong bg-elevated text-ink'
                        }`}
                      >
                        {report.tls.isExpired
                          ? 'EXPIRADO'
                          : `Expira em ${report.tls.daysRemaining}d`}
                      </span>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-2 rounded-lg border border-line bg-canvas p-3 font-mono text-[11px] sm:grid-cols-2 lg:grid-cols-4">
                  <div>
                    <div className="font-sans text-[10px] uppercase text-ink-muted">
                      Subject (CN)
                    </div>
                    <div className="mt-0.5 truncate text-ink" title={report.tls.subjectName}>
                      {report.tls.subjectName || '—'}
                    </div>
                  </div>
                  <div>
                    <div className="font-sans text-[10px] uppercase text-ink-muted">
                      Emissor (Issuer)
                    </div>
                    <div className="mt-0.5 truncate text-ink" title={report.tls.issuer}>
                      {report.tls.issuer || '—'}
                    </div>
                  </div>
                  <div>
                    <div className="font-sans text-[10px] uppercase text-ink-muted">
                      Cipher Suite
                    </div>
                    <div className="mt-0.5 truncate text-accent-text" title={report.tls.cipher}>
                      {report.tls.cipher || '—'}
                    </div>
                  </div>
                  <div>
                    <div className="font-sans text-[10px] uppercase text-ink-muted">
                      Validade
                    </div>
                    <div className="mt-0.5 text-ink-secondary">
                      {formatUnixSecDate(report.tls.validFrom)} →{' '}
                      {formatUnixSecDate(report.tls.validTo)}
                    </div>
                  </div>
                </div>

                {report.tls.sanList.length > 0 && (
                  <div className="mt-2 flex flex-wrap items-center gap-1 text-[10px]">
                    <span className="text-ink-muted">SANs:</span>
                    {report.tls.sanList.slice(0, 8).map((san, idx) => (
                      <span
                        key={idx}
                        className="rounded border border-line bg-canvas px-1.5 py-0.5 font-mono text-ink-secondary"
                      >
                        {san}
                      </span>
                    ))}
                    {report.tls.sanList.length > 8 && (
                      <span className="text-ink-muted">
                        +{report.tls.sanList.length - 8}
                      </span>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Security Header Audit Cards */}
            <div>
              <h4 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                Headers &amp; Controles de Segurança ({report.checks.length})
              </h4>
              <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
                {report.checks.map((check) => (
                  <div
                    key={check.id}
                    className={`flex flex-col gap-2 rounded-xl border p-3 ${statusBorderClass(
                      check.status,
                    )}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <StatusIcon status={check.status} />
                        <div>
                          <div className="text-xs font-semibold text-ink">
                            {check.title}
                          </div>
                          {check.headerName && (
                            <div className="font-mono text-[10px] text-ink-muted">
                              {check.headerName}
                            </div>
                          )}
                        </div>
                      </div>
                      {check.penalty !== undefined && check.penalty > 0 && (
                        <span className="shrink-0 rounded bg-err-bg px-1.5 py-0.5 font-mono text-[10px] font-semibold text-err">
                          -{check.penalty} pts
                        </span>
                      )}
                    </div>

                    {check.headerName && (
                      <div className="break-all rounded-md border border-line bg-canvas px-2.5 py-1.5 font-mono text-[10px]">
                        {check.headerValue ? (
                          <span className="text-accent-text">
                            {check.headerValue}
                          </span>
                        ) : (
                          <span className="italic text-ink-muted">
                            Header ausente na resposta
                          </span>
                        )}
                      </div>
                    )}

                    <p className="text-[11px] leading-relaxed text-ink-secondary">
                      {check.summary}
                    </p>

                    {check.recommendation && (
                      <div className="rounded-md border border-line bg-canvas px-2.5 py-1.5 text-[11px] text-ink-muted">
                        <span className="font-semibold text-accent-text">
                          Recomendação:{' '}
                        </span>
                        {check.recommendation}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {/* API (XHR/Fetch) Security Findings */}
            {report.apiFindings && report.apiFindings.length > 0 && (
              <div className="rounded-xl border border-line bg-surface p-3.5">
                <div className="mb-2.5 flex items-center justify-between">
                  <h4 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink">
                    <Webhook className="h-3.5 w-3.5 text-err" />
                    Achados em Chamadas de API — XHR / Fetch (
                    {report.apiFindings.length})
                  </h4>
                  <span className="rounded bg-err-bg px-2 py-0.5 text-[10px] font-medium text-err">
                    CORS / Cookies de API
                  </span>
                </div>
                <div className="space-y-2">
                  {report.apiFindings.map((finding, idx) => (
                    <div
                      key={`${finding.url}-${idx}`}
                      className={`rounded-lg border p-2.5 text-[11px] ${
                        finding.severity === 'fail'
                          ? 'border-err-border bg-err-bg'
                          : 'border-warn-border bg-warn-bg'
                      }`}
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`rounded border px-1.5 py-[1px] font-mono text-[9px] font-bold uppercase ${
                            finding.severity === 'fail'
                              ? 'border-err-border bg-err-bg text-err'
                              : 'border-warn-border bg-warn-bg text-warn'
                          }`}
                        >
                          {finding.severity}
                        </span>
                        <span
                          className={`rounded border px-1.5 py-[1px] font-mono text-[9px] font-semibold ${getMethodBadgeClass(
                            finding.method,
                          )}`}
                        >
                          {finding.method}
                        </span>
                        <span className="font-semibold text-ink">
                          {finding.title}
                        </span>
                        <span className="truncate font-mono text-[10px] text-ink-muted">
                          {finding.url}
                        </span>
                      </div>
                      <p className="mt-1 text-ink-secondary">{finding.detail}</p>
                      {finding.recommendation && (
                        <p className="mt-1 text-[10px] text-accent-text">
                          Correção: {finding.recommendation}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Mixed Content Section */}
            <div className="rounded-xl border border-line bg-surface p-3.5">
              <div className="mb-2 flex items-center justify-between">
                <h4 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-secondary">
                  <ShieldAlert className="h-3.5 w-3.5 text-warn" />
                  Mixed Content ({report.mixedContent.length})
                </h4>
                {report.mixedContent.length === 0 ? (
                  <span className="rounded bg-ok-bg px-2 py-0.5 text-[10px] font-medium text-ok">
                    Nenhum subrecurso inseguro detectado
                  </span>
                ) : (
                  <span className="rounded bg-err-bg px-2 py-0.5 text-[10px] font-medium text-err">
                    Subrecursos HTTP em página HTTPS
                  </span>
                )}
              </div>

              {report.mixedContent.length > 0 && (
                <div className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-canvas">
                  {report.mixedContent.map((item, idx) => (
                    <div
                      key={`${item.url}-${idx}`}
                      className="flex items-center gap-2.5 px-3 py-2 text-[11px]"
                    >
                      <span
                        className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${
                          item.category === 'active'
                            ? 'border-err-border bg-err-bg text-err'
                            : 'border-warn-border bg-warn-bg text-warn'
                        }`}
                      >
                        {item.category === 'active' ? 'Ativo' : 'Passivo'}
                      </span>
                      <span className="shrink-0 rounded bg-elevated px-1.5 py-0.5 font-mono text-[10px] text-ink-secondary">
                        {item.resourceType}
                      </span>
                      <span
                        className="truncate font-mono text-ink-secondary"
                        title={item.url}
                      >
                        {item.url}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Cookie Security Flags Table */}
            <div className="rounded-xl border border-line bg-surface p-3.5">
              <h4 className="mb-2.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-secondary">
                <Cookie className="h-3.5 w-3.5 text-accent-text" />
                Auditoria de Flags de Cookies ({report.cookies.length})
              </h4>

              {report.cookies.length === 0 ? (
                <div className="rounded-lg border border-line bg-canvas p-3 text-center text-[11px] text-ink-muted">
                  Nenhum cookie auditado nesta origem.
                </div>
              ) : (
                <div className="overflow-x-auto rounded-lg border border-line bg-canvas">
                  <table className="w-full border-collapse text-left text-[11px]">
                    <thead>
                      <tr className="border-b border-line bg-surface-alt text-[10px] uppercase text-ink-muted">
                        <th className="px-3 py-2 font-semibold">Cookie</th>
                        <th className="px-3 py-2 font-semibold">Domain</th>
                        <th className="px-2.5 py-2 text-center font-semibold">
                          HttpOnly
                        </th>
                        <th className="px-2.5 py-2 text-center font-semibold">
                          Secure
                        </th>
                        <th className="px-2.5 py-2 font-semibold">SameSite</th>
                        <th className="px-3 py-2 font-semibold">Problemas</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {report.cookies.map((cookie, idx) => (
                        <tr
                          key={`${cookie.name}-${idx}`}
                          className="hover:bg-elevated/50"
                        >
                          <td className="px-3 py-2 font-mono font-medium text-ink">
                            {cookie.name}
                          </td>
                          <td className="px-3 py-2 font-mono text-ink-muted">
                            {cookie.domain ?? '—'}
                          </td>
                          <td className="px-2.5 py-2 text-center">
                            {cookie.httpOnly ? (
                              <span className="rounded bg-ok-bg px-1.5 py-0.5 font-mono text-[10px] text-ok">
                                ON
                              </span>
                            ) : (
                              <span className="rounded bg-warn-bg px-1.5 py-0.5 font-mono text-[10px] text-warn">
                                OFF
                              </span>
                            )}
                          </td>
                          <td className="px-2.5 py-2 text-center">
                            {cookie.secure ? (
                              <span className="rounded bg-ok-bg px-1.5 py-0.5 font-mono text-[10px] text-ok">
                                ON
                              </span>
                            ) : (
                              <span className="rounded bg-err-bg px-1.5 py-0.5 font-mono text-[10px] text-err">
                                OFF
                              </span>
                            )}
                          </td>
                          <td className="px-2.5 py-2 font-mono text-ink-secondary">
                            {cookie.sameSite ?? (
                              <span className="italic text-warn">
                                Ausente
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2">
                            {cookie.issues.length === 0 ? (
                              <span className="text-ok">OK</span>
                            ) : (
                              <ul className="space-y-0.5 text-[10px] text-err">
                                {cookie.issues.map((issue, i) => (
                                  <li key={i}>• {issue}</li>
                                ))}
                              </ul>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
