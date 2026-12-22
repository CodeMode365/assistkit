import { Component, useEffect, useRef, useState, type ComponentType, type ErrorInfo, type ReactNode } from "react";
import "../playground/demos.css";

interface BoundaryState {
  readonly error: Error | undefined;
}

class DemoBoundary extends Component<{ readonly children: ReactNode }, BoundaryState> {
  override state: BoundaryState = { error: undefined };

  static getDerivedStateFromError(error: unknown): BoundaryState {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("Live demo crashed", error, info.componentStack);
  }

  override render(): ReactNode {
    if (this.state.error) {
      return (
        <div className="demo-failed" role="alert">
          <p>This demo stopped with an error: {this.state.error.message}</p>
          <button
            type="button"
            className="button"
            onClick={() => {
              this.setState({ error: undefined });
            }}
          >
            Restart the demo
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export interface DemoProps {
  /** Loads the demo's code only when the reader scrolls near it, so pages stay light. */
  readonly load: () => Promise<{ default: ComponentType }>;
  readonly title: string;
  /** One sentence: what to try. */
  readonly hint?: ReactNode;
  /** Height reserved while loading, to keep the page from jumping. */
  readonly minHeight?: number | undefined;
  readonly wide?: boolean | undefined;
}

/**
 * A frame for a live demo. Demos run only in the browser: the pre-rendered page shows the frame,
 * and the demo starts when it comes into view.
 */
export function Demo({ load, title, hint, minHeight = 360, wide = false }: DemoProps): ReactNode {
  const frame = useRef<HTMLElement>(null);
  const [Loaded, setLoaded] = useState<ComponentType | undefined>(undefined);
  const [failure, setFailure] = useState<string | undefined>(undefined);

  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    let cancelled = false;
    const start = (): void => {
      load().then(
        (module) => {
          if (!cancelled) setLoaded(() => module.default);
        },
        (error: unknown) => {
          if (!cancelled) setFailure(error instanceof Error ? error.message : String(error));
        },
      );
    };
    if (typeof IntersectionObserver === "undefined") {
      start();
      return () => {
        cancelled = true;
      };
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          start();
        }
      },
      { rootMargin: "300px" },
    );
    observer.observe(element);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [load]);

  return (
    <section ref={frame} className={wide ? "demo demo-wide" : "demo"} aria-label={`Live demo: ${title}`}>
      <header className="demo-head">
        <span className="demo-live" aria-hidden="true" />
        <h4 className="demo-title">{title}</h4>
        {hint !== undefined && <p className="demo-hint">{hint}</p>}
      </header>
      <div className="demo-body" style={Loaded ? undefined : { minHeight }}>
        {failure !== undefined ? (
          <p className="demo-failed" role="alert">
            The demo could not load: {failure}. Check your connection and reload the page.
          </p>
        ) : Loaded ? (
          <DemoBoundary>
            <Loaded />
          </DemoBoundary>
        ) : (
          <p className="demo-loading">Starting the demo…</p>
        )}
      </div>
    </section>
  );
}
