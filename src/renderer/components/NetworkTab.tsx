import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Code2,
  Copy,
  Download,
  KeyRound,
  Play,
  Search,
  ShieldAlert,
  Terminal,
  Trash2,
  Wand2,
  Wifi,
} from 'lucide-react';
import {
  NETWORK_CONDITION_PRESETS,
  type JwtDecodeResult,
  type NetworkConditionPresetId,
  type NetworkEntry,
  type ViewportState,
} from '@shared/types';
import { toCurlCommand, toFetchSnippet } from '@shared/networkExport';
import {
  formatBytes,
  formatDateTimeIso,
  formatDuration,
  formatJsonPretty,
  formatTimeShort,
  getMethodBadgeClass,
  getStatusBadgeClass,
} from '../utils/format';
import { DarkSelect } from './DarkSelect';

export interface NetworkTabProps {
  entries: NetworkEntry[];
  viewports: ViewportState[];
  networkCondition: NetworkConditionPresetId;
  cacheDisabled: boolean;
  onClear: (viewportId?: string) => void;
  onSetNetworkConditions: (preset: NetworkConditionPresetId) => void;
  onSetCacheDisabled: (disabled: boolean) => void;
  onExportHar: (viewportId?: string) => void;
  onDecodeJwt: (token: string) => Promise<JwtDecodeResult>;
  onCreateMockFromEntry: (entry: NetworkEntry) => void;
  onOpenReplayModal: (entry: NetworkEntry) => void;
}

type DetailTab = 'headers' | 'body' | 'jwt';
type StatusFilter =
  | 'ALL'
  | '2xx'
  | '3xx'
  | '4xx'
  | '5xx'
  | 'FAILED'
  | 'MOCK'
  | 'JWT';

const METHOD_OPTIONS = [
  { value: 'ALL', label: 'Método: Todos' },
  { value: 'GET', label: 'GET' },
  { value: 'POST', label: 'POST' },
  { value: 'PUT', label: 'PUT' },
  { value: 'PATCH', label: 'PATCH' },
  { value: 'DELETE', label: 'DELETE' },
  { value: 'OPTIONS', label: 'OPTIONS' },
  { value: 'HEAD', label: 'HEAD' },
];

const STATUS_OPTIONS: Array<{ value: StatusFilter; label: string }> = [
  { value: 'ALL', label: 'Status: Todos' },
  { value: '2xx', label: '2xx Sucesso' },
  { value: '3xx', label: '3xx Redirect' },
  { value: '4xx', label: '4xx Client Error' },
  { value: '5xx', label: '5xx Server Error' },
  { value: 'FAILED', label: 'Falha de Rede' },
  { value: 'MOCK', label: 'Apenas MOCK' },
  { value: 'JWT', label: 'Com JWT' },
];

const THROTTLE_OPTIONS: Array<{
  value: NetworkConditionPresetId;
  label: string;
  sublabel: string;
}> = [
  {
    value: 'online',
    label: NETWORK_CONDITION_PRESETS.online.label,
    sublabel: 'Sem limitação',
  },
  {
    value: 'fast-3g',
    label: NETWORK_CONDITION_PRESETS['fast-3g'].label,
    sublabel: '150ms · 1.6 Mbps',
  },
  {
    value: 'slow-3g',
    label: NETWORK_CONDITION_PRESETS['slow-3g'].label,
    sublabel: '400ms · 500 Kbps',
  },
  {
    value: 'offline',
    label: NETWORK_CONDITION_PRESETS.offline.label,
    sublabel: 'Simular queda de rede',
  },
];

export const NetworkTab: React.FC<NetworkTabProps> = ({
  entries,
  viewports,
  networkCondition,
  cacheDisabled,
  onClear,
  onSetNetworkConditions,
  onSetCacheDisabled,
  onExportHar,
  onDecodeJwt,
  onCreateMockFromEntry,
  onOpenReplayModal,
}) => {
  const [search, setSearch] = useState('');
  const [methodFilter, setMethodFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [viewportFilter, setViewportFilter] = useState('ALL');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<DetailTab>('headers');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // JWT manual decoder state
  const [manualJwtInput, setManualJwtInput] = useState('');
  const [manualJwtResult, setManualJwtResult] =
    useState<JwtDecodeResult | null>(null);
  const [manualJwtError, setManualJwtError] = useState<string | null>(null);
  const [decodingJwt, setDecodingJwt] = useState(false);
  const [selectedJwtIdx, setSelectedJwtIdx] = useState(0);

  const viewportLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const vp of viewports) {
      map.set(vp.id, `${vp.label} (${vp.width}×${vp.height})`);
    }
    return map;
  }, [viewports]);

  const viewportOptions = useMemo(
    () => [
      { value: 'ALL', label: 'Todas as telas' },
      ...viewports.map((vp) => ({
        value: vp.id,
        label: `${vp.label} (${vp.width}×${vp.height})`,
      })),
    ],
    [viewports],
  );

  const filteredEntries = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entries.filter((entry) => {
      if (viewportFilter !== 'ALL' && entry.viewportId !== viewportFilter) {
        return false;
      }
      if (
        methodFilter !== 'ALL' &&
        entry.method.toUpperCase() !== methodFilter
      ) {
        return false;
      }
      if (
        statusFilter === '2xx' &&
        !(entry.status && entry.status >= 200 && entry.status < 300)
      ) {
        return false;
      }
      if (
        statusFilter === '3xx' &&
        !(entry.status && entry.status >= 300 && entry.status < 400)
      ) {
        return false;
      }
      if (
        statusFilter === '4xx' &&
        !(entry.status && entry.status >= 400 && entry.status < 500)
      ) {
        return false;
      }
      if (
        statusFilter === '5xx' &&
        !(entry.status && entry.status >= 500 && entry.status < 600)
      ) {
        return false;
      }
      if (statusFilter === 'FAILED' && !entry.failed) {
        return false;
      }
      if (statusFilter === 'MOCK' && !entry.mocked) {
        return false;
      }
      if (statusFilter === 'JWT' && entry.jwts.length === 0) {
        return false;
      }
      if (q) {
        const matchUrl = entry.url.toLowerCase().includes(q);
        const matchType = entry.resourceType.toLowerCase().includes(q);
        const matchStatus = entry.status
          ? String(entry.status).includes(q)
          : false;
        const matchMock =
          entry.mockRuleName?.toLowerCase().includes(q) ?? false;
        if (!matchUrl && !matchType && !matchStatus && !matchMock) {
          return false;
        }
      }
      return true;
    });
  }, [entries, search, methodFilter, statusFilter, viewportFilter]);

  const selectedEntry = useMemo(
    () => entries.find((e) => e.id === selectedId) ?? null,
    [entries, selectedId],
  );

  useEffect(() => {
    setSelectedJwtIdx(0);
  }, [selectedId]);

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1500);
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  };

  const handleManualDecode = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = manualJwtInput.trim();
    if (!trimmed) return;
    setDecodingJwt(true);
    setManualJwtError(null);
    try {
      const res = await onDecodeJwt(trimmed);
      setManualJwtResult(res);
    } catch (err) {
      setManualJwtError(err instanceof Error ? err.message : String(err));
    } finally {
      setDecodingJwt(false);
    }
  };

  const formattedBody = useMemo(
    () => formatJsonPretty(selectedEntry?.responseBodyPreview),
    [selectedEntry?.responseBodyPreview],
  );

  const formattedPostData = useMemo(
    () => formatJsonPretty(selectedEntry?.requestPostData),
    [selectedEntry?.requestPostData],
  );

  const activeJwtToDisplay: JwtDecodeResult | null = useMemo(() => {
    if (manualJwtResult) return manualJwtResult;
    if (selectedEntry && selectedEntry.jwts.length > 0) {
      return selectedEntry.jwts[selectedJwtIdx] ?? selectedEntry.jwts[0];
    }
    return null;
  }, [manualJwtResult, selectedEntry, selectedJwtIdx]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-canvas">
      {/* Filter & Throttling Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line bg-surface px-3 py-2">
        <div className="relative min-w-[160px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filtrar URL, tipo, status ou mock..."
            className="h-7 w-full rounded-md border border-line bg-canvas pl-8 pr-2.5 font-mono text-[11px] text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
          />
        </div>

        <DarkSelect
          value={methodFilter}
          options={METHOD_OPTIONS}
          onChange={setMethodFilter}
          overlayId="network-method-filter"
          className="h-7 w-32"
          mono
        />

        <DarkSelect
          value={statusFilter}
          options={STATUS_OPTIONS}
          onChange={setStatusFilter}
          overlayId="network-status-filter"
          className="h-7 w-32"
        />

        {viewports.length > 1 && (
          <DarkSelect
            value={viewportFilter}
            options={viewportOptions}
            onChange={setViewportFilter}
            overlayId="network-viewport-filter"
            className="h-7 w-36"
          />
        )}

        <div className="mx-0.5 h-4 w-px bg-elevated" />

        {/* CDP Throttling & Disable Cache */}
        <div className="flex items-center gap-1" title="Simulação de rede CDP">
          <Wifi
            className={`h-3.5 w-3.5 ${
              networkCondition === 'online'
                ? 'text-ok'
                : networkCondition === 'offline'
                  ? 'text-err'
                  : 'text-warn'
            }`}
          />
          <DarkSelect
            value={networkCondition}
            options={THROTTLE_OPTIONS}
            onChange={onSetNetworkConditions}
            overlayId="network-throttle-select"
            className="h-7 w-28"
            menuMinWidth={190}
          />
        </div>

        <button
          type="button"
          onClick={() => onSetCacheDisabled(!cacheDisabled)}
          title="Desabilitar cache HTTP via CDP (Network.setCacheDisabled)"
          className={`h-7 rounded-md border px-2 text-[11px] font-medium transition ${
            cacheDisabled
              ? 'border-warn-border bg-warn-bg text-warn'
              : 'border-line bg-canvas text-ink-muted hover:border-line-strong hover:text-ink'
          }`}
        >
          No-Cache
        </button>

        <button
          type="button"
          disabled={filteredEntries.length === 0}
          onClick={() =>
            onExportHar(viewportFilter === 'ALL' ? undefined : viewportFilter)
          }
          title="Exportar log de requisições em formato HAR 1.2"
          className="flex h-7 items-center gap-1 rounded-md border border-line bg-canvas px-2 text-[11px] text-ink-secondary transition hover:border-accent-border hover:text-accent-text disabled:opacity-40"
        >
          <Download className="h-3 w-3" />
          HAR
        </button>

        <div className="flex items-center gap-1.5">
          <span className="font-mono text-[11px] text-ink-muted">
            {filteredEntries.length}/{entries.length}
          </span>
          <button
            type="button"
            onClick={() =>
              onClear(viewportFilter === 'ALL' ? undefined : viewportFilter)
            }
            className="flex h-7 items-center gap-1 rounded-md border border-line bg-canvas px-2 text-[11px] text-ink-secondary transition hover:border-err-border hover:text-err"
            title="Limpar log de requisições"
          >
            <Trash2 className="h-3 w-3" />
            Limpar
          </button>
        </div>
      </div>

      {/* Main Split: Request List + Detail Inspector */}
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {/* Request list */}
        <div className="flex min-h-[140px] flex-1 flex-col overflow-y-auto border-b border-line md:max-w-[50%] md:border-b-0 md:border-r">
          {filteredEntries.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
              <div className="text-xs font-medium text-ink-muted">
                Nenhuma requisição capturada
              </div>
              <div className="mt-1 max-w-xs text-[11px] text-ink-muted">
                Navegue em qualquer tela para monitorar APIs, headers, bodies e
                JWTs via CDP em tempo real.
              </div>
            </div>
          ) : (
            <div className="divide-y divide-line">
              {filteredEntries
                .slice()
                .reverse()
                .map((entry) => {
                  const isSelected = entry.id === selectedId;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      onClick={() => {
                        setSelectedId(entry.id);
                        setManualJwtResult(null);
                      }}
                      className={`flex w-full items-center gap-2 px-3 py-1.5 text-left transition ${
                        isSelected
                          ? 'bg-accent-soft text-ink'
                          : 'text-ink-secondary hover:bg-elevated/60'
                      }`}
                    >
                      <span
                        className={`w-12 shrink-0 rounded border px-1 py-0.5 text-center font-mono text-[10px] font-semibold ${getMethodBadgeClass(
                          entry.method,
                        )}`}
                      >
                        {entry.method}
                      </span>

                      <span
                        className={`w-10 shrink-0 rounded border px-1 py-0.5 text-center font-mono text-[10px] font-semibold ${getStatusBadgeClass(
                          entry.status,
                          entry.failed,
                        )}`}
                      >
                        {entry.failed ? 'ERR' : (entry.status ?? '…')}
                      </span>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span
                            className="truncate font-mono text-[11px] text-ink"
                            title={entry.url}
                          >
                            {entry.url}
                          </span>
                          {entry.mocked && (
                            <span
                              className="shrink-0 rounded border border-warn-border bg-warn-bg px-1 py-[1px] font-mono text-[9px] font-bold text-warn"
                              title={
                                entry.mockRuleName
                                  ? `Interceptado pela regra: ${entry.mockRuleName}`
                                  : 'Interceptado via CDP Mock'
                              }
                            >
                              MOCK
                            </span>
                          )}
                          {entry.jwts.length > 0 && (
                            <span
                              className="flex shrink-0 items-center gap-0.5 rounded border border-accent-border bg-accent-soft px-1 py-[1px] font-mono text-[9px] font-bold text-accent-text"
                              title={`${entry.jwts.length} JWT(s) detectado(s)`}
                            >
                              <KeyRound className="h-2.5 w-2.5" />
                              JWT{entry.jwts.length > 1 ? `×${entry.jwts.length}` : ''}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex items-center gap-2 text-[10px] text-ink-muted">
                          <span>{entry.resourceType}</span>
                          <span>·</span>
                          <span className="font-mono">
                            {formatDuration(entry.durationMs)}
                          </span>
                          <span>·</span>
                          <span className="font-mono">
                            {formatBytes(entry.encodedDataLength)}
                          </span>
                          {viewports.length > 1 && (
                            <>
                              <span>·</span>
                              <span className="truncate">
                                {viewportLabelMap.get(entry.viewportId) ??
                                  entry.viewportId}
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })}
            </div>
          )}
        </div>

        {/* Detail Pane */}
        <div className="flex min-h-[160px] flex-1 flex-col bg-canvas">
          {/* Sub-tabs + Action Bar (cURL, fetch, Replay, Mock) */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-line bg-surface px-2.5 py-1.5">
            <div className="flex items-center gap-1">
              {(
                [
                  { id: 'headers', label: 'Headers' },
                  { id: 'body', label: 'Preview / Body' },
                  {
                    id: 'jwt',
                    label: 'JWT Decoder',
                    badge: selectedEntry?.jwts.length || undefined,
                  },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setDetailTab(tab.id)}
                  className={`flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                    detailTab === tab.id
                      ? 'bg-elevated text-ink'
                      : 'text-ink-muted hover:bg-elevated/60 hover:text-ink'
                  }`}
                >
                  {tab.label}
                  {'badge' in tab && tab.badge ? (
                    <span className="rounded bg-accent-soft px-1 font-mono text-[10px] text-accent-text">
                      {tab.badge}
                    </span>
                  ) : null}
                </button>
              ))}
            </div>

            {selectedEntry && (
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  onClick={() =>
                    void handleCopy('curl', toCurlCommand(selectedEntry))
                  }
                  title="Copiar comando cURL"
                  className="flex items-center gap-1 rounded border border-line bg-canvas px-2 py-0.5 text-[10px] font-medium text-ink-secondary transition hover:border-accent-border hover:text-accent-text"
                >
                  {copiedKey === 'curl' ? (
                    <>
                      <Check className="h-3 w-3 text-ok" />
                      cURL!
                    </>
                  ) : (
                    <>
                      <Terminal className="h-3 w-3" />
                      cURL
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() =>
                    void handleCopy('fetch', toFetchSnippet(selectedEntry))
                  }
                  title="Copiar snippet JavaScript fetch()"
                  className="flex items-center gap-1 rounded border border-line bg-canvas px-2 py-0.5 text-[10px] font-medium text-ink-secondary transition hover:border-accent-border hover:text-accent-text"
                >
                  {copiedKey === 'fetch' ? (
                    <>
                      <Check className="h-3 w-3 text-ok" />
                      fetch!
                    </>
                  ) : (
                    <>
                      <Code2 className="h-3 w-3" />
                      fetch()
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => onOpenReplayModal(selectedEntry)}
                  title="Editar e reenviar esta requisição na sessão isolada"
                  className="flex items-center gap-1 rounded border border-accent-border bg-accent-soft px-2 py-0.5 text-[10px] font-medium text-accent-text transition hover:opacity-85"
                >
                  <Play className="h-3 w-3" />
                  Replay
                </button>

                <button
                  type="button"
                  onClick={() => onCreateMockFromEntry(selectedEntry)}
                  title="Criar regra de Mock CDP a partir desta requisição"
                  className="flex items-center gap-1 rounded border border-warn-border bg-warn-bg px-2 py-0.5 text-[10px] font-medium text-warn transition hover:opacity-85"
                >
                  <Wand2 className="h-3 w-3" />
                  Mock
                </button>
              </div>
            )}
          </div>

          {/* Sub-tab Body */}
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            {detailTab === 'headers' &&
              (!selectedEntry ? (
                <div className="flex h-full items-center justify-center text-xs text-ink-muted">
                  Selecione uma requisição à esquerda para inspecionar headers e
                  payload.
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="rounded-lg border border-line bg-surface p-3">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                        Resumo
                      </span>
                      <span className="font-mono text-[10px] text-ink-muted">
                        {formatTimeShort(selectedEntry.startedAt)}
                      </span>
                    </div>
                    <dl className="grid grid-cols-[90px_1fr] gap-y-1 text-[11px]">
                      <dt className="text-ink-muted">URL</dt>
                      <dd className="break-all font-mono text-ink">
                        {selectedEntry.url}
                      </dd>
                      <dt className="text-ink-muted">Método</dt>
                      <dd className="font-mono text-ink">
                        {selectedEntry.method}
                      </dd>
                      <dt className="text-ink-muted">Status</dt>
                      <dd className="font-mono text-ink">
                        {selectedEntry.failed
                          ? `FAILED — ${selectedEntry.errorText ?? 'Erro de rede'}`
                          : `${selectedEntry.status ?? 'Pendente'} ${selectedEntry.statusText ?? ''}`}
                      </dd>
                      <dt className="text-ink-muted">Tipo / MIME</dt>
                      <dd className="font-mono text-ink-secondary">
                        {selectedEntry.resourceType}
                        {selectedEntry.mimeType
                          ? ` (${selectedEntry.mimeType})`
                          : ''}
                      </dd>
                      <dt className="text-ink-muted">Tempo / Tam.</dt>
                      <dd className="font-mono text-ink-secondary">
                        {formatDuration(selectedEntry.durationMs)} ·{' '}
                        {formatBytes(selectedEntry.encodedDataLength)}
                      </dd>
                      {selectedEntry.mocked && (
                        <>
                          <dt className="text-warn">CDP Mock</dt>
                          <dd className="font-mono text-warn">
                            {selectedEntry.mockRuleName ??
                              selectedEntry.mockRuleId ??
                              'Regra ativa'}
                          </dd>
                        </>
                      )}
                    </dl>
                  </div>

                  <div>
                    <h4 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                      Response Headers ({selectedEntry.responseHeaders.length})
                    </h4>
                    {selectedEntry.responseHeaders.length === 0 ? (
                      <div className="rounded border border-line bg-surface px-3 py-2 text-[11px] text-ink-muted">
                        Sem response headers registrados.
                      </div>
                    ) : (
                      <div className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-surface">
                        {selectedEntry.responseHeaders.map((h, i) => (
                          <div
                            key={`${h.name}-${i}`}
                            className="grid grid-cols-[minmax(120px,35%)_1fr] gap-2 px-3 py-1.5 font-mono text-[11px]"
                          >
                            <span className="truncate font-semibold text-accent-text">
                              {h.name}
                            </span>
                            <span className="break-all text-ink-secondary">
                              {h.value}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div>
                    <h4 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                      Request Headers ({selectedEntry.requestHeaders.length})
                    </h4>
                    {selectedEntry.requestHeaders.length === 0 ? (
                      <div className="rounded border border-line bg-surface px-3 py-2 text-[11px] text-ink-muted">
                        Sem request headers registrados.
                      </div>
                    ) : (
                      <div className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-surface">
                        {selectedEntry.requestHeaders.map((h, i) => (
                          <div
                            key={`${h.name}-${i}`}
                            className="grid grid-cols-[minmax(120px,35%)_1fr] gap-2 px-3 py-1.5 font-mono text-[11px]"
                          >
                            <span className="truncate font-semibold text-ink-secondary">
                              {h.name}
                            </span>
                            <span className="break-all text-ink-muted">
                              {h.value}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {selectedEntry.requestPostData && (
                    <div>
                      <h4 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                        Request Payload
                      </h4>
                      <pre className="overflow-x-auto rounded-lg border border-line bg-surface p-3 font-mono text-[11px] text-ink">
                        {formattedPostData.formatted}
                      </pre>
                    </div>
                  )}
                </div>
              ))}

            {detailTab === 'body' &&
              (!selectedEntry ? (
                <div className="flex h-full items-center justify-center text-xs text-ink-muted">
                  Selecione uma requisição para visualizar o corpo da resposta.
                </div>
              ) : !selectedEntry.responseBodyPreview ? (
                <div className="flex h-full flex-col items-center justify-center gap-1 text-center text-xs text-ink-muted">
                  <span>Sem preview de corpo disponível para esta requisição.</span>
                  <span className="text-[11px] text-ink-subtle">
                    Respostas binárias, vazias (204/304) ou em andamento não
                    possuem texto capturado.
                  </span>
                </div>
              ) : (
                <div className="flex h-full flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-[11px]">
                      {formattedBody.isJson && (
                        <span className="rounded border border-ok-border bg-ok-bg px-1.5 py-0.5 font-mono text-[10px] text-ok">
                          JSON Formatado
                        </span>
                      )}
                      {selectedEntry.responseBodyTruncated && (
                        <span className="rounded border border-warn-border bg-warn-bg px-1.5 py-0.5 text-[10px] text-warn">
                          Preview truncado por limite de memória
                        </span>
                      )}
                      {selectedEntry.responseBodyBase64 && (
                        <span className="rounded border border-line-strong bg-elevated px-1.5 py-0.5 font-mono text-[10px] text-ink-secondary">
                          Base64
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        void handleCopy('body', formattedBody.formatted)
                      }
                      className="flex items-center gap-1 rounded border border-line bg-surface px-2 py-1 text-[11px] text-ink-secondary transition hover:border-accent-border hover:text-accent-text"
                    >
                      {copiedKey === 'body' ? (
                        <>
                          <Check className="h-3 w-3 text-ok" />
                          Copiado
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          Copiar
                        </>
                      )}
                    </button>
                  </div>
                  <pre className="min-h-0 flex-1 overflow-auto rounded-lg border border-line bg-surface p-3 font-mono text-[11px] leading-relaxed text-ink whitespace-pre-wrap break-words">
                    {formattedBody.formatted}
                  </pre>
                </div>
              ))}

            {detailTab === 'jwt' && (
              <div className="space-y-3">
                {selectedEntry && selectedEntry.jwts.length > 0 && (
                  <div className="rounded-lg border border-accent-border bg-accent-soft p-2.5">
                    <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-accent-text">
                      <span className="flex items-center gap-1.5">
                        <KeyRound className="h-3.5 w-3.5 text-accent-text" />
                        JWTs extraídos da requisição selecionada (
                        {selectedEntry.jwts.length})
                      </span>
                      {manualJwtResult && (
                        <button
                          type="button"
                          onClick={() => setManualJwtResult(null)}
                          className="text-[10px] text-accent-text hover:underline"
                        >
                          Voltar aos JWTs da requisição
                        </button>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {selectedEntry.jwts.map((jwt, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => {
                            setManualJwtResult(null);
                            setSelectedJwtIdx(idx);
                          }}
                          className={`rounded border px-2 py-1 font-mono text-[10px] transition ${
                            !manualJwtResult && selectedJwtIdx === idx
                              ? 'border-accent-border bg-accent-soft text-accent-text'
                              : 'border-line bg-surface text-ink-secondary hover:border-line-strong'
                          }`}
                        >
                          #{idx + 1} {jwt.source ?? 'token'} (
                          {jwt.algorithm ?? '?'})
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <form
                  onSubmit={handleManualDecode}
                  className="rounded-lg border border-line bg-surface p-2.5"
                >
                  <div className="mb-1.5 flex items-center justify-between">
                    <label className="text-[11px] font-medium text-ink-secondary">
                      Decodificar JWT Manualmente
                    </label>
                    <button
                      type="submit"
                      disabled={decodingJwt || !manualJwtInput.trim()}
                      className="rounded bg-accent px-2.5 py-0.5 text-[11px] font-semibold text-accent-fg transition hover:bg-accent-hover disabled:opacity-40"
                    >
                      {decodingJwt ? 'Decodificando...' : 'Decodificar'}
                    </button>
                  </div>
                  <textarea
                    rows={2}
                    value={manualJwtInput}
                    onChange={(e) => setManualJwtInput(e.target.value)}
                    placeholder="Cole aqui qualquer JWT (eyJhbGciOi... ou Bearer eyJ...)"
                    spellCheck={false}
                    className="w-full rounded border border-line bg-canvas p-2 font-mono text-[11px] text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
                  />
                  {manualJwtError && (
                    <div className="mt-1.5 text-[11px] text-err">
                      {manualJwtError}
                    </div>
                  )}
                </form>

                {activeJwtToDisplay ? (
                  <div className="space-y-3 rounded-lg border border-line bg-surface p-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 rounded border border-warn-border bg-warn-bg px-2 py-0.5 text-[10px] font-semibold text-warn">
                        <ShieldAlert className="h-3 w-3 text-warn" />
                        Assinatura não verificada localmente
                      </span>

                      {activeJwtToDisplay.valid ? (
                        <>
                          {activeJwtToDisplay.algorithm && (
                            <span className="rounded border border-line-strong bg-elevated px-2 py-0.5 font-mono text-[10px] text-ink">
                              alg: {activeJwtToDisplay.algorithm}
                            </span>
                          )}
                          {activeJwtToDisplay.isExpired ? (
                            <span className="rounded border border-err-border bg-err-bg px-2 py-0.5 text-[10px] font-semibold text-err">
                              Expirado
                            </span>
                          ) : activeJwtToDisplay.isNotYetValid ? (
                            <span className="rounded border border-warn-border bg-warn-bg px-2 py-0.5 text-[10px] font-semibold text-warn">
                              Ainda não válido (nbf)
                            </span>
                          ) : (
                            <span className="rounded border border-ok-border bg-ok-bg px-2 py-0.5 text-[10px] font-semibold text-ok">
                              Estrutura válida
                            </span>
                          )}
                        </>
                      ) : (
                        <span className="rounded border border-err-border bg-err-bg px-2 py-0.5 text-[10px] font-semibold text-err">
                          Token inválido
                        </span>
                      )}
                    </div>

                    {activeJwtToDisplay.isAlgNone && (
                      <div className="flex items-start gap-2 rounded-lg border border-err-border bg-err-bg px-3 py-2 text-xs text-err">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-err" />
                        <div>
                          <div className="font-semibold text-err">
                            Alerta Crítico: algoritmo &quot;none&quot; detectado!
                          </div>
                          <div className="mt-0.5 text-[11px] text-err">
                            Este JWT declara{' '}
                            <code className="font-mono">alg: none</code> e não
                            possui assinatura criptográfica. Nunca aceite tokens
                            sem assinatura no backend.
                          </div>
                        </div>
                      </div>
                    )}

                    {!activeJwtToDisplay.valid && activeJwtToDisplay.error && (
                      <div className="rounded border border-err-border bg-err-bg px-3 py-2 text-xs text-err">
                        {activeJwtToDisplay.error}
                      </div>
                    )}

                    {activeJwtToDisplay.valid && (
                      <>
                        <div className="grid grid-cols-1 gap-2 rounded-lg border border-line bg-canvas p-2.5 text-[11px] sm:grid-cols-3">
                          <div>
                            <div className="text-[10px] uppercase text-ink-muted">
                              Emitido em (iat)
                            </div>
                            <div className="mt-0.5 font-mono text-ink">
                              {formatDateTimeIso(activeJwtToDisplay.issuedAt)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[10px] uppercase text-ink-muted">
                              Expira em (exp)
                            </div>
                            <div
                              className={`mt-0.5 font-mono ${
                                activeJwtToDisplay.isExpired
                                  ? 'text-err'
                                  : 'text-ok'
                              }`}
                            >
                              {formatDateTimeIso(activeJwtToDisplay.expiresAt)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[10px] uppercase text-ink-muted">
                              Válido a partir (nbf)
                            </div>
                            <div className="mt-0.5 font-mono text-ink">
                              {formatDateTimeIso(activeJwtToDisplay.notBefore)}
                            </div>
                          </div>
                        </div>

                        {activeJwtToDisplay.warnings.length > 0 && (
                          <div className="space-y-1">
                            {activeJwtToDisplay.warnings.map((w, i) => (
                              <div
                                key={i}
                                className="flex items-center gap-1.5 text-[11px] text-warn"
                              >
                                <AlertTriangle className="h-3 w-3 shrink-0" />
                                <span>{w}</span>
                              </div>
                            ))}
                          </div>
                        )}

                        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                          <div>
                            <div className="mb-1 flex items-center justify-between">
                              <span className="text-[10px] font-semibold uppercase tracking-wider text-ink-muted">
                                Header JSON
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  void handleCopy(
                                    'jwt-header',
                                    JSON.stringify(
                                      activeJwtToDisplay.header,
                                      null,
                                      2,
                                    ),
                                  )
                                }
                                className="text-[10px] text-ink-muted hover:text-accent-text"
                              >
                                {copiedKey === 'jwt-header'
                                  ? 'Copiado!'
                                  : 'Copiar'}
                              </button>
                            </div>
                            <pre className="overflow-x-auto rounded-lg border border-line bg-canvas p-2.5 font-mono text-[11px] text-accent-text">
                              {JSON.stringify(activeJwtToDisplay.header, null, 2)}
                            </pre>
                          </div>

                          <div>
                            <div className="mb-1 flex items-center justify-between">
                              <span className="text-[10px] font-semibold uppercase tracking-wider text-ink-muted">
                                Payload JSON
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  void handleCopy(
                                    'jwt-payload',
                                    JSON.stringify(
                                      activeJwtToDisplay.payload,
                                      null,
                                      2,
                                    ),
                                  )
                                }
                                className="text-[10px] text-ink-muted hover:text-accent-text"
                              >
                                {copiedKey === 'jwt-payload'
                                  ? 'Copiado!'
                                  : 'Copiar'}
                              </button>
                            </div>
                            <pre className="overflow-x-auto rounded-lg border border-line bg-canvas p-2.5 font-mono text-[11px] text-ok">
                              {JSON.stringify(activeJwtToDisplay.payload, null, 2)}
                            </pre>
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                ) : (
                  <div className="rounded-lg border border-dashed border-line p-6 text-center text-xs text-ink-muted">
                    Selecione uma requisição com badge{' '}
                    <span className="font-mono text-accent-text">JWT</span> ou cole
                    um token acima para inspecionar header, payload e expiração.
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
