import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { useOverlayContext, type OverlayChangeFn } from './OverlayContext';

export interface DarkSelectOption<T extends string = string> {
  value: T;
  label: string;
  sublabel?: string;
  badge?: string;
  disabled?: boolean;
}

export interface DarkSelectProps<T extends string = string> {
  value: T;
  options: Array<DarkSelectOption<T>>;
  onChange: (value: T) => void;
  placeholder?: string;
  disabled?: boolean;
  title?: string;
  className?: string;
  menuMinWidth?: number;
  overlayId?: string;
  onOverlayChange?: OverlayChangeFn;
  mono?: boolean;
}

interface MenuPosition {
  left: number;
  top?: number;
  bottom?: number;
  minWidth: number;
  maxHeight: number;
}

export function DarkSelect<T extends string = string>({
  value,
  options,
  onChange,
  placeholder = 'Selecionar...',
  disabled = false,
  title,
  className = '',
  menuMinWidth,
  overlayId,
  onOverlayChange,
  mono = false,
}: DarkSelectProps<T>): React.ReactElement {
  const autoId = useId();
  const resolvedOverlayId = overlayId ?? `dark-select-${autoId}`;
  const contextOverlayChange = useOverlayContext();
  const notifyOverlay = onOverlayChange ?? contextOverlayChange;

  const [open, setOpen] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState(0);
  const [menuPos, setMenuPos] = useState<MenuPosition | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value) ?? null,
    [options, value],
  );

  const computeMenuPosition = useCallback((): MenuPosition | null => {
    const el = triggerRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const minW = Math.max(rect.width, menuMinWidth ?? 160);
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const openUpward = spaceBelow < 180 && spaceAbove > spaceBelow;
    const left = Math.max(
      8,
      Math.min(rect.left, window.innerWidth - minW - 8),
    );

    if (openUpward) {
      return {
        left,
        bottom: Math.max(8, window.innerHeight - rect.top + 4),
        minWidth: minW,
        maxHeight: Math.min(280, Math.max(120, spaceAbove - 8)),
      };
    }

    return {
      left,
      top: rect.bottom + 4,
      minWidth: minW,
      maxHeight: Math.min(280, Math.max(120, spaceBelow - 8)),
    };
  }, [menuMinWidth]);

  const closeMenu = useCallback(() => {
    setOpen(false);
    notifyOverlay?.(resolvedOverlayId, false);
  }, [notifyOverlay, resolvedOverlayId]);

  const openMenu = useCallback(() => {
    if (disabled) return;
    const pos = computeMenuPosition();
    setMenuPos(pos);
    const currentIdx = Math.max(
      0,
      options.findIndex((o) => o.value === value && !o.disabled),
    );
    setHighlightedIdx(currentIdx);
    notifyOverlay?.(resolvedOverlayId, true);
    setOpen(true);
  }, [disabled, computeMenuPosition, options, value, notifyOverlay, resolvedOverlayId]);

  const toggleMenu = () => {
    if (open) {
      closeMenu();
    } else {
      openMenu();
    }
  };

  // Guarantee overlay release if unmounted while open
  useEffect(() => {
    return () => {
      notifyOverlay?.(resolvedOverlayId, false);
    };
  }, [notifyOverlay, resolvedOverlayId]);

  // Keyboard & resize listeners while open
  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeMenu();
        triggerRef.current?.focus();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setHighlightedIdx((prev) => {
          for (let step = 1; step <= options.length; step++) {
            const idx = (prev + step) % options.length;
            if (!options[idx]?.disabled) return idx;
          }
          return prev;
        });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setHighlightedIdx((prev) => {
          for (let step = 1; step <= options.length; step++) {
            const idx = (prev - step + options.length) % options.length;
            if (!options[idx]?.disabled) return idx;
          }
          return prev;
        });
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        const item = options[highlightedIdx];
        if (item && !item.disabled) {
          onChange(item.value);
          closeMenu();
          triggerRef.current?.focus();
        }
      }
    };

    const handleReposition = () => {
      setMenuPos(computeMenuPosition());
    };

    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('resize', handleReposition);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('resize', handleReposition);
    };
  }, [open, options, highlightedIdx, onChange, closeMenu, computeMenuPosition]);

  return (
    <div className={`relative inline-flex ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        title={title}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={toggleMenu}
        className={`flex h-full w-full items-center justify-between gap-1.5 rounded-md border bg-canvas px-2.5 text-left text-[11px] text-ink transition focus:outline-none disabled:cursor-not-allowed disabled:opacity-45 ${
          open
            ? 'border-accent ring-1 ring-accent/25'
            : 'border-line hover:border-line-strong'
        } ${mono ? 'font-mono' : ''}`}
      >
        <span className="truncate">
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-ink-muted transition-transform ${
            open ? 'rotate-180 text-accent' : ''
          }`}
        />
      </button>

      {open && menuPos && (
        <>
          <div
            className="fixed inset-0 z-[70]"
            onMouseDown={(e) => {
              e.preventDefault();
              closeMenu();
            }}
          />
          <div
            role="listbox"
            style={{
              left: `${menuPos.left}px`,
              top: menuPos.top !== undefined ? `${menuPos.top}px` : undefined,
              bottom:
                menuPos.bottom !== undefined ? `${menuPos.bottom}px` : undefined,
              minWidth: `${menuPos.minWidth}px`,
              maxHeight: `${menuPos.maxHeight}px`,
            }}
            className="surface-popover fixed z-[80] overflow-y-auto rounded-lg border border-line-strong bg-surface p-1"
          >
            {options.map((opt, idx) => {
              const isSelected = opt.value === value;
              const isHighlighted = idx === highlightedIdx;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  disabled={opt.disabled}
                  onMouseEnter={() => setHighlightedIdx(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    if (opt.disabled) return;
                    onChange(opt.value);
                    closeMenu();
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-[11px] transition disabled:cursor-not-allowed disabled:opacity-40 ${
                    isSelected
                      ? 'bg-accent-soft text-accent-text'
                      : isHighlighted
                        ? 'bg-elevated text-ink'
                        : 'text-ink-secondary hover:bg-elevated'
                  } ${mono ? 'font-mono' : ''}`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{opt.label}</div>
                    {opt.sublabel && (
                      <div className="truncate font-mono text-[10px] text-ink-muted">
                        {opt.sublabel}
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {opt.badge && (
                      <span className="rounded bg-elevated px-1.5 py-[1px] font-mono text-[9px] text-ink-muted">
                        {opt.badge}
                      </span>
                    )}
                    {isSelected && (
                      <Check className="h-3.5 w-3.5 text-accent" />
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
