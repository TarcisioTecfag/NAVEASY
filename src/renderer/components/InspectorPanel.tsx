import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Database,
  Layers,
  PanelBottom,
  PanelRight,
  Shield,
  Terminal,
  X,
  Zap,
} from 'lucide-react';
import type {
  ConsoleEntry,
  CreateProfileInput,
  JwtDecodeResult,
  MockRule,
  NetworkConditionPresetId,
  NetworkEntry,
  Profile,
  ProxyConfig,
  SecurityAuditReport,
  SessionCookieItem,
  SetSessionCookieInput,
  StorageItem,
  ViewportState,
  WebStorageKind,
} from '@shared/types';
import { getGradeStyles } from '../utils/format';
import { ConsoleTab } from './ConsoleTab';
import { NetworkTab } from './NetworkTab';
import { ProxyMockTab } from './ProxyMockTab';
import { SecurityTab } from './SecurityTab';
import { SessionsTab } from './SessionsTab';
import { StorageTab } from './StorageTab';

export type InspectorTabId =
  | 'network'
  | 'console'
  | 'security'
  | 'proxy-mock'
  | 'storage'
  | 'sessions';

export interface InspectorPanelProps {
  dock: 'bottom' | 'right';
  size: number;
  activeTab: InspectorTabId;
  securityFocusViewportId: string | null;
  viewports: ViewportState[];
  activeViewportId: string | null;
  profiles: Profile[];
  activeProfileId: string;
  networkEntries: NetworkEntry[];
  consoleEntries: ConsoleEntry[];
  networkCondition: NetworkConditionPresetId;
  cacheDisabled: boolean;
  securityReports: Record<string, SecurityAuditReport>;
  mockRules: MockRule[];
  onChangeTab: (tab: InspectorTabId) => void;
  onChangeSize: (nextSize: number) => void;
  onToggleDock: () => void;
  onClose: () => void;
  onOverlayChange: (overlayId: string, open: boolean) => void;
  onClearNetwork: (viewportId?: string) => void;
  onSetNetworkConditions: (preset: NetworkConditionPresetId) => void;
  onSetCacheDisabled: (disabled: boolean) => void;
  onExportHar: (viewportId?: string) => void;
  onDecodeJwt: (token: string) => Promise<JwtDecodeResult>;
  onCreateMockFromEntry: (entry: NetworkEntry) => void;
  onOpenReplayModal: (entry: NetworkEntry) => void;
  onClearConsole: (viewportId?: string) => void;
  onReauditSecurity: (viewportId: string) => Promise<SecurityAuditReport | null>;
  onExportSecurityReport: (viewportId: string, format: 'markdown' | 'json') => void;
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
  onOpenNewProfileModal: () => void;
  onQuickCreateProfile: (input: CreateProfileInput) => Promise<Profile | null>;
  onSwitchProfile: (profileId: string) => void;
  onClearProfileData: (profileId: string) => Promise<boolean>;
  onDeleteProfile: (profileId: string) => void;
}

export const InspectorPanel: React.FC<InspectorPanelProps> = ({
  dock,
  size,
  activeTab,
  securityFocusViewportId,
  viewports,
  activeViewportId,
  profiles,
  activeProfileId,
  networkEntries,
  consoleEntries,
  networkCondition,
  cacheDisabled,
  securityReports,
  mockRules,
  onChangeTab,
  onChangeSize,
  onToggleDock,
  onClose,
  onOverlayChange,
  onClearNetwork,
  onSetNetworkConditions,
  onSetCacheDisabled,
  onExportHar,
  onDecodeJwt,
  onCreateMockFromEntry,
  onOpenReplayModal,
  onClearConsole,
  onReauditSecurity,
  onExportSecurityReport,
  onOpenNewMockModal,
  onOpenEditMockModal,
  onOpenImportMocksModal,
  onExportMockRules,
  onToggleMockRule,
  onMoveMockRule,
  onRemoveMockRule,
  onClearMockHits,
  onApplyProfileProxy,
  onListCookies,
  onSetCookie,
  onRemoveCookie,
  onGetWebStorage,
  onSetWebStorage,
  onRemoveWebStorage,
  onClearWebStorage,
  onOpenNewProfileModal,
  onQuickCreateProfile,
  onSwitchProfile,
  onClearProfileData,
  onDeleteProfile,
}) => {
  const [resizing, setResizing] = useState(false);
  const dragStartPosRef = useRef(0);
  const dragStartSizeRef = useRef(size);

  // Suspend native WebContentsViews during resize drag so native surfaces never swallow mousemove/mouseup!
  const startResize = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      dragStartPosRef.current = dock === 'bottom' ? e.clientY : e.clientX;
      dragStartSizeRef.current = size;
      onOverlayChange('inspector-resize', true);
      setResizing(true);
    },
    [dock, size, onOverlayChange],
  );

  useEffect(() => {
    if (!resizing) return;

    const finishResize = () => {
      setResizing(false);
      onOverlayChange('inspector-resize', false);
    };

    const onMouseMove = (e: MouseEvent) => {
      const current = dock === 'bottom' ? e.clientY : e.clientX;
      const delta = dragStartPosRef.current - current;
      const min = dock === 'bottom' ? 180 : 340;
      const max =
        dock === 'bottom'
          ? Math.max(180, Math.floor(window.innerHeight * 0.36))
          : Math.max(340, Math.floor(window.innerWidth * 0.42));
      const clamped = Math.max(
        min,
        Math.min(max, dragStartSizeRef.current + delta),
      );
      onChangeSize(clamped);
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', finishResize);
    window.addEventListener('blur', finishResize);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', finishResize);
      window.removeEventListener('blur', finishResize);
    };
  }, [resizing, dock, onChangeSize, onOverlayChange]);

  // Ensure resize overlay lock is released if Inspector unmounts
  useEffect(() => {
    return () => {
      onOverlayChange('inspector-resize', false);
    };
  }, [onOverlayChange]);

  const activeReport = activeViewportId
    ? securityReports[activeViewportId] ?? null
    : null;
  const activeGradeStyle = activeReport
    ? getGradeStyles(activeReport.grade)
    : null;

  const consoleCounts = useMemo(() => {
    let errors = 0;
    let warns = 0;
    for (const c of consoleEntries) {
      if (c.level === 'error' || c.level === 'exception') errors += 1;
      else if (c.level === 'warn') warns += 1;
    }
    return { errors, warns };
  }, [consoleEntries]);

  const enabledMockCount = mockRules.filter((r) => r.enabled).length;
  const activeProfile = profiles.find((p) => p.id === activeProfileId);
  const proxyActive = activeProfile && activeProfile.proxy.mode !== 'direct';

  const containerStyle: React.CSSProperties =
    dock === 'bottom'
      ? { height: `${size}px`, minHeight: 160 }
      : { width: `${size}px`, minWidth: 320 };

  return (
    <aside
      style={containerStyle}
      className={`relative flex shrink-0 flex-col bg-surface ${
        dock === 'bottom'
          ? 'w-full border-t border-line'
          : 'h-full border-l border-line'
      }`}
    >
      {/* Full-viewport cursor shield while dragging resize handle */}
      {resizing && (
        <div
          className={`fixed inset-0 z-[95] select-none ${
            dock === 'bottom' ? 'cursor-ns-resize' : 'cursor-ew-resize'
          }`}
        />
      )}

      {/* Drag resize handle */}
      <div
        onMouseDown={startResize}
        title="Arraste para redimensionar o painel"
        className={`z-20 transition-colors ${
          dock === 'bottom'
            ? 'absolute -top-1 left-0 right-0 h-2 cursor-ns-resize hover:bg-accent/35'
            : 'absolute -left-1 bottom-0 top-0 w-2 cursor-ew-resize hover:bg-accent/35'
        } ${resizing ? 'bg-accent/60' : ''}`}
      />

      {/* Inspector Tab Bar */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-line bg-surface-alt px-2.5 select-none">
        <div className="tab-strip-scroll flex items-center gap-1 overflow-x-auto">
          <button
            type="button"
            onClick={() => onChangeTab('network')}
            className={`flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
              activeTab === 'network'
                ? 'bg-elevated text-ink'
                : 'text-ink-muted hover:bg-elevated/60 hover:text-ink'
            }`}
          >
            <Activity className="h-3.5 w-3.5" />
            APIs / Network
            <span className="rounded bg-canvas px-1.5 py-[1px] font-mono text-[10px] text-ink-secondary">
              {networkEntries.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => onChangeTab('console')}
            className={`flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
              activeTab === 'console'
                ? 'bg-elevated text-ink'
                : 'text-ink-muted hover:bg-elevated/60 hover:text-ink'
            }`}
          >
            <Terminal className="h-3.5 w-3.5" />
            Console
            {consoleCounts.errors > 0 ? (
              <span className="rounded bg-err-bg px-1.5 py-[1px] font-mono text-[10px] font-semibold text-err">
                {consoleCounts.errors}
              </span>
            ) : consoleCounts.warns > 0 ? (
              <span className="rounded bg-warn-bg px-1.5 py-[1px] font-mono text-[10px] text-warn">
                {consoleCounts.warns}
              </span>
            ) : consoleEntries.length > 0 ? (
              <span className="rounded bg-canvas px-1.5 py-[1px] font-mono text-[10px] text-ink-muted">
                {consoleEntries.length}
              </span>
            ) : null}
          </button>

          <button
            type="button"
            onClick={() => onChangeTab('security')}
            className={`flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
              activeTab === 'security'
                ? 'bg-elevated text-ink'
                : 'text-ink-muted hover:bg-elevated/60 hover:text-ink'
            }`}
          >
            <Shield className="h-3.5 w-3.5" />
            Segurança
            {activeReport && activeGradeStyle && (
              <span
                className={`rounded border px-1.5 py-[1px] font-mono text-[10px] font-bold ${activeGradeStyle.bg} ${activeGradeStyle.border} ${activeGradeStyle.text}`}
              >
                {activeReport.grade}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => onChangeTab('proxy-mock')}
            className={`flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
              activeTab === 'proxy-mock'
                ? 'bg-elevated text-ink'
                : 'text-ink-muted hover:bg-elevated/60 hover:text-ink'
            }`}
          >
            <Zap className="h-3.5 w-3.5" />
            Proxy &amp; Mock
            {enabledMockCount > 0 && (
              <span className="rounded bg-warn-bg px-1.5 py-[1px] font-mono text-[10px] text-warn">
                {enabledMockCount}
              </span>
            )}
            {proxyActive && (
              <span
                className="h-1.5 w-1.5 rounded-full bg-accent"
                title={`Proxy ativo no perfil: ${activeProfile?.proxy.mode}`}
              />
            )}
          </button>

          <button
            type="button"
            onClick={() => onChangeTab('storage')}
            className={`flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
              activeTab === 'storage'
                ? 'bg-elevated text-ink'
                : 'text-ink-muted hover:bg-elevated/60 hover:text-ink'
            }`}
          >
            <Database className="h-3.5 w-3.5" />
            Storage
          </button>

          <button
            type="button"
            onClick={() => onChangeTab('sessions')}
            className={`flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
              activeTab === 'sessions'
                ? 'bg-elevated text-ink'
                : 'text-ink-muted hover:bg-elevated/60 hover:text-ink'
            }`}
          >
            <Layers className="h-3.5 w-3.5" />
            Sessões
            <span className="rounded bg-canvas px-1.5 py-[1px] font-mono text-[10px] text-ink-secondary">
              {profiles.length}
            </span>
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={onToggleDock}
            title={
              dock === 'bottom'
                ? 'Acoplar painel à direita'
                : 'Acoplar painel na base'
            }
            className="flex h-7 w-7 items-center justify-center rounded-md text-ink-muted transition hover:bg-elevated hover:text-ink"
          >
            {dock === 'bottom' ? (
              <PanelRight className="h-3.5 w-3.5" />
            ) : (
              <PanelBottom className="h-3.5 w-3.5" />
            )}
          </button>

          <button
            type="button"
            onClick={onClose}
            title="Ocultar Inspector (Ctrl+Shift+D)"
            className="flex h-7 w-7 items-center justify-center rounded-md text-ink-muted transition hover:bg-elevated hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Tab Body */}
      <div className="min-h-0 flex-1 overflow-hidden">
        {activeTab === 'network' && (
          <NetworkTab
            entries={networkEntries}
            viewports={viewports}
            networkCondition={networkCondition}
            cacheDisabled={cacheDisabled}
            onClear={onClearNetwork}
            onSetNetworkConditions={onSetNetworkConditions}
            onSetCacheDisabled={onSetCacheDisabled}
            onExportHar={onExportHar}
            onDecodeJwt={onDecodeJwt}
            onCreateMockFromEntry={onCreateMockFromEntry}
            onOpenReplayModal={onOpenReplayModal}
          />
        )}

        {activeTab === 'console' && (
          <ConsoleTab
            entries={consoleEntries}
            viewports={viewports}
            onClear={onClearConsole}
          />
        )}

        {activeTab === 'security' && (
          <SecurityTab
            viewports={viewports}
            activeViewportId={activeViewportId}
            focusedViewportId={securityFocusViewportId}
            reports={securityReports}
            onReaudit={onReauditSecurity}
            onExportReport={onExportSecurityReport}
          />
        )}

        {activeTab === 'proxy-mock' && (
          <ProxyMockTab
            mockRules={mockRules}
            profiles={profiles}
            viewports={viewports}
            activeProfileId={activeProfileId}
            onOpenNewMockModal={onOpenNewMockModal}
            onOpenEditMockModal={onOpenEditMockModal}
            onOpenImportMocksModal={onOpenImportMocksModal}
            onExportMockRules={onExportMockRules}
            onToggleMockRule={onToggleMockRule}
            onMoveMockRule={onMoveMockRule}
            onRemoveMockRule={onRemoveMockRule}
            onClearMockHits={onClearMockHits}
            onApplyProfileProxy={onApplyProfileProxy}
          />
        )}

        {activeTab === 'storage' && (
          <StorageTab
            profiles={profiles}
            activeProfileId={activeProfileId}
            viewports={viewports}
            activeViewportId={activeViewportId}
            onListCookies={onListCookies}
            onSetCookie={onSetCookie}
            onRemoveCookie={onRemoveCookie}
            onGetWebStorage={onGetWebStorage}
            onSetWebStorage={onSetWebStorage}
            onRemoveWebStorage={onRemoveWebStorage}
            onClearWebStorage={onClearWebStorage}
          />
        )}

        {activeTab === 'sessions' && (
          <SessionsTab
            profiles={profiles}
            activeProfileId={activeProfileId}
            onOpenNewProfileModal={onOpenNewProfileModal}
            onQuickCreateProfile={onQuickCreateProfile}
            onSwitchProfile={onSwitchProfile}
            onClearProfileData={onClearProfileData}
            onDeleteProfile={onDeleteProfile}
          />
        )}
      </div>
    </aside>
  );
};
