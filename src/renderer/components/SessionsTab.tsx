import React, { useState } from 'react';
import {
  Check,
  Clock,
  Database,
  Eraser,
  Network,
  Plus,
  Trash2,
} from 'lucide-react';
import type { CreateProfileInput, Profile } from '@shared/types';

export interface SessionsTabProps {
  profiles: Profile[];
  activeProfileId: string;
  onOpenNewProfileModal: () => void;
  onQuickCreateProfile: (input: CreateProfileInput) => Promise<Profile | null>;
  onSwitchProfile: (profileId: string) => void;
  onClearProfileData: (profileId: string) => Promise<boolean>;
  onDeleteProfile: (profileId: string) => void;
}

export const SessionsTab: React.FC<SessionsTabProps> = ({
  profiles,
  activeProfileId,
  onOpenNewProfileModal,
  onQuickCreateProfile,
  onSwitchProfile,
  onClearProfileData,
  onDeleteProfile,
}) => {
  const [clearingId, setClearingId] = useState<string | null>(null);
  const [clearedId, setClearedId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [creatingTemp, setCreatingTemp] = useState(false);

  const handleClear = async (profileId: string) => {
    setClearingId(profileId);
    try {
      const ok = await onClearProfileData(profileId);
      if (ok) {
        setClearedId(profileId);
        setTimeout(() => {
          setClearedId((prev) => (prev === profileId ? null : prev));
        }, 1800);
      }
    } finally {
      setClearingId(null);
    }
  };

  const handleQuickEphemeral = async () => {
    setCreatingTemp(true);
    try {
      const count = profiles.filter((p) => p.kind === 'temp').length + 1;
      const created = await onQuickCreateProfile({
        name: `Sessão Efêmera #${count}`,
        kind: 'temp',
      });
      if (created) {
        onSwitchProfile(created.id);
      }
    } finally {
      setCreatingTemp(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-canvas">
      {/* Header */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-surface px-3.5 py-2.5">
        <div>
          <h4 className="text-xs font-semibold text-ink">
            Perfis &amp; Sessões Isoladas
          </h4>
          <p className="mt-0.5 text-[11px] text-ink-muted">
            Cada perfil mantém cookies, storage, cache e proxy independentes via{' '}
            <code className="font-mono text-ink-secondary">session.fromPartition</code>.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={creatingTemp}
            onClick={handleQuickEphemeral}
            className="flex h-7 items-center gap-1.5 rounded-md border border-warn-border bg-warn-bg px-2.5 text-[11px] font-medium text-warn transition hover:opacity-85 disabled:opacity-40"
          >
            <Clock className="h-3 w-3" />
            {creatingTemp ? 'Criando...' : '+ Efêmero RAM'}
          </button>
          <button
            type="button"
            onClick={onOpenNewProfileModal}
            className="flex h-7 items-center gap-1 rounded-md bg-accent px-2.5 text-[11px] font-medium text-accent-fg transition hover:bg-accent-hover"
          >
            <Plus className="h-3.5 w-3.5" />
            Novo Perfil
          </button>
        </div>
      </div>

      {/* Profiles Grid */}
      <div className="min-h-0 flex-1 overflow-y-auto p-3.5">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {profiles.map((profile) => {
            const isActive = profile.id === activeProfileId;
            const isTemp = profile.kind === 'temp';
            const isClearing = clearingId === profile.id;
            const isCleared = clearedId === profile.id;
            const isConfirmingDelete = confirmDeleteId === profile.id;

            return (
              <div
                key={profile.id}
                className={`surface-card flex flex-col justify-between gap-3 rounded-xl border p-3.5 transition ${
                  isActive
                    ? 'border-accent-border bg-accent-soft'
                    : 'border-line bg-surface hover:border-line-strong'
                }`}
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <div
                        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${
                          isTemp
                            ? 'border-warn-border bg-warn-bg text-warn'
                            : 'border-ok-border bg-ok-bg text-ok'
                        }`}
                      >
                        {isTemp ? (
                          <Clock className="h-4 w-4" />
                        ) : (
                          <Database className="h-4 w-4" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-semibold text-ink">
                            {profile.name}
                          </span>
                          {profile.isDefault && (
                            <span className="rounded bg-elevated px-1.5 py-[1px] text-[9px] uppercase text-ink-muted">
                              Padrão
                            </span>
                          )}
                        </div>
                        <div className="truncate font-mono text-[10px] text-ink-muted">
                          {profile.partition}
                        </div>
                      </div>
                    </div>

                    {isActive && (
                      <span className="shrink-0 rounded-full border border-accent-border bg-surface px-2 py-0.5 text-[10px] font-semibold text-accent-text">
                        Ativo
                      </span>
                    )}
                  </div>

                  {/* Tags */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                        isTemp
                          ? 'border-warn-border bg-warn-bg text-warn'
                          : 'border-ok-border bg-ok-bg text-ok'
                      }`}
                    >
                      {isTemp ? 'Efêmero RAM (sem disco)' : 'Persistente em disco'}
                    </span>

                    <span
                      className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                        profile.proxy.mode === 'direct'
                          ? 'border-line bg-canvas text-ink-muted'
                          : 'border-accent-border bg-accent-soft text-accent-text'
                      }`}
                    >
                      <Network className="h-2.5 w-2.5" />
                      {profile.proxy.mode === 'direct'
                        ? 'Proxy: direto'
                        : `Proxy: ${profile.proxy.mode}`}
                    </span>
                  </div>

                  {profile.proxy.mode === 'fixed_servers' &&
                    profile.proxy.proxyRules && (
                      <div className="truncate rounded border border-line bg-canvas px-2 py-1 font-mono text-[10px] text-ink-muted">
                        {profile.proxy.proxyRules}
                      </div>
                    )}
                </div>

                {/* Actions */}
                <div className="flex flex-wrap items-center gap-1.5 border-t border-line pt-2.5">
                  {!isActive && (
                    <button
                      type="button"
                      onClick={() => onSwitchProfile(profile.id)}
                      className="flex-1 rounded-md border border-accent-border bg-accent-soft px-2.5 py-1 text-[11px] font-medium text-accent-text transition hover:opacity-85"
                    >
                      Ativar Perfil
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={isClearing}
                    onClick={() => handleClear(profile.id)}
                    title="Limpar cookies, localStorage, IndexedDB e cache apenas deste perfil"
                    className="flex items-center gap-1 rounded-md border border-line bg-canvas px-2.5 py-1 text-[11px] text-ink-secondary transition hover:border-warn-border hover:text-warn disabled:opacity-40"
                  >
                    {isCleared ? (
                      <>
                        <Check className="h-3 w-3 text-ok" />
                        Limpo!
                      </>
                    ) : (
                      <>
                        <Eraser className="h-3 w-3" />
                        {isClearing ? 'Limpando...' : 'Limpar Dados'}
                      </>
                    )}
                  </button>

                  {!profile.isDefault &&
                    (isConfirmingDelete ? (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmDeleteId(null);
                            onDeleteProfile(profile.id);
                          }}
                          className="rounded-md bg-err-solid px-2 py-1 text-[11px] font-semibold text-white hover:opacity-90"
                        >
                          Confirmar
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="rounded-md border border-line px-2 py-1 text-[11px] text-ink-secondary hover:bg-elevated"
                        >
                          Não
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(profile.id)}
                        title="Excluir este perfil isolado"
                        className="rounded-md border border-line bg-canvas p-1 text-ink-muted transition hover:border-err-border hover:bg-err-bg hover:text-err"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
