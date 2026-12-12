import { Component, type ErrorInfo, type ReactNode } from 'react';

/**
 * Last line of defence: if a render throws, the whole page used to unmount and
 * the user got a grey rectangle with nothing on it and no way back. Now a bad
 * page is replaced by a real message, the app chrome (nav, player) survives,
 * and the failing route re-mounts on the next navigation.
 */

interface Props {
  children: ReactNode;
  /** changing this (the route key) clears a caught error */
  resetKey: string;
  /** shown instead of the generic copy, when known */
  scope?: 'page' | 'app';
}

interface State {
  error: Error | null;
}

export default class AppErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Keep it in the console so a report can be copied out of devtools.
    console.error('JACos crashed while rendering:', error, info.componentStack);
  }

  componentDidUpdate(prev: Props): void {
    if (prev.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;

    const scope = this.props.scope ?? 'page';
    return (
      <div className={scope === 'app' ? 'crash-panel crash-panel-app' : 'page container crash-panel'} role="alert">
        <h1 className="crash-title">{scope === 'app' ? 'JACo’s hit a snag' : 'This page could not be drawn'}</h1>
        <p className="crash-text">
          Something in the page broke — not your library. Reloading usually clears it, and your likes and
          playlists are untouched.
        </p>
        <pre className="crash-detail">{String(error?.message || error)}</pre>
        {error?.stack && (
          <details className="crash-trace">
            <summary>Where it broke</summary>
            <pre className="crash-detail">{error.stack}</pre>
          </details>
        )}
        <div className="crash-actions">
          <button className="btn btn-orange-solid" onClick={() => window.location.reload()}>Reload the page</button>
          <a className="btn btn-outline" href="/">Back to Home</a>
        </div>
        {scope === 'page' && (
          <p className="crash-hint">Or just pick another page — this one re-opens fresh.</p>
        )}
      </div>
    );
  }
}
