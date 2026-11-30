import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Bug,
  ChevronDown,
  ChevronRight,
  Info,
  Search,
  Terminal,
  Trash2,
} from 'lucide-react';
import type {
  ConsoleEntry,
  ConsoleLevel,
  ViewportState,
} from '@shared/types';
import { formatTimeShort } from '../utils/format';
import { DarkSelect } from './DarkSelect';

export interface ConsoleTabProps {
  entries: ConsoleEntry[];
  viewports: ViewportState[];
  onClear: (viewportId?: string) => void;
}

type LevelFilter = 'ALL' | 'errors' | 'warn' | 'info' | 'log' | 'debug';

function levelBadgeStyle(level: ConsoleLevel): string {
  switch (level) {
    case 'error':
    case 'exception':
      return 'border-err-border bg-err-bg text-err';
    case 'warn':
      return 'border-warn-border bg-warn-bg text-warn';
    case 'info':
      return 'border-accent-border bg-accent-soft text-accent-text';
    case 'debug':
      return 'border-line-strong bg-elevated text-ink-secondary';
    default:
      return 'border-line bg-elevated text-ink-secondary';
  }
}

function levelRowBg(level: ConsoleLevel): string {
  switch (level) {
    case 'error':
    case 'exception':
      return 'bg-err-bg/60 border-err-border';
    case 'warn':
      return 'bg-warn-bg/60 border-warn-border';
    default:
      return 'border-line hover:bg-elevated/40';
  }
}

function LevelIcon({ level }: { level: ConsoleLevel }) {
  switch (level) {
    case 'error':
    case 'exception':
      return <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-err" />;
    case 'warn':
      return <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warn" />;
    case 'info':
      return <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-text" />;
    case 'debug':
      return <Bug className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-muted" />;
    default:
      return <Terminal className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-subtle" />;
  }
}

export const ConsoleTab: React.FC<ConsoleTabProps> = ({
  entries,
  viewports,
  onClear,
}) => {
  const [search, setSearch] = useState('');
  const [levelFilter, setLevelFilter] = useState<LevelFilter>('ALL');
  const [viewportFilter, setViewportFilter] = useState('ALL');
  const [expandedStacks, setExpandedStacks] = useState<Set<string>>(new Set());

  const viewportLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const vp of viewports) {
      map.set(vp.id, `${vp.label} (${vp.width}×${vp.height})`);
    }
    return map;
  }, [viewports]);

  const counts = useMemo(() => {
    let errors = 0;
    let warns = 0;
    for (const e of entries) {
      if (viewportFilter !== 'ALL' && e.viewportId !== viewportFilter) continue;
      if (e.level === 'error' || e.level === 'exception') errors += 1;
      else if (e.level === 'warn') warns += 1;
    }
    return { errors, warns };
  }, [entries, viewportFilter]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entries.filter((entry) => {
      if (viewportFilter !== 'ALL' && entry.viewportId !== viewportFilter) {
        return false;
      }
      if (
        levelFilter === 'errors' &&
        entry.level !== 'error' &&
        entry.level !== 'exception'
      ) {
        return false;
      }
      if (
        levelFilter !== 'ALL' &&
        levelFilter !== 'errors' &&
        entry.level !== levelFilter
      ) {
        return false;
      }
      if (q) {
        const hitText = entry.text.toLowerCase().includes(q);
        const hitUrl = entry.url?.toLowerCase().includes(q) ?? false;
        const hitStack = entry.stackTrace?.toLowerCase().includes(q) ?? false;
        if (!hitText && !hitUrl && !hitStack) return false;
      }
      return true;
    });
  }, [entries, search, levelFilter, viewportFilter]);

  const toggleStack = (id: string) => {
    setExpandedStacks((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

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

  return (
    <div className="flex h-full min-h-0 flex-col bg-canvas">
      {/* Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-surface px-3 py-2">
        <div className="relative min-w-[180px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filtrar mensagens, URLs ou stack traces..."
            className="h-7 w-full rounded-md border border-line bg-canvas pl-8 pr-2.5 font-mono text-[11px] text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
          />
        </div>

        {/* Level quick pills */}
        <div className="flex items-center gap-1 rounded-md border border-line bg-canvas p-0.5">
          {(
            [
              { id: 'ALL', label: 'Todos' },
              {
                id: 'errors',
                label: `Erros${counts.errors > 0 ? ` (${counts.errors})` : ''}`,
              },
              {
                id: 'warn',
                label: `Warn${counts.warns > 0 ? ` (${counts.warns})` : ''}`,
              },
              { id: 'info', label: 'Info' },
              { id: 'log', label: 'Log' },
              { id: 'debug', label: 'Debug' },
            ] as const
          ).map((pill) => (
            <button
              key={pill.id}
              type="button"
              onClick={() => setLevelFilter(pill.id)}
              className={`rounded px-2 py-0.5 text-[10px] font-medium transition ${
                levelFilter === pill.id
                  ? pill.id === 'errors'
                    ? 'bg-err-bg text-err'
                    : pill.id === 'warn'
                      ? 'bg-warn-bg text-warn'
                      : 'bg-surface text-ink'
                  : 'text-ink-muted hover:text-ink'
              }`}
            >
              {pill.label}
            </button>
          ))}
        </div>

        {viewports.length > 1 && (
          <DarkSelect
            value={viewportFilter}
            options={viewportOptions}
            onChange={setViewportFilter}
            overlayId="console-viewport-filter"
            className="h-7 w-40"
          />
        )}

        <div className="flex items-center gap-1.5">
          <span className="font-mono text-[11px] text-ink-muted">
            {filtered.length}/{entries.length}
          </span>
          <button
            type="button"
            onClick={() =>
              onClear(viewportFilter === 'ALL' ? undefined : viewportFilter)
            }
            className="flex h-7 items-center gap-1 rounded-md border border-line bg-canvas px-2 text-[11px] text-ink-secondary transition hover:border-err-border hover:text-err"
            title="Limpar console"
          >
            <Trash2 className="h-3 w-3" />
            Limpar
          </button>
        </div>
      </div>

      {/* Console Log Stream */}
      <div className="min-h-0 flex-1 overflow-y-auto font-mono text-[11px]">
        {filtered.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center p-8 text-center font-sans">
            <Terminal className="mb-2 h-6 w-6 text-ink-subtle" />
            <div className="text-xs font-medium text-ink-secondary">
              Nenhuma entrada no console
            </div>
            <div className="mt-1 max-w-sm text-[11px] text-ink-muted">
              Logs de <code className="font-mono">console.*</code>, exceções
              JavaScript não tratadas e avisos do navegador aparecem aqui em
              tempo real via CDP.
            </div>
          </div>
        ) : (
          <div className="divide-y divide-line">
            {filtered
              .slice()
              .reverse()
              .map((entry) => {
                const hasStack = Boolean(entry.stackTrace);
                const isExpanded = expandedStacks.has(entry.id);
                return (
                  <div
                    key={entry.id}
                    className={`border-l-2 px-3 py-2 transition ${levelRowBg(
                      entry.level,
                    )}`}
                  >
                    <div className="flex items-start gap-2">
                      <LevelIcon level={entry.level} />

                      <span className="shrink-0 text-[10px] text-ink-muted">
                        {formatTimeShort(entry.timestamp)}
                      </span>

                      <span
                        className={`shrink-0 rounded border px-1.5 py-[1px] text-[9px] font-bold uppercase ${levelBadgeStyle(
                          entry.level,
                        )}`}
                      >
                        {entry.level}
                      </span>

                      {viewports.length > 1 && (
                        <span className="shrink-0 rounded bg-elevated px-1.5 py-[1px] text-[9px] text-ink-muted">
                          {viewportLabelMap.get(entry.viewportId) ??
                            entry.viewportId}
                        </span>
                      )}

                      <div className="min-w-0 flex-1">
                        <div className="whitespace-pre-wrap break-words text-ink">
                          {entry.text}
                        </div>
                        {(entry.url || hasStack) && (
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px] text-ink-muted">
                            {entry.url && (
                              <span
                                className="max-w-md truncate"
                                title={entry.url}
                              >
                                {entry.url}
                                {entry.lineNumber !== undefined
                                  ? `:${entry.lineNumber}`
                                  : ''}
                              </span>
                            )}
                            {hasStack && (
                              <button
                                type="button"
                                onClick={() => toggleStack(entry.id)}
                                className="inline-flex items-center gap-0.5 text-accent-text hover:underline"
                              >
                                {isExpanded ? (
                                  <ChevronDown className="h-3 w-3" />
                                ) : (
                                  <ChevronRight className="h-3 w-3" />
                                )}
                                {isExpanded
                                  ? 'Ocultar stack trace'
                                  : 'Ver stack trace'}
                              </button>
                            )}
                          </div>
                        )}
                        {hasStack && isExpanded && (
                          <pre className="mt-2 overflow-x-auto rounded border border-line bg-surface p-2 text-[10px] text-err whitespace-pre-wrap">
                            {entry.stackTrace}
                          </pre>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
          </div>
        )}
      </div>
    </div>
  );
};
