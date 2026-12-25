import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

function clearAppStorage(): void {
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key && key.startsWith('arxiv-feed:')) keysToRemove.push(key);
    }
    for (const key of keysToRemove) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage access errors
  }

  try {
    const sessionKeysToRemove: string[] = [];
    for (let i = 0; i < window.sessionStorage.length; i += 1) {
      const key = window.sessionStorage.key(i);
      if (key && key.startsWith('arxiv-feed:')) sessionKeysToRemove.push(key);
    }
    for (const key of sessionKeysToRemove) {
      window.sessionStorage.removeItem(key);
    }
  } catch {
    // Ignore storage access errors
  }
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error.message || 'An unexpected error occurred.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Unhandled UI error:', error, info.componentStack);
  }

  private handleReload = (): void => {
    window.location.reload();
  };

  private handleClearAndReload = (): void => {
    clearAppStorage();
    window.location.reload();
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <main className="error-boundary" role="alert">
        <div className="paper-card error-boundary-card">
          <h1 className="paper-title">Something went wrong</h1>
          <p className="paper-meta">
            ArXiv Feed encountered an unexpected display error. Reload to continue, or clear your
            local cache if the issue persists.
          </p>
          {this.state.message && <p className="error-boundary-detail">{this.state.message}</p>}
          <div className="error-boundary-actions">
            <button type="button" className="btn-primary" onClick={this.handleReload}>
              Reload
            </button>
            <button type="button" className="btn-secondary" onClick={this.handleClearAndReload}>
              Clear Local Cache &amp; Reload
            </button>
          </div>
        </div>
      </main>
    );
  }
}
