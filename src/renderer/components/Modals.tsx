import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AppWindow,
  CheckCircle2,
  Clock,
  Code2,
  Database,
  ExternalLink,
  Globe,
  Play,
  Plus,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  VIEWPORT_PRESETS,
  type CreateMockRuleInput,
  type CreateProfileInput,
  type CreateViewportInput,
  type InstalledWebApp,
  type InstallWebAppInput,
  type MockHttpMethod,
  type MockMatchType,
  type MockRule,
  type NetworkEntry,
  type NetworkHeader,
  type Profile,
  type ProfileKind,
  type ProxyMode,
  type ReplayRequestInput,
  type ReplayRequestResult,
  type ViewportState,
} from '@shared/types';
import {
  validateCreateViewportInput,
  validateInstallWebAppInput,
  validateMockRuleInput,
  validateProfileInput,
  validateReplayRequestInput,
} from '@shared/ipc';
import {
  formatDuration,
  formatJsonPretty,
  getStatusBadgeClass,
} from '../utils/format';
import { DarkSelect } from './DarkSelect';

interface ModalShellProps {
  title: string;
  subtitle?: string;
  maxWidthClass?: string;
  onClose: () => void;
  children: React.ReactNode;
}

const ModalShell: React.FC<ModalShellProps> = ({
  title,
  subtitle,
  maxWidthClass = 'max-w-lg',
  onClose,
  children,
}) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center modal-backdrop p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`flex max-h-[90vh] w-full flex-col overflow-hidden rounded-xl border border-line-strong bg-surface surface-modal ${maxWidthClass}`}
      >
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-3.5">
          <div>
            <h3 className="text-sm font-semibold text-ink">{title}</h3>
            {subtitle && (
              <p className="mt-0.5 text-xs text-ink-muted">{subtitle}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-ink-muted transition hover:bg-elevated hover:text-ink"
            title="Fechar (Esc)"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="overflow-y-auto px-5 py-4">{children}</div>
      </div>
    </div>
  );
};

// ============================================================================
// New Profile Modal
// ============================================================================

export interface NewProfileModalProps {
  onClose: () => void;
  onSubmit: (
    input: CreateProfileInput,
    activateImmediately: boolean,
  ) => Promise<void>;
}

const PROXY_MODE_OPTIONS: Array<{ value: ProxyMode; label: string }> = [
  { value: 'direct', label: 'Direto (sem proxy)' },
  { value: 'fixed_servers', label: 'Servidor Fixo (Burp/ZAP/SOCKS)' },
  { value: 'pac_script', label: 'PAC Script URL' },
  { value: 'system', label: 'Proxy do Sistema' },
];

export const NewProfileModal: React.FC<NewProfileModalProps> = ({
  onClose,
  onSubmit,
}) => {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<ProfileKind>('persist');
  const [proxyMode, setProxyMode] = useState<ProxyMode>('direct');
  const [proxyRules, setProxyRules] = useState('');
  const [pacScript, setPacScript] = useState('');
  const [bypassRules, setBypassRules] = useState('<local>');
  const [activateImmediately, setActivateImmediately] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const payload: CreateProfileInput = {
      name: name.trim(),
      kind,
      proxy: {
        mode: proxyMode,
        proxyRules: proxyMode === 'fixed_servers' ? proxyRules.trim() : undefined,
        pacScript: proxyMode === 'pac_script' ? pacScript.trim() : undefined,
        proxyBypassRules: bypassRules.trim() || undefined,
      },
    };

    const check = validateProfileInput(payload);
    if (!check.ok) {
      setError(check.error);
      return;
    }

    setSubmitting(true);
    try {
      await onSubmit(check.value, activateImmediately);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalShell
      title="Novo Perfil Isolado"
      subtitle="Cria uma partition Electron independente com cookies, storages, cache e proxy próprios."
      onClose={onClose}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label className="mb-1 block text-xs font-medium text-ink-secondary">
            Nome do Perfil
          </label>
          <input
            type="text"
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Ex: Staging QA, Admin Auth, Pentest Burp..."
            className="w-full rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
          />
        </div>

        <div>
          <label className="mb-1.5 block text-xs font-medium text-ink-secondary">
            Tipo de Armazenamento da Partition
          </label>
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => setKind('persist')}
              className={`flex flex-col items-start rounded-lg border p-3 text-left transition ${
                kind === 'persist'
                  ? 'border-ok-border bg-ok-bg'
                  : 'border-line bg-canvas hover:border-line-strong'
              }`}
            >
              <div className="flex items-center gap-1.5 text-xs font-semibold text-ok">
                <Database className="h-3.5 w-3.5" />
                Persistente
              </div>
              <div className="mt-1 font-mono text-[10px] text-ink-muted">
                persist:&lt;id&gt;
              </div>
              <div className="mt-1 text-[11px] text-ink-muted">
                Salva cookies e logins isolados em disco entre sessões.
              </div>
            </button>

            <button
              type="button"
              onClick={() => setKind('temp')}
              className={`flex flex-col items-start rounded-lg border p-3 text-left transition ${
                kind === 'temp'
                  ? 'border-warn-border bg-warn-bg'
                  : 'border-line bg-canvas hover:border-line-strong'
              }`}
            >
              <div className="flex items-center gap-1.5 text-xs font-semibold text-warn">
                <Clock className="h-3.5 w-3.5" />
                Efêmero RAM
              </div>
              <div className="mt-1 font-mono text-[10px] text-ink-muted">
                temp:&lt;id&gt;
              </div>
              <div className="mt-1 text-[11px] text-ink-muted">
                100% em memória. Descartado ao encerrar o NavEasy.
              </div>
            </button>
          </div>
        </div>

        <div className="space-y-3 rounded-lg border border-line bg-canvas p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-ink-secondary">
              Proxy Inicial (Opcional)
            </span>
            <DarkSelect
              value={proxyMode}
              options={PROXY_MODE_OPTIONS}
              onChange={setProxyMode}
              overlayId="modal-profile-proxy-mode"
              className="h-7 w-52"
            />
          </div>

          {proxyMode === 'fixed_servers' && (
            <div className="space-y-2">
              <input
                type="text"
                value={proxyRules}
                onChange={(e) => setProxyRules(e.target.value)}
                placeholder="http=127.0.0.1:8080;https=127.0.0.1:8080 ou socks5://127.0.0.1:1080"
                className="w-full rounded border border-line bg-surface px-2.5 py-1.5 font-mono text-xs text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
              />
              <input
                type="text"
                value={bypassRules}
                onChange={(e) => setBypassRules(e.target.value)}
                placeholder="Bypass rules (ex: <local>;*.internal)"
                className="w-full rounded border border-line bg-surface px-2.5 py-1.5 font-mono text-xs text-ink-secondary placeholder:text-ink-muted focus:border-accent focus:outline-none"
              />
            </div>
          )}

          {proxyMode === 'pac_script' && (
            <input
              type="text"
              value={pacScript}
              onChange={(e) => setPacScript(e.target.value)}
              placeholder="http://localhost:8080/proxy.pac"
              className="w-full rounded border border-line bg-surface px-2.5 py-1.5 font-mono text-xs text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
            />
          )}
        </div>

        <label className="flex cursor-pointer items-center gap-2 text-xs text-ink-secondary">
          <input
            type="checkbox"
            checked={activateImmediately}
            onChange={(e) => setActivateImmediately(e.target.checked)}
            className="h-3.5 w-3.5 rounded border-line-strong bg-canvas accent-accent"
          />
          Trocar imediatamente para este perfil após criar
        </label>

        {error && (
          <div className="flex items-start gap-2 rounded-lg border border-err-border bg-err-bg px-3 py-2 text-xs text-err">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-err" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-line px-3.5 py-1.5 text-xs font-medium text-ink-secondary transition hover:bg-elevated"
          >
            Cancelar
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-lg bg-accent px-4 py-1.5 text-xs font-semibold text-accent-fg transition hover:bg-accent-hover disabled:opacity-50"
          >
            {submitting ? 'Criando...' : 'Criar Perfil'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
};

// ============================================================================
// Custom / Edit Viewport Modal
// ============================================================================

export interface CustomViewportModalProps {
  defaultUrl?: string;
  editingViewport?: ViewportState | null;
  profiles?: Profile[];
  defaultProfileId?: string;
  onClose: () => void;
  onSubmit: (
    input: CreateViewportInput,
    editingViewportId?: string,
  ) => Promise<void>;
}

const CUSTOM_QUICK_SIZES = [
  { label: 'iPhone SE', w: 375, h: 667, dpr: 2, mobile: true, touch: true },
  { label: 'Pixel 8', w: 412, h: 915, dpr: 2.6, mobile: true, touch: true },
  { label: 'iPad Mini', w: 768, h: 1024, dpr: 2, mobile: true, touch: true },
  { label: 'Laptop 1280', w: 1280, h: 720, dpr: 1, mobile: false, touch: false },
  { label: 'FHD 1920', w: 1920, h: 1080, dpr: 1, mobile: false, touch: false },
];

export const CustomViewportModal: React.FC<CustomViewportModalProps> = ({
  defaultUrl,
  editingViewport,
  profiles = [],
  defaultProfileId,
  onClose,
  onSubmit,
}) => {
  const [label, setLabel] = useState(editingViewport?.label ?? 'Custom Device');
  const [width, setWidth] = useState(editingViewport?.width ?? 430);
  const [height, setHeight] = useState(editingViewport?.height ?? 932);
  const [dpr, setDpr] = useState(editingViewport?.deviceScaleFactor ?? 3);
  const [mobile, setMobile] = useState(editingViewport?.mobile ?? true);
  const [hasTouch, setHasTouch] = useState(editingViewport?.hasTouch ?? true);
  const [userAgent, setUserAgent] = useState(
    editingViewport?.userAgent ?? VIEWPORT_PRESETS.mobile.userAgent,
  );
  const [profileId, setProfileId] = useState(
    editingViewport?.profileId ?? defaultProfileId ?? '',
  );
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const profileOptions = useMemo(
    () =>
      profiles.map((p) => ({
        value: p.id,
        label: p.name,
        sublabel: p.partition,
        badge: p.kind === 'temp' ? 'RAM' : 'DISK',
      })),
    [profiles],
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const payload: CreateViewportInput = {
      preset: 'custom',
      label: label.trim() || `Custom (${width}×${height})`,
      width: Number(width),
      height: Number(height),
      deviceScaleFactor: Number(dpr),
      mobile,
      hasTouch,
      userAgent: userAgent.trim() || undefined,
      initialUrl: editingViewport ? undefined : defaultUrl || undefined,
      profileId: !editingViewport && profileId ? profileId : undefined,
      fluidMode: false,
    };

    const check = validateCreateViewportInput(payload);
    if (!check.ok) {
      setError(check.error);
      return;
    }

    setSubmitting(true);
    try {
      await onSubmit(check.value, editingViewport?.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalShell
      title={
        editingViewport
          ? `Editar Tela — ${editingViewport.label}`
          : 'Nova Tela Customizada'
      }
      subtitle="Configure largura, altura, DPR, emulação touch e User-Agent via CDP Emulation."
      onClose={onClose}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="flex flex-wrap gap-1.5">
          {CUSTOM_QUICK_SIZES.map((preset) => (
            <button
              key={preset.label}
              type="button"
              onClick={() => {
                setLabel(preset.label);
                setWidth(preset.w);
                setHeight(preset.h);
                setDpr(preset.dpr);
                setMobile(preset.mobile);
                setHasTouch(preset.touch);
                setUserAgent(
                  preset.mobile
                    ? VIEWPORT_PRESETS.mobile.userAgent
                    : VIEWPORT_PRESETS.desktop.userAgent,
                );
              }}
              className="rounded-md border border-line bg-canvas px-2 py-1 text-[11px] text-ink-secondary transition hover:border-accent-border hover:text-accent-text"
            >
              {preset.label}{' '}
              <span className="font-mono text-ink-muted">
                {preset.w}×{preset.h}
              </span>
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-ink-secondary">
              Rótulo da Tela
            </label>
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              className="w-full rounded-lg border border-line bg-canvas px-3 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
            />
          </div>

          {!editingViewport && profiles.length > 0 && (
            <div>
              <label className="mb-1 block text-xs font-medium text-ink-secondary">
                Perfil Isolado desta Tela
              </label>
              <DarkSelect
                value={profileId}
                options={profileOptions}
                onChange={setProfileId}
                overlayId="modal-viewport-profile"
                className="h-[30px] w-full"
              />
            </div>
          )}
        </div>

        <div className="grid grid-cols-3 gap-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-ink-secondary">
              Largura (px)
            </label>
            <input
              type="number"
              min={200}
              max={4096}
              value={width}
              onChange={(e) => setWidth(Number(e.target.value))}
              className="w-full rounded-lg border border-line bg-canvas px-3 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-ink-secondary">
              Altura (px)
            </label>
            <input
              type="number"
              min={200}
              max={4096}
              value={height}
              onChange={(e) => setHeight(Number(e.target.value))}
              className="w-full rounded-lg border border-line bg-canvas px-3 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-ink-secondary">
              DPR (0.5–4)
            </label>
            <input
              type="number"
              min={0.5}
              max={4}
              step={0.1}
              value={dpr}
              onChange={(e) => setDpr(Number(e.target.value))}
              className="w-full rounded-lg border border-line bg-canvas px-3 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
            />
          </div>
        </div>

        <div className="flex items-center gap-6">
          <label className="flex cursor-pointer items-center gap-2 text-xs text-ink-secondary">
            <input
              type="checkbox"
              checked={mobile}
              onChange={(e) => setMobile(e.target.checked)}
              className="h-3.5 w-3.5 accent-accent"
            />
            Emular dispositivo Mobile
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-xs text-ink-secondary">
            <input
              type="checkbox"
              checked={hasTouch}
              onChange={(e) => setHasTouch(e.target.checked)}
              className="h-3.5 w-3.5 accent-accent"
            />
            Ativar eventos Touch
          </label>
        </div>

        <div>
          <div className="mb-1 flex items-center justify-between">
            <label className="text-xs font-medium text-ink-secondary">
              User-Agent
            </label>
            <div className="flex gap-1.5 text-[10px]">
              <button
                type="button"
                onClick={() => setUserAgent(VIEWPORT_PRESETS.mobile.userAgent)}
                className="text-accent-text hover:underline"
              >
                Mobile UA
              </button>
              <span className="text-ink-subtle">·</span>
              <button
                type="button"
                onClick={() => setUserAgent(VIEWPORT_PRESETS.desktop.userAgent)}
                className="text-accent-text hover:underline"
              >
                Desktop UA
              </button>
            </div>
          </div>
          <textarea
            rows={2}
            value={userAgent}
            onChange={(e) => setUserAgent(e.target.value)}
            className="w-full rounded-lg border border-line bg-canvas px-3 py-1.5 font-mono text-[11px] text-ink focus:border-accent focus:outline-none"
          />
        </div>

        {error && (
          <div className="flex items-start gap-2 rounded-lg border border-err-border bg-err-bg px-3 py-2 text-xs text-err">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-err" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-line px-3.5 py-1.5 text-xs font-medium text-ink-secondary transition hover:bg-elevated"
          >
            Cancelar
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="flex items-center gap-1.5 rounded-lg bg-accent px-4 py-1.5 text-xs font-semibold text-accent-fg transition hover:bg-accent-hover disabled:opacity-50"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            {submitting
              ? 'Salvando...'
              : editingViewport
                ? 'Aplicar Alterações'
                : 'Adicionar Tela'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
};

// ============================================================================
// Mock Rule Modal (CDP Fetch — Auto-CORS + Scopes + Live JSON check)
// ============================================================================

export interface MockRuleModalProps {
  initialRule?: MockRule | null;
  prefill?: Partial<CreateMockRuleInput> | null;
  viewports: ViewportState[];
  profiles: Profile[];
  onClose: () => void;
  onSave: (input: CreateMockRuleInput, editingId?: string) => Promise<void>;
}

const HTTP_METHOD_OPTIONS: Array<{ value: MockHttpMethod; label: string }> = [
  { value: 'ALL', label: 'ALL' },
  { value: 'GET', label: 'GET' },
  { value: 'POST', label: 'POST' },
  { value: 'PUT', label: 'PUT' },
  { value: 'PATCH', label: 'PATCH' },
  { value: 'DELETE', label: 'DELETE' },
  { value: 'HEAD', label: 'HEAD' },
  { value: 'OPTIONS', label: 'OPTIONS' },
];

const MATCH_TYPE_OPTIONS: Array<{ value: MockMatchType; label: string }> = [
  { value: 'substring', label: 'Substring' },
  { value: 'glob', label: 'Glob (*)' },
  { value: 'regex', label: 'Regex' },
];

const QUICK_STATUS_CODES = [200, 201, 204, 400, 401, 403, 404, 500];

export const MockRuleModal: React.FC<MockRuleModalProps> = ({
  initialRule,
  prefill,
  viewports,
  profiles,
  onClose,
  onSave,
}) => {
  const [name, setName] = useState(initialRule?.name ?? prefill?.name ?? '');
  const [enabled, setEnabled] = useState(
    initialRule?.enabled ?? prefill?.enabled ?? true,
  );
  const [autoCors, setAutoCors] = useState(
    initialRule?.autoCors ?? prefill?.autoCors ?? true,
  );
  const [matchType, setMatchType] = useState<MockMatchType>(
    initialRule?.matchType ?? prefill?.matchType ?? 'substring',
  );
  const [urlPattern, setUrlPattern] = useState(
    initialRule?.urlPattern ?? prefill?.urlPattern ?? '',
  );
  const [method, setMethod] = useState<MockHttpMethod>(
    initialRule?.method ?? prefill?.method ?? 'GET',
  );
  const [statusCode, setStatusCode] = useState(
    initialRule?.statusCode ?? prefill?.statusCode ?? 200,
  );
  const [delayMs, setDelayMs] = useState(
    initialRule?.delayMs ?? prefill?.delayMs ?? 0,
  );
  const [scopeViewportId, setScopeViewportId] = useState(
    initialRule?.viewportId ?? prefill?.viewportId ?? '',
  );
  const [scopeProfileId, setScopeProfileId] = useState(
    initialRule?.profileId ?? prefill?.profileId ?? '',
  );
  const [headers, setHeaders] = useState<NetworkHeader[]>(
    initialRule?.responseHeaders?.length
      ? initialRule.responseHeaders
      : prefill?.responseHeaders?.length
        ? prefill.responseHeaders
        : [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }],
  );
  const [responseBody, setResponseBody] = useState(
    initialRule?.responseBody ??
      prefill?.responseBody ??
      '{\n  "mocked": true,\n  "status": "ok"\n}',
  );
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const viewportOptions = useMemo(
    () => [
      { value: '', label: 'Todas as telas' },
      ...viewports.map((vp) => ({
        value: vp.id,
        label: `${vp.label} (${vp.width}×${vp.height})`,
      })),
    ],
    [viewports],
  );

  const profileOptions = useMemo(
    () => [
      { value: '', label: 'Todos os perfis' },
      ...profiles.map((p) => ({
        value: p.id,
        label: p.name,
        sublabel: p.partition,
      })),
    ],
    [profiles],
  );

  const jsonStatus = useMemo(() => {
    const trimmed = responseBody.trim();
    if (!trimmed)
      return { valid: true, empty: true, error: null as string | null };
    try {
      JSON.parse(trimmed);
      return { valid: true, empty: false, error: null as string | null };
    } catch (err) {
      return {
        valid: false,
        empty: false,
        error: err instanceof Error ? err.message : 'JSON inválido',
      };
    }
  }, [responseBody]);

  const handleFormatJson = () => {
    try {
      const parsed = JSON.parse(responseBody);
      setResponseBody(JSON.stringify(parsed, null, 2));
    } catch {
      // Ignore if not valid JSON
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const cleanedHeaders = headers
      .map((h) => ({ name: h.name.trim(), value: h.value }))
      .filter((h) => h.name.length > 0);

    const payload: CreateMockRuleInput = {
      name: name.trim(),
      enabled,
      autoCors,
      matchType,
      urlPattern: urlPattern.trim(),
      method,
      statusCode: Number(statusCode),
      delayMs: Number(delayMs) || 0,
      responseHeaders: cleanedHeaders,
      responseBody,
      viewportId: scopeViewportId || undefined,
      profileId: scopeProfileId || undefined,
    };

    const check = validateMockRuleInput(payload);
    if (!check.ok) {
      setError(check.error);
      return;
    }

    setSubmitting(true);
    try {
      await onSave(check.value, initialRule?.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalShell
      title={initialRule ? 'Editar Regra de Mock CDP' : 'Nova Regra de Mock CDP'}
      subtitle="Intercepta HTTP/HTTPS diretamente via Chrome DevTools Protocol (Fetch) — persistida automaticamente."
      maxWidthClass="max-w-2xl"
      onClose={onClose}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-medium text-ink-secondary">
              Nome da Regra
            </label>
            <input
              type="text"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ex: Simular 401 em /api/me"
              className="w-full rounded-lg border border-line bg-canvas px-3 py-1.5 text-xs text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
            />
          </div>
          <div className="flex flex-col justify-end gap-1.5 pb-0.5">
            <label className="flex cursor-pointer items-center gap-2 text-xs text-ink-secondary">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="h-3.5 w-3.5 accent-ok-solid"
              />
              Regra ativa
            </label>
            <label
              className="flex cursor-pointer items-center gap-2 text-xs text-accent-text"
              title="Injeta automaticamente headers CORS (refletindo Origin) e responde preflight OPTIONS com 204"
            >
              <input
                type="checkbox"
                checked={autoCors}
                onChange={(e) => setAutoCors(e.target.checked)}
                className="h-3.5 w-3.5 accent-accent"
              />
              <ShieldCheck className="h-3.5 w-3.5 text-accent-text" />
              Auto-CORS + OPTIONS
            </label>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
          <div>
            <label className="mb-1 block text-xs font-medium text-ink-secondary">
              Método HTTP
            </label>
            <DarkSelect
              value={method}
              options={HTTP_METHOD_OPTIONS}
              onChange={setMethod}
              overlayId="modal-mock-method"
              className="h-[30px] w-full"
              mono
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-ink-secondary">
              Tipo de Match
            </label>
            <DarkSelect
              value={matchType}
              options={MATCH_TYPE_OPTIONS}
              onChange={setMatchType}
              overlayId="modal-mock-match-type"
              className="h-[30px] w-full"
            />
          </div>

          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-medium text-ink-secondary">
              Padrão de URL
            </label>
            <input
              type="text"
              value={urlPattern}
              onChange={(e) => setUrlPattern(e.target.value)}
              placeholder={
                matchType === 'glob'
                  ? 'https://api.exemplo.com/v1/users/*'
                  : matchType === 'regex'
                    ? '^https://.*/api/v[0-9]+/auth'
                    : '/api/v1/profile'
              }
              className="w-full rounded-lg border border-line bg-canvas px-3 py-1.5 font-mono text-xs text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
            />
          </div>
        </div>

        {/* Optional Viewport & Profile Scope */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-ink-muted">
              Escopo por Tela (Opcional)
            </label>
            <DarkSelect
              value={scopeViewportId}
              options={viewportOptions}
              onChange={setScopeViewportId}
              overlayId="modal-mock-scope-viewport"
              className="h-[30px] w-full"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-ink-muted">
              Escopo por Perfil (Opcional)
            </label>
            <DarkSelect
              value={scopeProfileId}
              options={profileOptions}
              onChange={setScopeProfileId}
              overlayId="modal-mock-scope-profile"
              className="h-[30px] w-full"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <div className="mb-1 flex items-center justify-between">
              <label className="text-xs font-medium text-ink-secondary">
                Status HTTP
              </label>
              <div className="flex flex-wrap gap-1">
                {QUICK_STATUS_CODES.map((code) => (
                  <button
                    key={code}
                    type="button"
                    onClick={() => setStatusCode(code)}
                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] transition ${
                      statusCode === code
                        ? 'bg-accent-soft text-accent-text ring-1 ring-accent-border'
                        : 'bg-canvas text-ink-muted hover:bg-elevated'
                    }`}
                  >
                    {code}
                  </button>
                ))}
              </div>
            </div>
            <input
              type="number"
              min={100}
              max={599}
              value={statusCode}
              onChange={(e) => setStatusCode(Number(e.target.value))}
              className="w-full rounded-lg border border-line bg-canvas px-3 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-ink-secondary">
              Latência / Delay (ms)
            </label>
            <input
              type="number"
              min={0}
              max={30000}
              step={50}
              value={delayMs}
              onChange={(e) => setDelayMs(Number(e.target.value))}
              className="w-full rounded-lg border border-line bg-canvas px-3 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
            />
          </div>
        </div>

        {/* Custom Response Headers */}
        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <label className="text-xs font-medium text-ink-secondary">
              Response Headers
            </label>
            <button
              type="button"
              onClick={() =>
                setHeaders((prev) => [...prev, { name: '', value: '' }])
              }
              className="flex items-center gap-1 rounded border border-line-strong bg-canvas px-2 py-0.5 text-[11px] text-ink-secondary hover:border-accent-border hover:text-accent-text"
            >
              <Plus className="h-3 w-3" />
              Header
            </button>
          </div>
          <div className="space-y-1.5">
            {headers.map((header, idx) => (
              <div key={idx} className="flex items-center gap-2">
                <input
                  type="text"
                  value={header.name}
                  onChange={(e) =>
                    setHeaders((prev) =>
                      prev.map((h, i) =>
                        i === idx ? { ...h, name: e.target.value } : h,
                      ),
                    )
                  }
                  placeholder="Header-Name"
                  className="w-2/5 rounded border border-line bg-canvas px-2.5 py-1 font-mono text-[11px] text-ink focus:border-accent focus:outline-none"
                />
                <input
                  type="text"
                  value={header.value}
                  onChange={(e) =>
                    setHeaders((prev) =>
                      prev.map((h, i) =>
                        i === idx ? { ...h, value: e.target.value } : h,
                      ),
                    )
                  }
                  placeholder="value"
                  className="flex-1 rounded border border-line bg-canvas px-2.5 py-1 font-mono text-[11px] text-ink focus:border-accent focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() =>
                    setHeaders((prev) => prev.filter((_, i) => i !== idx))
                  }
                  className="rounded p-1 text-ink-muted hover:bg-err-bg hover:text-err"
                  title="Remover header"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* Response Body JSON editor */}
        <div>
          <div className="mb-1 flex items-center justify-between gap-2">
            <label className="text-xs font-medium text-ink-secondary">
              Response Body (JSON / Texto)
            </label>
            <div className="flex items-center gap-2">
              {!jsonStatus.empty && (
                <span
                  className={`flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                    jsonStatus.valid
                      ? 'bg-ok-bg text-ok'
                      : 'bg-warn-bg text-warn'
                  }`}
                  title={jsonStatus.error ?? 'JSON sintaticamente válido'}
                >
                  {jsonStatus.valid ? (
                    <>
                      <CheckCircle2 className="h-3 w-3" />
                      JSON válido
                    </>
                  ) : (
                    <>
                      <AlertCircle className="h-3 w-3" />
                      Texto livre / JSON inválido
                    </>
                  )}
                </span>
              )}
              {jsonStatus.valid && !jsonStatus.empty && (
                <button
                  type="button"
                  onClick={handleFormatJson}
                  className="flex items-center gap-1 rounded border border-line bg-canvas px-2 py-0.5 text-[10px] text-ink-secondary hover:border-accent-border hover:text-accent-text"
                >
                  <Code2 className="h-3 w-3" />
                  Formatar
                </button>
              )}
            </div>
          </div>
          <textarea
            rows={6}
            value={responseBody}
            onChange={(e) => setResponseBody(e.target.value)}
            spellCheck={false}
            className="w-full rounded-lg border border-line bg-canvas p-3 font-mono text-xs text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
          />
        </div>

        {error && (
          <div className="flex items-start gap-2 rounded-lg border border-err-border bg-err-bg px-3 py-2 text-xs text-err">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-err" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-line px-3.5 py-1.5 text-xs font-medium text-ink-secondary transition hover:bg-elevated"
          >
            Cancelar
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-lg bg-accent px-4 py-1.5 text-xs font-semibold text-accent-fg transition hover:bg-accent-hover disabled:opacity-50"
          >
            {submitting
              ? 'Salvando...'
              : initialRule
                ? 'Salvar Alterações'
                : 'Criar Regra'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
};

// ============================================================================
// Replay / Edit & Resend Request Modal
// ============================================================================

export interface ReplayModalProps {
  entry: NetworkEntry;
  profiles: Profile[];
  onClose: () => void;
  onReplay: (input: ReplayRequestInput) => Promise<ReplayRequestResult>;
}

const REPLAY_METHOD_OPTIONS = [
  { value: 'GET', label: 'GET' },
  { value: 'POST', label: 'POST' },
  { value: 'PUT', label: 'PUT' },
  { value: 'PATCH', label: 'PATCH' },
  { value: 'DELETE', label: 'DELETE' },
  { value: 'HEAD', label: 'HEAD' },
  { value: 'OPTIONS', label: 'OPTIONS' },
];

export const ReplayModal: React.FC<ReplayModalProps> = ({
  entry,
  profiles,
  onClose,
  onReplay,
}) => {
  const [method, setMethod] = useState(
    REPLAY_METHOD_OPTIONS.some((m) => m.value === entry.method.toUpperCase())
      ? entry.method.toUpperCase()
      : 'GET',
  );
  const [url, setUrl] = useState(entry.url);
  const [profileId, setProfileId] = useState(entry.profileId);
  const [headers, setHeaders] = useState<NetworkHeader[]>(
    entry.requestHeaders
      .filter((h) => !h.name.startsWith(':') && h.name.toLowerCase() !== 'content-length')
      .map((h) => ({ ...h })),
  );
  const [body, setBody] = useState(entry.requestPostData ?? '');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ReplayRequestResult | null>(null);

  const profileOptions = useMemo(
    () =>
      profiles.map((p) => ({
        value: p.id,
        label: p.name,
        sublabel: p.partition,
      })),
    [profiles],
  );

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const payload: ReplayRequestInput = {
      viewportId: entry.viewportId,
      profileId: profileId || undefined,
      url: url.trim(),
      method,
      headers: headers.filter((h) => h.name.trim().length > 0),
      body: method !== 'GET' && method !== 'HEAD' && body.length > 0 ? body : undefined,
    };

    const check = validateReplayRequestInput(payload);
    if (!check.ok) {
      setError(check.error);
      return;
    }

    setSending(true);
    try {
      const res = await onReplay(check.value);
      setResult(res);
      if (!res.ok && res.error) {
        setError(res.error);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  const formattedResultBody = useMemo(
    () => formatJsonPretty(result?.responseBodyPreview),
    [result?.responseBodyPreview],
  );

  return (
    <ModalShell
      title="Replay / Editar & Reenviar Requisição"
      subtitle="Executa dentro da sessão isolada (preservando cookies, auth e proxy do perfil escolhido)."
      maxWidthClass="max-w-3xl"
      onClose={onClose}
    >
      <form onSubmit={handleSend} className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <DarkSelect
            value={method}
            options={REPLAY_METHOD_OPTIONS}
            onChange={setMethod}
            overlayId="modal-replay-method"
            className="h-8 w-28"
            mono
          />
          <input
            type="text"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            className="h-8 min-w-[240px] flex-1 rounded-lg border border-line bg-canvas px-3 font-mono text-xs text-ink focus:border-accent focus:outline-none"
          />
          {profiles.length > 0 && (
            <DarkSelect
              value={profileId}
              options={profileOptions}
              onChange={setProfileId}
              overlayId="modal-replay-profile"
              className="h-8 w-44"
            />
          )}
          <button
            type="submit"
            disabled={sending}
            className="flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-xs font-semibold text-accent-fg transition hover:bg-accent-hover disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            {sending ? 'Enviando...' : 'Enviar'}
          </button>
        </div>

        {/* Request Headers */}
        <div>
          <div className="mb-1 flex items-center justify-between">
            <span className="text-xs font-medium text-ink-secondary">
              Request Headers ({headers.length})
            </span>
            <button
              type="button"
              onClick={() =>
                setHeaders((prev) => [...prev, { name: '', value: '' }])
              }
              className="flex items-center gap-1 rounded border border-line-strong bg-canvas px-2 py-0.5 text-[10px] text-ink-secondary hover:border-accent-border"
            >
              <Plus className="h-3 w-3" />
              Header
            </button>
          </div>
          <div className="max-h-36 space-y-1 overflow-y-auto">
            {headers.map((h, idx) => (
              <div key={idx} className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={h.name}
                  onChange={(e) =>
                    setHeaders((prev) =>
                      prev.map((item, i) =>
                        i === idx ? { ...item, name: e.target.value } : item,
                      ),
                    )
                  }
                  placeholder="Header"
                  className="w-1/3 rounded border border-line bg-canvas px-2 py-1 font-mono text-[11px] text-ink focus:border-accent focus:outline-none"
                />
                <input
                  type="text"
                  value={h.value}
                  onChange={(e) =>
                    setHeaders((prev) =>
                      prev.map((item, i) =>
                        i === idx ? { ...item, value: e.target.value } : item,
                      ),
                    )
                  }
                  placeholder="Valor"
                  className="flex-1 rounded border border-line bg-canvas px-2 py-1 font-mono text-[11px] text-ink-secondary focus:border-accent focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() =>
                    setHeaders((prev) => prev.filter((_, i) => i !== idx))
                  }
                  className="rounded p-1 text-ink-muted hover:text-err"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* Body (for methods with body) */}
        {method !== 'GET' && method !== 'HEAD' && (
          <div>
            <label className="mb-1 block text-xs font-medium text-ink-secondary">
              Request Body
            </label>
            <textarea
              rows={4}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              spellCheck={false}
              className="w-full rounded-lg border border-line bg-canvas p-2.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
            />
          </div>
        )}

        {error && (
          <div className="flex items-start gap-2 rounded-lg border border-err-border bg-err-bg px-3 py-2 text-xs text-err">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-err" />
            <span>{error}</span>
          </div>
        )}

        {/* Replay Response */}
        {result && (
          <div className="space-y-2 rounded-xl border border-line bg-canvas p-3">
            <div className="flex items-center justify-between text-xs">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-ink-secondary">Resposta:</span>
                <span
                  className={`rounded border px-2 py-0.5 font-mono text-[11px] font-bold ${getStatusBadgeClass(
                    result.status,
                    !result.ok,
                  )}`}
                >
                  {result.status ?? 'ERR'} {result.statusText ?? ''}
                </span>
              </div>
              <span className="font-mono text-[11px] text-ink-muted">
                {formatDuration(result.durationMs)}
              </span>
            </div>
            {result.responseBodyPreview && (
              <pre className="max-h-52 overflow-auto rounded-lg border border-line bg-surface p-2.5 font-mono text-[11px] text-ink whitespace-pre-wrap break-words">
                {formattedResultBody.formatted}
              </pre>
            )}
          </div>
        )}
      </form>
    </ModalShell>
  );
};

// ============================================================================
// Import Mocks JSON Modal
// ============================================================================

export interface ImportMocksModalProps {
  onClose: () => void;
  onImport: (rawJson: string, mode: 'merge' | 'replace') => Promise<void>;
}

export const ImportMocksModal: React.FC<ImportMocksModalProps> = ({
  onClose,
  onImport,
}) => {
  const [rawJson, setRawJson] = useState('');
  const [mode, setMode] = useState<'merge' | 'replace'>('merge');
  const [error, setError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  const handleFilePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setRawJson(reader.result);
        setError(null);
      }
    };
    reader.readAsText(file);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rawJson.trim()) {
      setError('Cole um JSON válido de regras ou selecione um arquivo .json.');
      return;
    }
    setError(null);
    setImporting(true);
    try {
      await onImport(rawJson, mode);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  };

  return (
    <ModalShell
      title="Importar Regras de Mock (JSON)"
      subtitle="Importe um arquivo JSON exportado pelo NavEasy para compartilhar mocks com o time."
      onClose={onClose}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-line-strong bg-canvas px-3 py-1.5 text-xs font-medium text-ink transition hover:border-accent-border">
            <Upload className="h-3.5 w-3.5 text-accent-text" />
            Selecionar arquivo .json
            <input
              type="file"
              accept=".json,application/json"
              onChange={handleFilePick}
              className="hidden"
            />
          </label>

          <div className="flex items-center gap-1.5 rounded-lg border border-line bg-canvas p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setMode('merge')}
              className={`rounded px-2.5 py-1 font-medium transition ${
                mode === 'merge'
                  ? 'bg-accent-soft text-accent-text'
                  : 'text-ink-muted hover:text-ink'
              }`}
            >
              Mesclar
            </button>
            <button
              type="button"
              onClick={() => setMode('replace')}
              className={`rounded px-2.5 py-1 font-medium transition ${
                mode === 'replace'
                  ? 'bg-warn-bg text-warn'
                  : 'text-ink-muted hover:text-ink'
              }`}
            >
              Substituir tudo
            </button>
          </div>
        </div>

        <textarea
          rows={9}
          value={rawJson}
          onChange={(e) => setRawJson(e.target.value)}
          placeholder='[ { "name": "Mock API", "matchType": "substring", "urlPattern": "/api/v1", "method": "GET", "statusCode": 200, "responseBody": "{\"ok\":true}" } ]'
          spellCheck={false}
          className="w-full rounded-lg border border-line bg-canvas p-3 font-mono text-xs text-ink placeholder:text-ink-subtle focus:border-accent focus:outline-none"
        />

        {error && (
          <div className="flex items-start gap-2 rounded-lg border border-err-border bg-err-bg px-3 py-2 text-xs text-err">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-err" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-line px-3.5 py-1.5 text-xs font-medium text-ink-secondary hover:bg-elevated"
          >
            Cancelar
          </button>
          <button
            type="submit"
            disabled={importing}
            className="rounded-lg bg-accent px-4 py-1.5 text-xs font-semibold text-accent-fg hover:bg-accent-hover disabled:opacity-50"
          >
            {importing ? 'Importando...' : 'Importar Regras'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
};

// ============================================================================
// Web Apps Modal (Install Site as App + Manage Installed Apps)
// ============================================================================

export interface WebAppsModalProps {
  initialTab: 'install' | 'list';
  activeViewport: ViewportState | null;
  profiles: Profile[];
  activeProfileId: string;
  installedApps: InstalledWebApp[];
  onClose: () => void;
  onInstall: (input: InstallWebAppInput) => Promise<InstalledWebApp | null>;
  onLaunch: (appId: string) => Promise<boolean>;
  onUninstall: (appId: string) => Promise<boolean>;
}

function suggestAppNameFromViewport(vp: ViewportState | null): string {
  if (!vp) return '';
  const rawTitle = vp.title?.trim();
  if (rawTitle && rawTitle !== 'Nova Aba') {
    // Strip common site suffix like " - Something" if very long
    return rawTitle.slice(0, 48);
  }
  if (vp.url) {
    try {
      const u = new URL(vp.url);
      return u.hostname.replace(/^www\./i, '').slice(0, 48);
    } catch {
      return '';
    }
  }
  return '';
}

export const WebAppsModal: React.FC<WebAppsModalProps> = ({
  initialTab,
  activeViewport,
  profiles,
  activeProfileId,
  installedApps,
  onClose,
  onInstall,
  onLaunch,
  onUninstall,
}) => {
  const [tab, setTab] = useState<'install' | 'list'>(initialTab);
  const [name, setName] = useState(() => suggestAppNameFromViewport(activeViewport));
  const [url, setUrl] = useState(() => activeViewport?.url ?? '');
  const [profileId, setProfileId] = useState(
    () => activeViewport?.profileId ?? activeProfileId,
  );
  const [createDesktopShortcut, setCreateDesktopShortcut] = useState(true);
  const [createStartMenuShortcut, setCreateStartMenuShortcut] = useState(true);
  const [openAfterInstall, setOpenAfterInstall] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [brokenPreviewUrl, setBrokenPreviewUrl] = useState<string | null>(null);

  const profileMap = useMemo(
    () => new Map(profiles.map((p) => [p.id, p])),
    [profiles],
  );

  const profileOptions = useMemo(
    () =>
      profiles.map((p) => ({
        value: p.id,
        label: p.name,
        sublabel: p.partition,
        badge: p.kind === 'temp' ? 'RAM' : 'DISK',
      })),
    [profiles],
  );

  const previewFavicon =
    activeViewport?.url &&
    url.trim() === activeViewport.url.trim() &&
    activeViewport.favicon &&
    /^https?:\/\//i.test(activeViewport.favicon)
      ? activeViewport.favicon
      : null;

  const handleInstallSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const validation = validateInstallWebAppInput({
      name,
      url,
      profileId,
      iconUrl: previewFavicon,
      createDesktopShortcut,
      createStartMenuShortcut,
      openAfterInstall,
    });
    if (!validation.ok) {
      setError(validation.error);
      return;
    }

    setSubmitting(true);
    try {
      const created = await onInstall(validation.value);
      if (created) {
        if (openAfterInstall) {
          onClose();
        } else {
          setTab('list');
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalShell
      title="Aplicativos Web (Site como App)"
      subtitle="Transforme qualquer site em um app dedicado com ícone e atalho nativo no Windows."
      maxWidthClass="max-w-xl"
      onClose={onClose}
    >
      <div data-webapps-modal="true" className="space-y-4">
        {/* Segmented Tab Switcher */}
        <div className="grid grid-cols-2 gap-1 rounded-lg border border-line bg-canvas p-1">
          <button
            type="button"
            data-webapps-tab="install"
            onClick={() => setTab('install')}
            className={`flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
              tab === 'install'
                ? 'surface-card border border-line bg-surface text-ink'
                : 'text-ink-muted hover:text-ink'
            }`}
          >
            <Plus className="h-3.5 w-3.5" />
            Instalar site
          </button>
          <button
            type="button"
            data-webapps-tab="list"
            onClick={() => setTab('list')}
            className={`flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
              tab === 'list'
                ? 'surface-card border border-line bg-surface text-ink'
                : 'text-ink-muted hover:text-ink'
            }`}
          >
            <AppWindow className="h-3.5 w-3.5" />
            Meus Apps
            {installedApps.length > 0 && (
              <span className="rounded bg-accent-soft px-1.5 py-0.5 font-mono text-[10px] text-accent-text">
                {installedApps.length}
              </span>
            )}
          </button>
        </div>

        {tab === 'install' ? (
          <form onSubmit={handleInstallSubmit} className="space-y-4">
            {/* Clean App Preview Card */}
            <div className="flex items-center gap-3 rounded-xl border border-line bg-canvas p-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-line bg-surface">
                {previewFavicon && brokenPreviewUrl !== previewFavicon ? (
                  <img
                    src={previewFavicon}
                    alt=""
                    onError={() => setBrokenPreviewUrl(previewFavicon)}
                    className="h-7 w-7 object-contain"
                  />
                ) : (
                  <AppWindow className="h-5 w-5 text-accent" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-semibold text-ink">
                  {name.trim() || 'Novo aplicativo web'}
                </div>
                <div className="mt-0.5 truncate font-mono text-[11px] text-ink-muted">
                  {url.trim() || 'https://exemplo.com'}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block text-[11px] font-medium text-ink-secondary">
                  Nome do aplicativo
                </span>
                <input
                  type="text"
                  data-webapp-name-input="true"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Ex: Valem Chat, WhatsApp Web..."
                  maxLength={64}
                  required
                  className="w-full rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink placeholder:text-ink-subtle focus:border-accent focus:outline-none"
                />
              </label>

              <label className="block">
                <span className="mb-1 block text-[11px] font-medium text-ink-secondary">
                  Perfil / Sessão isolada
                </span>
                <DarkSelect
                  value={profileId}
                  options={profileOptions}
                  onChange={setProfileId}
                  overlayId="webapp-install-profile"
                  className="h-[34px] w-full"
                  menuMinWidth={220}
                />
              </label>
            </div>

            <label className="block">
              <span className="mb-1 block text-[11px] font-medium text-ink-secondary">
                Endereço do site (URL)
              </span>
              <input
                type="text"
                data-webapp-url-input="true"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://tecfagchat.up.railway.app"
                spellCheck={false}
                required
                className="w-full rounded-lg border border-line bg-canvas px-3 py-2 font-mono text-xs text-ink placeholder:text-ink-subtle focus:border-accent focus:outline-none"
              />
            </label>

            <div className="space-y-2 rounded-xl border border-line bg-canvas p-3 text-xs">
              <label className="flex cursor-pointer items-center gap-2.5 text-ink">
                <input
                  type="checkbox"
                  checked={createDesktopShortcut}
                  onChange={(e) => setCreateDesktopShortcut(e.target.checked)}
                  className="h-3.5 w-3.5 rounded accent-accent"
                />
                <span>Criar atalho na Área de Trabalho (com ícone do site)</span>
              </label>
              <label className="flex cursor-pointer items-center gap-2.5 text-ink">
                <input
                  type="checkbox"
                  checked={createStartMenuShortcut}
                  onChange={(e) => setCreateStartMenuShortcut(e.target.checked)}
                  className="h-3.5 w-3.5 rounded accent-accent"
                />
                <span>Adicionar ao Menu Iniciar (NavEasy Apps)</span>
              </label>
              <label className="flex cursor-pointer items-center gap-2.5 text-ink">
                <input
                  type="checkbox"
                  checked={openAfterInstall}
                  onChange={(e) => setOpenAfterInstall(e.target.checked)}
                  className="h-3.5 w-3.5 rounded accent-accent"
                />
                <span>Abrir janela dedicada logo após instalar</span>
              </label>
            </div>

            {error && (
              <div className="flex items-start gap-2 rounded-lg border border-err-border bg-err-bg px-3 py-2 text-xs text-err">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-err" />
                <span>{error}</span>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-line px-3.5 py-1.5 text-xs font-medium text-ink-secondary transition hover:bg-elevated hover:text-ink"
              >
                Cancelar
              </button>
              <button
                type="submit"
                data-webapp-install-submit="true"
                disabled={submitting}
                className="flex items-center gap-1.5 rounded-lg bg-accent px-4 py-1.5 text-xs font-semibold text-accent-fg transition hover:bg-accent-hover disabled:opacity-50"
              >
                <AppWindow className="h-3.5 w-3.5" />
                {submitting ? 'Instalando...' : 'Instalar como App'}
              </button>
            </div>
          </form>
        ) : (
          <div className="space-y-2.5">
            {installedApps.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-xl border border-line bg-canvas px-6 py-10 text-center">
                <div className="mb-2.5 flex h-10 w-10 items-center justify-center rounded-xl border border-line bg-surface text-ink-muted">
                  <AppWindow className="h-5 w-5" />
                </div>
                <div className="text-xs font-medium text-ink">
                  Nenhum aplicativo instalado ainda
                </div>
                <p className="mt-1 max-w-xs text-[11px] text-ink-muted">
                  Instale qualquer site para abrir em uma janela limpa dedicada
                  com atalho próprio no Windows.
                </p>
                <button
                  type="button"
                  onClick={() => setTab('install')}
                  className="mt-4 flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-xs font-medium text-accent-fg transition hover:bg-accent-hover"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Instalar primeiro site
                </button>
              </div>
            ) : (
              <div className="max-h-80 space-y-2 overflow-y-auto pr-0.5">
                {installedApps.map((appItem) => {
                  const prof = profileMap.get(appItem.profileId);
                  return (
                    <div
                      key={appItem.id}
                      data-installed-app-row={appItem.id}
                      className="flex items-center justify-between gap-3 rounded-xl border border-line bg-canvas p-2.5 transition hover:border-line-strong"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2.5">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-line bg-surface">
                          {appItem.iconDataUrl ? (
                            <img
                              src={appItem.iconDataUrl}
                              alt=""
                              className="h-6 w-6 object-contain"
                            />
                          ) : (
                            <Globe className="h-4 w-4 text-ink-muted" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-xs font-semibold text-ink">
                              {appItem.name}
                            </span>
                            {prof && (
                              <span className="shrink-0 rounded bg-elevated px-1.5 py-0.5 font-mono text-[9px] text-ink-muted">
                                {prof.name}
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 truncate font-mono text-[10px] text-ink-muted">
                            {appItem.url}
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            void onLaunch(appItem.id);
                            onClose();
                          }}
                          className="flex items-center gap-1 rounded-lg bg-accent-soft px-2.5 py-1.5 text-[11px] font-medium text-accent-text transition hover:bg-accent hover:text-accent-fg"
                          title="Abrir janela dedicada do aplicativo"
                        >
                          <ExternalLink className="h-3 w-3" />
                          Abrir
                        </button>
                        <button
                          type="button"
                          onClick={() => void onUninstall(appItem.id)}
                          className="flex h-7 w-7 items-center justify-center rounded-lg border border-line text-ink-subtle transition hover:border-err-border hover:bg-err-bg hover:text-err"
                          title="Desinstalar app e remover atalhos"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </ModalShell>
  );
};
