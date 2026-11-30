import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Download,
  Edit3,
  Network,
  Plus,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Upload,
  Zap,
} from 'lucide-react';
import type {
  MockRule,
  Profile,
  ProxyConfig,
  ProxyMode,
  ViewportState,
} from '@shared/types';
import { validateProxyConfig } from '@shared/ipc';
import { getMethodBadgeClass, getStatusBadgeClass } from '../utils/format';
import { DarkSelect } from './DarkSelect';

export interface ProxyMockTabProps {
  mockRules: MockRule[];
  profiles: Profile[];
  viewports: ViewportState[];
  activeProfileId: string;
  onOpenNewMockModal: () => void;
  onOpenEditMockModal: (rule: MockRule) => void;
  onOpenImportMocksModal: () => void;
  onExportMockRules: () => void;
  onToggleMockRule: (ruleId: string, enabled: boolean) => void;
  onMoveMockRule: (ruleId: string, direction: 'up' | 'down') => void;
  onRemoveMockRule: (ruleId: string) => void;
  onClearMockHits: () => void;
  onApplyProfileProxy: (
    profileId: string,
    proxy: ProxyConfig,
  ) => Promise<Profile | null>;
}

export const ProxyMockTab: React.FC<ProxyMockTabProps> = ({
  mockRules,
  profiles,
  viewports,
  activeProfileId,
  onOpenNewMockModal,
  onOpenEditMockModal,
  onOpenImportMocksModal,
  onExportMockRules,
  onToggleMockRule,
  onMoveMockRule,
  onRemoveMockRule,
  onClearMockHits,
  onApplyProfileProxy,
}) => {
  const [selectedProfileId, setSelectedProfileId] = useState(activeProfileId);

  useEffect(() => {
    setSelectedProfileId(activeProfileId);
  }, [activeProfileId]);

  const targetProfile = useMemo(
    () =>
      profiles.find((p) => p.id === selectedProfileId) ??
      profiles.find((p) => p.id === activeProfileId) ??
      profiles[0] ??
      null,
    [profiles, selectedProfileId, activeProfileId],
  );

  const [mode, setMode] = useState<ProxyMode>(
    targetProfile?.proxy.mode ?? 'direct',
  );
  const [proxyRules, setProxyRules] = useState(
    targetProfile?.proxy.proxyRules ?? '',
  );
  const [pacScript, setPacScript] = useState(
    targetProfile?.proxy.pacScript ?? '',
  );
  const [proxyBypassRules, setProxyBypassRules] = useState(
    targetProfile?.proxy.proxyBypassRules ?? '<local>',
  );
  const [savingProxy, setSavingProxy] = useState(false);
  const [proxyFeedback, setProxyFeedback] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  // Value-based comparison prevents unrelated profile list events from wiping user edits
  const syncedSignatureRef = useRef<string>('');
  useEffect(() => {
    if (!targetProfile) return;
    const signature = [
      targetProfile.id,
      targetProfile.proxy.mode,
      targetProfile.proxy.proxyRules ?? '',
      targetProfile.proxy.pacScript ?? '',
      targetProfile.proxy.proxyBypassRules ?? '',
    ].join('|');

    if (signature !== syncedSignatureRef.current) {
      syncedSignatureRef.current = signature;
      setMode(targetProfile.proxy.mode);
      setProxyRules(targetProfile.proxy.proxyRules ?? '');
      setPacScript(targetProfile.proxy.pacScript ?? '');
      setProxyBypassRules(targetProfile.proxy.proxyBypassRules ?? '');
      setProxyFeedback(null);
    }
  }, [targetProfile]);

  const profileOptions = useMemo(
    () =>
      profiles.map((p) => ({
        value: p.id,
        label: p.name,
        sublabel: p.partition,
        badge: p.id === activeProfileId ? 'ATIVO' : undefined,
      })),
    [profiles, activeProfileId],
  );

  const profileNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of profiles) map.set(p.id, p.name);
    return map;
  }, [profiles]);

  const viewportNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const vp of viewports) map.set(vp.id, vp.label);
    return map;
  }, [viewports]);

  const totalHits = useMemo(
    () => mockRules.reduce((acc, r) => acc + r.hitCount, 0),
    [mockRules],
  );

  const handleSaveProxy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetProfile) return;
    setProxyFeedback(null);

    const candidate: ProxyConfig = {
      mode,
      proxyRules: mode === 'fixed_servers' ? proxyRules.trim() : undefined,
      pacScript: mode === 'pac_script' ? pacScript.trim() : undefined,
      proxyBypassRules: proxyBypassRules.trim() || undefined,
    };

    const check = validateProxyConfig(candidate);
    if (!check.ok) {
      setProxyFeedback({ ok: false, message: check.error });
      return;
    }

    setSavingProxy(true);
    try {
      await onApplyProfileProxy(targetProfile.id, check.value);
      setProxyFeedback({
        ok: true,
        message: `Proxy "${mode}" aplicado na partition ${targetProfile.partition}.`,
      });
    } catch (err) {
      setProxyFeedback({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSavingProxy(false);
    }
  };

  return (
    <div className="grid h-full min-h-0 grid-cols-1 divide-y divide-line overflow-y-auto bg-canvas lg:grid-cols-12 lg:divide-x lg:divide-y-0">
      {/* Left: CDP Fetch Mock Rules */}
      <section className="flex min-h-0 flex-col lg:col-span-7">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-surface px-3.5 py-2.5">
          <div>
            <div className="flex items-center gap-2">
              <Zap className="h-3.5 w-3.5 text-warn" />
              <h4 className="text-xs font-semibold text-ink">
                Mock HTTP/HTTPS (CDP Fetch)
              </h4>
              <span className="inline-flex items-center gap-1 rounded border border-ok-border bg-ok-bg px-1.5 py-0.5 text-[10px] font-medium text-ok">
                <ShieldCheck className="h-2.5 w-2.5" />
                Persistente · Sem CA
              </span>
            </div>
            <p className="mt-0.5 text-[11px] text-ink-muted">
              Intercepta requisições antes da rede com suporte a Auto-CORS e
              prioridade ordenável.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {totalHits > 0 && (
              <button
                type="button"
                onClick={onClearMockHits}
                className="flex h-7 items-center gap-1 rounded-md border border-line bg-canvas px-2 text-[11px] text-ink-secondary hover:border-line-strong hover:text-ink"
                title="Zerar contadores de hits"
              >
                <RotateCcw className="h-3 w-3" />
                Hits ({totalHits})
              </button>
            )}
            <button
              type="button"
              onClick={onOpenImportMocksModal}
              title="Importar regras de mock via JSON"
              className="flex h-7 items-center gap-1 rounded-md border border-line bg-canvas px-2 text-[11px] text-ink-secondary transition hover:border-accent-border hover:text-accent-text"
            >
              <Upload className="h-3 w-3" />
              Importar
            </button>
            <button
              type="button"
              disabled={mockRules.length === 0}
              onClick={onExportMockRules}
              title="Exportar regras de mock em JSON"
              className="flex h-7 items-center gap-1 rounded-md border border-line bg-canvas px-2 text-[11px] text-ink-secondary transition hover:border-accent-border hover:text-accent-text disabled:opacity-40"
            >
              <Download className="h-3 w-3" />
              Exportar
            </button>
            <button
              type="button"
              onClick={onOpenNewMockModal}
              className="flex h-7 items-center gap-1 rounded-md bg-accent px-2.5 text-[11px] font-semibold text-accent-fg transition hover:bg-accent-hover"
            >
              <Plus className="h-3.5 w-3.5" />
              Nova Regra
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {mockRules.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-line p-8 text-center">
              <Zap className="mb-2 h-6 w-6 text-ink-subtle" />
              <div className="text-xs font-medium text-ink-secondary">
                Nenhuma regra de mock configurada
              </div>
              <div className="mt-1 max-w-sm text-[11px] text-ink-muted">
                Simule respostas JSON, erros 401/500 ou latência em APIs HTTPS
                reais com Auto-CORS automático e persistência entre sessões.
              </div>
              <button
                type="button"
                onClick={onOpenNewMockModal}
                className="mt-3 flex items-center gap-1 rounded-lg border border-accent-border bg-accent-soft px-3 py-1.5 text-xs font-medium text-accent-text hover:opacity-85"
              >
                <Plus className="h-3.5 w-3.5" />
                Criar primeira regra
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              {mockRules.map((rule, idx) => (
                <div
                  key={rule.id}
                  className={`rounded-xl border p-3 transition ${
                    rule.enabled
                      ? 'border-line-strong bg-surface'
                      : 'border-line bg-canvas opacity-65'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-start gap-2.5">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={rule.enabled}
                        onClick={() => onToggleMockRule(rule.id, !rule.enabled)}
                        title={rule.enabled ? 'Desativar regra' : 'Ativar regra'}
                        className={`mt-0.5 flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition ${
                          rule.enabled ? 'bg-ok-solid' : 'bg-line-strong'
                        }`}
                      >
                        <span
                          className={`h-4 w-4 rounded-full bg-white shadow transition-transform ${
                            rule.enabled ? 'translate-x-4' : 'translate-x-0'
                          }`}
                        />
                      </button>

                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-[10px] text-ink-muted">
                            #{idx + 1}
                          </span>
                          <span className="text-xs font-semibold text-ink">
                            {rule.name}
                          </span>
                          <span
                            className={`rounded border px-1.5 py-[1px] font-mono text-[10px] font-semibold ${getMethodBadgeClass(
                              rule.method,
                            )}`}
                          >
                            {rule.method}
                          </span>
                          <span
                            className={`rounded border px-1.5 py-[1px] font-mono text-[10px] font-semibold ${getStatusBadgeClass(
                              rule.statusCode,
                            )}`}
                          >
                            {rule.statusCode}
                          </span>
                          <span className="rounded bg-elevated px-1.5 py-[1px] font-mono text-[10px] text-ink-muted">
                            {rule.matchType}
                          </span>
                          {rule.autoCors && (
                            <span className="rounded border border-accent-border bg-accent-soft px-1.5 py-[1px] font-mono text-[9px] font-semibold text-accent-text">
                              Auto-CORS
                            </span>
                          )}
                          {rule.delayMs > 0 && (
                            <span className="rounded bg-elevated px-1.5 py-[1px] font-mono text-[10px] text-warn">
                              +{rule.delayMs}ms
                            </span>
                          )}
                          {rule.viewportId && (
                            <span className="rounded bg-elevated px-1.5 py-[1px] text-[9px] text-ink-secondary">
                              Tela: {viewportNameMap.get(rule.viewportId) ?? rule.viewportId}
                            </span>
                          )}
                          {rule.profileId && (
                            <span className="rounded bg-ok-bg px-1.5 py-[1px] text-[9px] text-ok">
                              Perfil: {profileNameMap.get(rule.profileId) ?? rule.profileId}
                            </span>
                          )}
                        </div>
                        <div
                          className="mt-1 truncate font-mono text-[11px] text-accent-text"
                          title={rule.urlPattern}
                        >
                          {rule.urlPattern}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-0.5">
                      <span
                        className={`mr-1 rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                          rule.hitCount > 0
                            ? 'border-warn-border bg-warn-bg text-warn'
                            : 'border-line bg-canvas text-ink-muted'
                        }`}
                        title="Número de requisições interceptadas"
                      >
                        {rule.hitCount} {rule.hitCount === 1 ? 'hit' : 'hits'}
                      </span>

                      {mockRules.length > 1 && (
                        <>
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => onMoveMockRule(rule.id, 'up')}
                            title="Aumentar prioridade (mover para cima)"
                            className="rounded p-1 text-ink-muted transition hover:bg-elevated hover:text-ink disabled:opacity-25"
                          >
                            <ArrowUp className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === mockRules.length - 1}
                            onClick={() => onMoveMockRule(rule.id, 'down')}
                            title="Diminuir prioridade (mover para baixo)"
                            className="rounded p-1 text-ink-muted transition hover:bg-elevated hover:text-ink disabled:opacity-25"
                          >
                            <ArrowDown className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}

                      <button
                        type="button"
                        onClick={() => onOpenEditMockModal(rule)}
                        title="Editar regra"
                        className="rounded p-1 text-ink-muted transition hover:bg-elevated hover:text-ink"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </button>

                      <button
                        type="button"
                        onClick={() => onRemoveMockRule(rule.id)}
                        title="Excluir regra"
                        className="rounded p-1 text-ink-muted transition hover:bg-err-bg hover:text-err"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Right: Per-Profile Proxy Configuration (session.setProxy) */}
      <section className="flex min-h-0 flex-col lg:col-span-5">
        <div className="shrink-0 border-b border-line bg-surface px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <Network className="h-3.5 w-3.5 text-accent-text" />
            <h4 className="text-xs font-semibold text-ink">
              Proxy por Perfil (session.setProxy)
            </h4>
          </div>
          <p className="mt-0.5 text-[11px] text-ink-muted">
            Isolado na partition do perfil — ideal para Burp Suite, OWASP ZAP ou
            SOCKS5 sem afetar o SO.
          </p>
        </div>

        <form
          onSubmit={handleSaveProxy}
          className="min-h-0 flex-1 space-y-3.5 overflow-y-auto p-3.5"
        >
          <div>
            <label className="mb-1 block text-[11px] font-medium text-ink-secondary">
              Perfil Alvo
            </label>
            <DarkSelect
              value={targetProfile?.id ?? ''}
              options={profileOptions}
              onChange={setSelectedProfileId}
              overlayId="proxy-profile-select"
              className="h-8 w-full"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-ink-secondary">
              Modo de Proxy
            </label>
            <div className="grid grid-cols-2 gap-1.5">
              {(
                [
                  { id: 'direct', label: 'Direto (sem proxy)' },
                  { id: 'fixed_servers', label: 'Servidor Fixo' },
                  { id: 'pac_script', label: 'PAC Script' },
                  { id: 'system', label: 'Proxy do Sistema' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setMode(opt.id)}
                  className={`rounded-lg border px-2.5 py-1.5 text-left text-[11px] font-medium transition ${
                    mode === opt.id
                      ? 'border-accent-border bg-accent-soft text-accent-text'
                      : 'border-line bg-surface text-ink-muted hover:border-line-strong hover:text-ink'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {mode === 'fixed_servers' && (
            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="text-[11px] font-medium text-ink-secondary">
                  Proxy Server Rules
                </label>
                <div className="flex gap-1 text-[10px]">
                  <button
                    type="button"
                    onClick={() =>
                      setProxyRules(
                        'http=127.0.0.1:8080;https=127.0.0.1:8080',
                      )
                    }
                    className="rounded bg-elevated px-1.5 py-0.5 text-accent-text hover:bg-line"
                  >
                    Burp/ZAP :8080
                  </button>
                  <button
                    type="button"
                    onClick={() => setProxyRules('socks5://127.0.0.1:1080')}
                    className="rounded bg-elevated px-1.5 py-0.5 text-accent-text hover:bg-line"
                  >
                    SOCKS5 :1080
                  </button>
                </div>
              </div>
              <input
                type="text"
                value={proxyRules}
                onChange={(e) => setProxyRules(e.target.value)}
                placeholder="http=127.0.0.1:8080;https=127.0.0.1:8080"
                className="w-full rounded-lg border border-line bg-surface px-3 py-1.5 font-mono text-xs text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
              />
            </div>
          )}

          {mode === 'pac_script' && (
            <div>
              <label className="mb-1 block text-[11px] font-medium text-ink-secondary">
                PAC Script URL
              </label>
              <input
                type="text"
                value={pacScript}
                onChange={(e) => setPacScript(e.target.value)}
                placeholder="http://localhost:8080/proxy.pac"
                className="w-full rounded-lg border border-line bg-surface px-3 py-1.5 font-mono text-xs text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
              />
            </div>
          )}

          {(mode === 'fixed_servers' || mode === 'pac_script') && (
            <div>
              <label className="mb-1 block text-[11px] font-medium text-ink-secondary">
                Bypass Rules (opcional)
              </label>
              <input
                type="text"
                value={proxyBypassRules}
                onChange={(e) => setProxyBypassRules(e.target.value)}
                placeholder="<local>;localhost;127.0.0.1"
                className="w-full rounded-lg border border-line bg-surface px-3 py-1.5 font-mono text-xs text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
              />
            </div>
          )}

          {proxyFeedback && (
            <div
              className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
                proxyFeedback.ok
                  ? 'border-ok-border bg-ok-bg text-ok'
                  : 'border-err-border bg-err-bg text-err'
              }`}
            >
              {proxyFeedback.ok ? (
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ok" />
              ) : (
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-err" />
              )}
              <span>{proxyFeedback.message}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={!targetProfile || savingProxy}
            className="w-full rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-accent-fg transition hover:bg-accent-hover disabled:opacity-40"
          >
            {savingProxy ? 'Aplicando Proxy...' : 'Aplicar Proxy no Perfil'}
          </button>
        </form>
      </section>
    </div>
  );
};
