import React from 'react';
import { AlertTriangle, RotateCw } from 'lucide-react';

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[NavEasy UI ErrorBoundary]', error, info.componentStack);
    void window.naveasy?.setViewsSuspended(true).catch(() => {});
  }

  private handleReset = (): void => {
    void window.naveasy?.setViewsSuspended(false).catch(() => {});
    this.setState({ hasError: false, error: null });
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="flex h-screen w-screen items-center justify-center bg-canvas p-6 text-ink">
        <div className="surface-modal w-full max-w-lg rounded-2xl border border-err-border bg-surface p-6">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-err-border bg-err-bg text-err">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              <h1 className="text-sm font-semibold text-ink">
                Erro inesperado na interface do NavEasy
              </h1>
              <p className="mt-1 text-xs text-ink-muted">
                A interface foi isolada com segurança. As telas nativas foram
                pausadas temporariamente para evitar sobreposição.
              </p>
            </div>
          </div>

          {this.state.error && (
            <pre className="mt-4 max-h-48 overflow-auto rounded-lg border border-line bg-canvas p-3 font-mono text-[11px] text-err whitespace-pre-wrap break-words">
              {this.state.error.message}
              {this.state.error.stack ? `\n\n${this.state.error.stack}` : ''}
            </pre>
          )}

          <div className="mt-5 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-lg border border-line bg-canvas px-3.5 py-1.5 text-xs font-medium text-ink-secondary transition hover:bg-elevated hover:text-ink"
            >
              Recarregar Janela
            </button>
            <button
              type="button"
              onClick={this.handleReset}
              className="flex items-center gap-1.5 rounded-lg bg-accent px-4 py-1.5 text-xs font-medium text-accent-fg transition hover:bg-accent-hover"
            >
              <RotateCw className="h-3.5 w-3.5" />
              Restaurar Interface
            </button>
          </div>
        </div>
      </div>
    );
  }
}
