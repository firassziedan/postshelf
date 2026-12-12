import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { outlineButton } from './importUi.tsx';
import { Logo } from './Logo.tsx';

/**
 * What the app shows instead of itself when a part of it failed to draw. It names nothing from the library and not the
 * error: the error can quote a post, and this screen may be what a phone on the sofa shows to anyone looking.
 */
export function ErrorFallback({ onReload }: { onReload: () => void }) {
  return (
    <main className="brand-glow grid min-h-dvh place-items-center bg-canvas ps-4 pe-4 py-10 text-fg">
      <div role="alert" className="flex w-full max-w-sm flex-col items-center gap-6 text-center">
        <Logo className="size-16 rounded-[18px] shadow-float" />
        <h1 className="text-xl font-semibold tracking-tight">Something went wrong</h1>
        <p className="text-sm text-muted">The page stopped working. Reloading it usually brings it back.</p>
        <button type="button" autoFocus onClick={onReload} className={outlineButton}>
          Reload
        </button>
      </div>
    </main>
  );
}

type ErrorScreenProps = { children: ReactNode };
type ErrorScreenState = { failed: boolean };

/**
 * Catches an error thrown while the app draws, which would otherwise unmount the whole page and leave it blank, and
 * shows the fallback in its place. The app's one class: React has no hook for this. It sits inside the lock's gate
 * (main.tsx), so a lock still unmounts it with the app and the veil still covers it (A14).
 */
export class ErrorScreen extends Component<ErrorScreenProps, ErrorScreenState> {
  override state: ErrorScreenState = { failed: false };

  static getDerivedStateFromError = (): ErrorScreenState => ({ failed: true });

  // The component stack says which part failed; with the build's source maps the console reads it back as source.
  override componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error(error, info.componentStack);
  }

  override render() {
    // A reload passes through the page's beforeunload guard, so a note held only in memory still asks first (A14b).
    if (this.state.failed) return <ErrorFallback onReload={() => location.reload()} />;
    return this.props.children;
  }
}
