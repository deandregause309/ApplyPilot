import { Component, type ReactNode } from 'react';

export class PanelErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    if (!this.state.failed) return this.props.children;

    return (
      <main className="p-5">
        <h1 className="text-xl font-bold">ApplyPilot</h1>
        <p role="alert" className="mt-2 text-sm text-slate-700">ApplyPilot couldn’t render the side panel.</p>
        <button
          type="button"
          className="mt-4 rounded-lg bg-sky-800 px-3.5 py-2 text-sm font-semibold text-white hover:bg-sky-900"
          onClick={() => window.location.reload()}
        >
          Reload panel
        </button>
      </main>
    );
  }
}
