import {
  Component,
  lazy,
  type ComponentType,
  type ErrorInfo,
  type LazyExoticComponent,
  type ReactNode,
} from 'react';

interface RouteErrorBoundaryProps {
  children: ReactNode;
}

interface RouteErrorBoundaryState {
  error: Error | null;
}

export type PageLoader = () => Promise<{ default: ComponentType }>;

/**
 * One lazy component per page loader, created on first render and reused.
 *
 * The identity has to outlive a suspended mount attempt: when this component
 * suspends on its first render React throws that in-progress tree away and
 * retries from the boundary, so anything created during render (useMemo,
 * useState, a bare lazy() call) is created again on every attempt. Each new
 * lazy() starts a new pending import promise, so the boundary suspends
 * forever and the route never commits — every page sat on the fallback.
 *
 * Caching by loader keeps the same lazy across those retries, so the resolved
 * chunk is finally rendered. RouteErrorBoundary clears the cache on retry so
 * a genuinely failed import still gets a fresh attempt (React.lazy replays a
 * rejection for the same instance).
 */
const lazyPages = new Map<PageLoader, LazyExoticComponent<ComponentType>>();

function getLazyPage(loader: PageLoader): LazyExoticComponent<ComponentType> {
  let page = lazyPages.get(loader);
  if (!page) {
    page = lazy(loader);
    lazyPages.set(loader, page);
  }
  return page;
}

/** Drops cached lazy components so the next render re-runs each import(). */
export function resetLazyPages() {
  lazyPages.clear();
}

export function LazyPage({ loader }: { loader: PageLoader }) {
  const Page = getLazyPage(loader);
  return <Page />;
}

/**
 * Catches failures from lazy-loaded route chunks (LazyPage/React.lazy in
 * App.tsx). A dynamic import() rejects when a chunk 404s, most commonly
 * because the user has an old tab open across a new deploy and the hashed
 * chunk URL no longer exists, or a flaky connection dropped the request.
 * "Retry" clears the error, which swaps this boundary's rendered output
 * back from the fallback to `children`: since that's a different subtree
 * at this position, React remounts it from scratch, giving any LazyPage
 * inside a fresh lazy component and a fresh import() attempt instead of
 * replaying the same rejected one forever. That usually succeeds on a
 * transient network blip. If the chunk itself is gone (stale deploy), the
 * full reload picks up the current index.html and asset manifest instead
 * of retrying the same dead URL forever.
 */
export class RouteErrorBoundary extends Component<
  RouteErrorBoundaryProps,
  RouteErrorBoundaryState
> {
  state: RouteErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): RouteErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Route chunk failed to load', error, info.componentStack);
  }

  private retry = () => {
    // The failed route's lazy component is cached (see LazyPage); drop it so
    // the remount below starts a fresh import() instead of replaying the
    // rejected promise React.lazy holds for that instance.
    resetLazyPages();
    this.setState({ error: null });
  };

  render() {
    if (this.state.error) {
      return (
        <div
          role="alert"
          className="flex min-h-[40vh] flex-col items-center justify-center gap-4 py-16 text-center"
        >
          <p className="font-heading text-sm uppercase tracking-widest text-on-surface">
            This page failed to load
          </p>
          <p className="max-w-sm font-body text-xs leading-relaxed text-on-surface-variant">
            That can happen after a new version ships while this tab was open, or on a flaky
            connection.
          </p>
          <div className="mt-2 flex gap-3">
            <button
              type="button"
              onClick={this.retry}
              className="h-11 border border-primary px-6 font-heading text-[11px] font-semibold uppercase tracking-widest text-primary"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="h-11 bg-primary px-6 font-heading text-[11px] font-semibold uppercase tracking-widest text-surface"
            >
              Reload
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
