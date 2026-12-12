import React from 'react';
import { AlertTriangle, Eraser, RefreshCw, RotateCcw } from 'lucide-react';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error.message || 'An unexpected application error occurred.',
    };
  }

  private handleRetryRender = () => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  private handleClearSyncCacheAndReload = () => {
    try {
      localStorage.removeItem('thor_iso_cloud_hashes_v1');
    } catch {
      // ignore
    }
    window.location.reload();
  };

  override render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    let displayDetail = this.state.errorMessage;
    try {
      const parsed = JSON.parse(this.state.errorMessage) as {
        error?: string;
        operationType?: string;
        path?: string;
      };
      if (parsed && parsed.error) {
        displayDetail = `${parsed.error}${parsed.path ? ` (${parsed.operationType || 'op'} on ${parsed.path})` : ''}`;
      }
    } catch {
      // plain string error
    }

    return (
      <div className="min-h-screen bg-[#F5F5F5] flex items-center justify-center p-4">
        <div className="max-w-lg w-full bg-white rounded-md border border-red-200 shadow-sm p-6 text-center space-y-4">
          <div className="w-12 h-12 rounded-md bg-red-50 text-red-600 flex items-center justify-center mx-auto">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h1 className="font-display text-lg font-bold text-[#222528]">
              System Recovery Notice
            </h1>
            <p className="text-[11px] text-neutral-500">
              Your database and uploaded SHE records remain safely stored. Choose a recovery action below.
            </p>
          </div>
          <p className="text-xs text-neutral-700 bg-neutral-50 border border-neutral-200 rounded p-3 leading-relaxed break-words">
            {displayDetail}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={this.handleRetryRender}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 bg-[#4CAF50] hover:bg-[#43A047] text-white text-xs font-semibold rounded cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Try Re-rendering View</span>
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 bg-[#222528] hover:bg-[#33383C] text-white text-xs font-semibold rounded cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reload Workspace</span>
            </button>
            <button
              type="button"
              onClick={this.handleClearSyncCacheAndReload}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 border border-neutral-300 bg-white hover:bg-neutral-50 text-neutral-700 text-xs font-medium rounded cursor-pointer"
            >
              <Eraser className="w-3.5 h-3.5" />
              <span>Clear Sync Cache</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
}
