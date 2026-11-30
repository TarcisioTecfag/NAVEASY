import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  Cookie,
  Copy,
  Database,
  Edit3,
  HardDrive,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type {
  Profile,
  SessionCookieItem,
  SessionCookieSameSite,
  SetSessionCookieInput,
  StorageItem,
  ViewportState,
  WebStorageKind,
} from '@shared/types';
import { validateSetCookieInput } from '@shared/ipc';
import { DarkSelect } from './DarkSelect';

export interface StorageTabProps {
  profiles: Profile[];
  activeProfileId: string;
  viewports: ViewportState[];
  activeViewportId: string | null;
  onListCookies: (
    profileId: string,
    filterUrl?: string,
  ) => Promise<SessionCookieItem[]>;
  onSetCookie: (
    profileId: string,
    cookie: SetSessionCookieInput,
  ) => Promise<boolean>;
  onRemoveCookie: (
    profileId: string,
    url: string,
    name: string,
  ) => Promise<boolean>;
  onGetWebStorage: (
    viewportId: string,
    kind: WebStorageKind,
  ) => Promise<StorageItem[]>;
  onSetWebStorage: (
    viewportId: string,
    kind: WebStorageKind,
    key: string,
    value: string,
  ) => Promise<boolean>;
  onRemoveWebStorage: (
    viewportId: string,
    kind: WebStorageKind,
    key: string,
  ) => Promise<boolean>;
  onClearWebStorage: (
    viewportId: string,
    kind: WebStorageKind,
  ) => Promise<boolean>;
}

type StorageSubTab = 'cookies' | 'local' | 'session';

const SAMESITE_OPTIONS: Array<{ value: SessionCookieSameSite; label: string }> = [
  { value: 'lax', label: 'Lax' },
  { value: 'strict', label: 'Strict' },
  { value: 'no_restriction', label: 'None (no_restriction)' },
  { value: 'unspecified', label: 'Unspecified' },
];

function buildCookieUrl(cookie: SessionCookieItem): string {
  const scheme = cookie.secure ? 'https' : 'http';
  const host = cookie.domain.replace(/^\./, '') || 'localhost';
  const path = cookie.path?.startsWith('/') ? cookie.path : '/';
  return `${scheme}://${host}${path}`;
}

export const StorageTab: React.FC<StorageTabProps> = ({
  profiles,
  activeProfileId,
  viewports,
  activeViewportId,
  onListCookies,
  onSetCookie,
  onRemoveCookie,
  onGetWebStorage,
  onSetWebStorage,
  onRemoveWebStorage,
  onClearWebStorage,
}) => {
  const [subTab, setSubTab] = useState<StorageSubTab>('cookies');
  const [selectedProfileId, setSelectedProfileId] = useState(activeProfileId);
  const [selectedViewportId, setSelectedViewportId] = useState(
    activeViewportId ?? viewports[0]?.id ?? '',
  );
  const [search, setSearch] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Cookies state
  const [cookies, setCookies] = useState<SessionCookieItem[]>([]);
  const [loadingCookies, setLoadingCookies] = useState(false);
  const [cookieFormOpen, setCookieFormOpen] = useState(false);
  const [cookieUrl, setCookieUrl] = useState('');
  const [cookieName, setCookieName] = useState('');
  const [cookieValue, setCookieValue] = useState('');
  const [cookieDomain, setCookieDomain] = useState('');
  const [cookiePath, setCookiePath] = useState('/');
  const [cookieHttpOnly, setCookieHttpOnly] = useState(true);
  const [cookieSecure, setCookieSecure] = useState(true);
  const [cookieSameSite, setCookieSameSite] =
    useState<SessionCookieSameSite>('lax');

  // Web Storage state
  const [storageItems, setStorageItems] = useState<StorageItem[]>([]);
  const [loadingStorage, setLoadingStorage] = useState(false);
  const [storageFormOpen, setStorageFormOpen] = useState(false);
  const [storageKey, setStorageKey] = useState('');
  const [storageValue, setStorageValue] = useState('');
  const [confirmClearStorage, setConfirmClearStorage] = useState(false);

  const selectedViewport = useMemo(
    () =>
      viewports.find((v) => v.id === selectedViewportId) ??
      viewports[0] ??
      null,
    [viewports, selectedViewportId],
  );

  useEffect(() => {
    if (!profiles.some((p) => p.id === selectedProfileId)) {
      setSelectedProfileId(activeProfileId);
    }
  }, [profiles, selectedProfileId, activeProfileId]);

  useEffect(() => {
    if (!viewports.some((v) => v.id === selectedViewportId) && viewports[0]) {
      setSelectedViewportId(activeViewportId ?? viewports[0].id);
    }
  }, [viewports, selectedViewportId, activeViewportId]);

  const loadCookies = useCallback(async () => {
    if (!selectedProfileId) return;
    setLoadingCookies(true);
    setErrorMsg(null);
    try {
      const list = await onListCookies(selectedProfileId);
      setCookies(list);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingCookies(false);
    }
  }, [selectedProfileId, onListCookies]);

  const loadWebStorage = useCallback(async () => {
    if (!selectedViewportId || subTab === 'cookies') return;
    setLoadingStorage(true);
    setErrorMsg(null);
    try {
      const list = await onGetWebStorage(selectedViewportId, subTab);
      setStorageItems(list);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setStorageItems([]);
    } finally {
      setLoadingStorage(false);
    }
  }, [selectedViewportId, subTab, onGetWebStorage]);

  useEffect(() => {
    if (subTab === 'cookies') {
      void loadCookies();
    } else {
      void loadWebStorage();
    }
  }, [subTab, loadCookies, loadWebStorage]);

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(id);
      setTimeout(() => {
        setCopiedKey((prev) => (prev === id ? null : prev));
      }, 1400);
    } catch {
      // Ignore clipboard failures
    }
  };

  const openNewCookieForm = () => {
    setCookieUrl(selectedViewport?.url || 'https://example.com/');
    setCookieName('');
    setCookieValue('');
    setCookieDomain('');
    setCookiePath('/');
    setCookieHttpOnly(true);
    setCookieSecure(
      (selectedViewport?.url || 'https://').startsWith('https://'),
    );
    setCookieSameSite('lax');
    setErrorMsg(null);
    setCookieFormOpen(true);
  };

  const openEditCookieForm = (c: SessionCookieItem) => {
    setCookieUrl(buildCookieUrl(c));
    setCookieName(c.name);
    setCookieValue(c.value);
    setCookieDomain(c.domain);
    setCookiePath(c.path || '/');
    setCookieHttpOnly(c.httpOnly);
    setCookieSecure(c.secure);
    setCookieSameSite(c.sameSite);
    setErrorMsg(null);
    setCookieFormOpen(true);
  };

  const handleSaveCookie = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const payload: SetSessionCookieInput = {
      url: cookieUrl.trim(),
      name: cookieName.trim(),
      value: cookieValue,
      domain: cookieDomain.trim() || undefined,
      path: cookiePath.trim() || '/',
      httpOnly: cookieHttpOnly,
      secure: cookieSecure,
      sameSite: cookieSameSite,
    };

    const check = validateSetCookieInput(payload);
    if (!check.ok) {
      setErrorMsg(check.error);
      return;
    }

    try {
      await onSetCookie(selectedProfileId, check.value);
      setCookieFormOpen(false);
      await loadCookies();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteCookie = async (c: SessionCookieItem) => {
    try {
      await onRemoveCookie(selectedProfileId, buildCookieUrl(c), c.name);
      await loadCookies();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveStorageItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (subTab === 'cookies' || !selectedViewportId) return;
    if (!storageKey.trim()) {
      setErrorMsg('Informe a chave do item de storage.');
      return;
    }
    setErrorMsg(null);
    try {
      await onSetWebStorage(
        selectedViewportId,
        subTab,
        storageKey,
        storageValue,
      );
      setStorageFormOpen(false);
      setStorageKey('');
      setStorageValue('');
      await loadWebStorage();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteStorageItem = async (key: string) => {
    if (subTab === 'cookies' || !selectedViewportId) return;
    try {
      await onRemoveWebStorage(selectedViewportId, subTab, key);
      await loadWebStorage();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleClearStorage = async () => {
    if (subTab === 'cookies' || !selectedViewportId) return;
    setConfirmClearStorage(false);
    try {
      await onClearWebStorage(selectedViewportId, subTab);
      await loadWebStorage();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const filteredCookies = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return cookies;
    return cookies.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.domain.toLowerCase().includes(q) ||
        c.value.toLowerCase().includes(q),
    );
  }, [cookies, search]);

  const filteredStorage = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return storageItems;
    return storageItems.filter(
      (item) =>
        item.key.toLowerCase().includes(q) ||
        item.value.toLowerCase().includes(q),
    );
  }, [storageItems, search]);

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

  const viewportOptions = useMemo(
    () =>
      viewports.map((vp) => ({
        value: vp.id,
        label: `${vp.label} (${vp.width}×${vp.height})`,
        sublabel: vp.url || 'Nova aba',
      })),
    [viewports],
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-canvas">
      {/* Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-surface px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-md border border-line bg-canvas p-0.5">
            <button
              type="button"
              onClick={() => {
                setSubTab('cookies');
                setConfirmClearStorage(false);
              }}
              className={`flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium transition ${
                subTab === 'cookies'
                  ? 'bg-elevated text-accent-text'
                  : 'text-ink-muted hover:text-ink'
              }`}
            >
              <Cookie className="h-3 w-3" />
              Cookies ({cookies.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setSubTab('local');
                setConfirmClearStorage(false);
              }}
              className={`flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium transition ${
                subTab === 'local'
                  ? 'bg-elevated text-ok'
                  : 'text-ink-muted hover:text-ink'
              }`}
            >
              <HardDrive className="h-3 w-3" />
              localStorage
            </button>
            <button
              type="button"
              onClick={() => {
                setSubTab('session');
                setConfirmClearStorage(false);
              }}
              className={`flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium transition ${
                subTab === 'session'
                  ? 'bg-elevated text-warn'
                  : 'text-ink-muted hover:text-ink'
              }`}
            >
              <Database className="h-3 w-3" />
              sessionStorage
            </button>
          </div>

          {subTab === 'cookies' ? (
            <DarkSelect
              value={selectedProfileId}
              options={profileOptions}
              onChange={setSelectedProfileId}
              overlayId="storage-profile-select"
              className="h-7 w-48"
              menuMinWidth={240}
            />
          ) : (
            <DarkSelect
              value={selectedViewportId}
              options={viewportOptions}
              onChange={setSelectedViewportId}
              overlayId="storage-viewport-select"
              className="h-7 w-48"
              menuMinWidth={240}
            />
          )}

          <div className="relative w-44">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-ink-muted" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filtrar nome/chave..."
              className="h-7 w-full rounded-md border border-line bg-canvas pl-7 pr-2 font-mono text-[11px] text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
            />
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() =>
              subTab === 'cookies' ? void loadCookies() : void loadWebStorage()
            }
            className="flex h-7 items-center gap-1 rounded-md border border-line bg-canvas px-2 text-[11px] text-ink-secondary transition hover:border-line-strong hover:text-ink"
            title="Atualizar lista"
          >
            <RefreshCw
              className={`h-3 w-3 ${
                loadingCookies || loadingStorage ? 'animate-spin' : ''
              }`}
            />
            Atualizar
          </button>

          {subTab === 'cookies' ? (
            <button
              type="button"
              onClick={openNewCookieForm}
              className="flex h-7 items-center gap-1 rounded-md bg-accent px-2.5 text-[11px] font-semibold text-accent-fg transition hover:bg-accent-hover"
            >
              <Plus className="h-3.5 w-3.5" />
              Cookie
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  setStorageKey('');
                  setStorageValue('');
                  setStorageFormOpen(true);
                }}
                className="flex h-7 items-center gap-1 rounded-md bg-accent px-2.5 text-[11px] font-semibold text-accent-fg transition hover:bg-accent-hover"
              >
                <Plus className="h-3.5 w-3.5" />
                Chave
              </button>
              {confirmClearStorage ? (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void handleClearStorage()}
                    className="h-7 rounded-md bg-err-solid px-2 text-[11px] font-semibold text-white hover:opacity-90"
                  >
                    Confirmar
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearStorage(false)}
                    className="h-7 rounded-md border border-line-strong px-2 text-[11px] text-ink-secondary"
                  >
                    Não
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClearStorage(true)}
                  className="flex h-7 items-center gap-1 rounded-md border border-line bg-canvas px-2 text-[11px] text-ink-secondary hover:border-err-border hover:text-err"
                  title="Limpar todo o storage da origem ativa"
                >
                  <Trash2 className="h-3 w-3" />
                  Limpar
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {errorMsg && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-err-border bg-err-bg px-3 py-1.5 text-xs text-err">
          <span className="flex items-center gap-1.5">
            <AlertCircle className="h-3.5 w-3.5 shrink-0 text-err" />
            {errorMsg}
          </span>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="rounded p-0.5 hover:bg-elevated"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Inline Editor Drawer (zero OS overlay needed) */}
      {subTab === 'cookies' && cookieFormOpen && (
        <form
          onSubmit={handleSaveCookie}
          className="shrink-0 space-y-2.5 border-b border-line bg-surface-alt px-3.5 py-3"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-ink">
              Criar / Editar Cookie na Partition Isolada
            </span>
            <button
              type="button"
              onClick={() => setCookieFormOpen(false)}
              className="rounded p-0.5 text-ink-muted hover:bg-elevated"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
            <input
              type="text"
              value={cookieUrl}
              onChange={(e) => setCookieUrl(e.target.value)}
              placeholder="URL (https://example.com/)"
              className="rounded border border-line bg-canvas px-2.5 py-1 font-mono text-[11px] text-ink focus:border-accent focus:outline-none sm:col-span-2"
            />
            <input
              type="text"
              value={cookieName}
              onChange={(e) => setCookieName(e.target.value)}
              placeholder="Nome (ex: session_id)"
              className="rounded border border-line bg-canvas px-2.5 py-1 font-mono text-[11px] text-ink focus:border-accent focus:outline-none"
            />
            <input
              type="text"
              value={cookieValue}
              onChange={(e) => setCookieValue(e.target.value)}
              placeholder="Valor"
              className="rounded border border-line bg-canvas px-2.5 py-1 font-mono text-[11px] text-ink focus:border-accent focus:outline-none"
            />
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[11px]">
            <input
              type="text"
              value={cookieDomain}
              onChange={(e) => setCookieDomain(e.target.value)}
              placeholder="Domain (opcional)"
              className="w-36 rounded border border-line bg-canvas px-2 py-1 font-mono text-[11px] text-ink focus:border-accent focus:outline-none"
            />
            <input
              type="text"
              value={cookiePath}
              onChange={(e) => setCookiePath(e.target.value)}
              placeholder="Path (/)"
              className="w-24 rounded border border-line bg-canvas px-2 py-1 font-mono text-[11px] text-ink focus:border-accent focus:outline-none"
            />
            <DarkSelect
              value={cookieSameSite}
              options={SAMESITE_OPTIONS}
              onChange={setCookieSameSite}
              overlayId="cookie-samesite-select"
              className="h-7 w-40"
            />
            <label className="flex cursor-pointer items-center gap-1.5 text-ink-secondary">
              <input
                type="checkbox"
                checked={cookieHttpOnly}
                onChange={(e) => setCookieHttpOnly(e.target.checked)}
                className="accent-accent"
              />
              HttpOnly
            </label>
            <label className="flex cursor-pointer items-center gap-1.5 text-ink-secondary">
              <input
                type="checkbox"
                checked={cookieSecure}
                onChange={(e) => setCookieSecure(e.target.checked)}
                className="accent-accent"
              />
              Secure
            </label>
            <button
              type="submit"
              className="ml-auto rounded-md bg-accent px-3 py-1 text-[11px] font-semibold text-accent-fg hover:bg-accent-hover"
            >
              Salvar Cookie
            </button>
          </div>
        </form>
      )}

      {subTab !== 'cookies' && storageFormOpen && (
        <form
          onSubmit={handleSaveStorageItem}
          className="shrink-0 space-y-2 border-b border-line bg-surface-alt px-3.5 py-3"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-ink">
              Definir item em{' '}
              {subTab === 'local' ? 'localStorage' : 'sessionStorage'}
            </span>
            <button
              type="button"
              onClick={() => setStorageFormOpen(false)}
              className="rounded p-0.5 text-ink-muted hover:bg-elevated"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={storageKey}
              onChange={(e) => setStorageKey(e.target.value)}
              placeholder="Chave (key)"
              className="w-52 rounded border border-line bg-canvas px-2.5 py-1 font-mono text-[11px] text-ink focus:border-accent focus:outline-none"
            />
            <input
              type="text"
              value={storageValue}
              onChange={(e) => setStorageValue(e.target.value)}
              placeholder="Valor (string / JSON)"
              className="min-w-[200px] flex-1 rounded border border-line bg-canvas px-2.5 py-1 font-mono text-[11px] text-ink focus:border-accent focus:outline-none"
            />
            <button
              type="submit"
              className="rounded-md bg-accent px-3 py-1 text-[11px] font-semibold text-accent-fg hover:bg-accent-hover"
            >
              Salvar
            </button>
          </div>
        </form>
      )}

      {/* Main Content Table */}
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {subTab === 'cookies' ? (
          filteredCookies.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center p-8 text-center">
              <Cookie className="mb-2 h-6 w-6 text-ink-subtle" />
              <div className="text-xs font-medium text-ink-muted">
                Nenhum cookie encontrado nesta partition
              </div>
              <div className="mt-1 text-[11px] text-ink-muted">
                Navegue em um site ou clique em <strong className="text-ink-secondary">+ Cookie</strong> para injetar cookies de teste com flags de segurança.
              </div>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-line bg-surface">
              <table className="w-full border-collapse text-left text-[11px]">
                <thead>
                  <tr className="border-b border-line bg-surface-alt text-[10px] uppercase text-ink-muted">
                    <th className="px-3 py-2 font-semibold">Nome</th>
                    <th className="px-3 py-2 font-semibold">Valor</th>
                    <th className="px-3 py-2 font-semibold">Domain / Path</th>
                    <th className="px-2 py-2 text-center font-semibold">HttpOnly</th>
                    <th className="px-2 py-2 text-center font-semibold">Secure</th>
                    <th className="px-2 py-2 font-semibold">SameSite</th>
                    <th className="px-3 py-2 text-right font-semibold">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {filteredCookies.map((c, idx) => (
                    <tr
                      key={`${c.domain}-${c.path}-${c.name}-${idx}`}
                      className="hover:bg-elevated/50"
                    >
                      <td className="px-3 py-1.5 font-mono font-semibold text-accent-text">
                        {c.name}
                      </td>
                      <td
                        className="max-w-[220px] truncate px-3 py-1.5 font-mono text-ink-secondary"
                        title={c.value}
                      >
                        {c.value}
                      </td>
                      <td className="px-3 py-1.5 font-mono text-ink-muted">
                        {c.domain}
                        <span className="text-ink-subtle">{c.path}</span>
                      </td>
                      <td className="px-2 py-1.5 text-center">
                        <span
                          className={`rounded px-1.5 py-[1px] font-mono text-[10px] ${
                            c.httpOnly
                              ? 'bg-ok-bg text-ok'
                              : 'bg-warn-bg text-warn'
                          }`}
                        >
                          {c.httpOnly ? 'ON' : 'OFF'}
                        </span>
                      </td>
                      <td className="px-2 py-1.5 text-center">
                        <span
                          className={`rounded px-1.5 py-[1px] font-mono text-[10px] ${
                            c.secure
                              ? 'bg-ok-bg text-ok'
                              : 'bg-err-bg text-err'
                          }`}
                        >
                          {c.secure ? 'ON' : 'OFF'}
                        </span>
                      </td>
                      <td className="px-2 py-1.5 font-mono text-ink-secondary">
                        {c.sameSite}
                      </td>
                      <td className="px-3 py-1.5 text-right">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleCopy(`ck-${idx}`, c.value)}
                            title="Copiar valor"
                            className="rounded p-1 text-ink-muted hover:bg-elevated hover:text-ink"
                          >
                            {copiedKey === `ck-${idx}` ? (
                              <Check className="h-3 w-3 text-ok" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditCookieForm(c)}
                            title="Editar cookie"
                            className="rounded p-1 text-ink-muted hover:bg-elevated hover:text-ink"
                          >
                            <Edit3 className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteCookie(c)}
                            title="Remover cookie"
                            className="rounded p-1 text-ink-muted hover:bg-err-bg hover:text-err"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : filteredStorage.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center p-8 text-center">
            <HardDrive className="mb-2 h-6 w-6 text-ink-subtle" />
            <div className="text-xs font-medium text-ink-muted">
              {selectedViewport?.url
                ? `Nenhum item em ${subTab === 'local' ? 'localStorage' : 'sessionStorage'}`
                : 'Carregue uma página na tela selecionada para inspecionar Web Storage'}
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-line bg-surface">
            <table className="w-full border-collapse text-left text-[11px]">
              <thead>
                <tr className="border-b border-line bg-surface-alt text-[10px] uppercase text-ink-muted">
                  <th className="w-1/3 px-3 py-2 font-semibold">Chave</th>
                  <th className="px-3 py-2 font-semibold">Valor</th>
                  <th className="w-24 px-3 py-2 text-right font-semibold">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filteredStorage.map((item) => (
                  <tr key={item.key} className="hover:bg-elevated/50">
                    <td className="px-3 py-1.5 font-mono font-semibold text-ok break-all">
                      {item.key}
                    </td>
                    <td
                      className="max-w-md truncate px-3 py-1.5 font-mono text-ink-secondary"
                      title={item.value}
                    >
                      {item.value}
                    </td>
                    <td className="px-3 py-1.5 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleCopy(`st-${item.key}`, item.value)}
                          title="Copiar valor"
                          className="rounded p-1 text-ink-muted hover:bg-elevated hover:text-ink"
                        >
                          {copiedKey === `st-${item.key}` ? (
                            <Check className="h-3 w-3 text-ok" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setStorageKey(item.key);
                            setStorageValue(item.value);
                            setStorageFormOpen(true);
                          }}
                          title="Editar"
                          className="rounded p-1 text-ink-muted hover:bg-elevated hover:text-ink"
                        >
                          <Edit3 className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteStorageItem(item.key)}
                          title="Remover chave"
                          className="rounded p-1 text-ink-muted hover:bg-err-bg hover:text-err"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
