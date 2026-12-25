import { Component, type ErrorInfo, type ReactNode } from "react";

interface RegionErrorBoundaryProps {
  /** Human name of the region, used in the fallback and the log line. */
  region: string;
  /** Render nothing on failure (overlays) instead of the inline notice. */
  silent?: boolean;
  children: ReactNode;
}

interface RegionErrorBoundaryState {
  error: Error | null;
}

/**
 * A leaf-level boundary: one shell region or overlay can fail without taking
 * the rest of the OS down with it. The root boundary still owns fatal boot
 * errors; this one keeps a broken sidebar, module surface or overlay local and
 * recoverable ("Try again" re-renders the region).
 */
export class RegionErrorBoundary extends Component<
  RegionErrorBoundaryProps,
  RegionErrorBoundaryState
> {
  state: RegionErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): RegionErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[RegionErrorBoundary:${this.props.region}]`, error, info);
  }

  private readonly retry = (): void => {
    this.setState({ error: null });
  };

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.silent) return null;
    return (
      <div
        role="alert"
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center"
      >
        <p className="text-[length:var(--t-13)] font-medium text-foreground">
          The {this.props.region} hit an error.
        </p>
        <p className="max-w-sm text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
          {error.message || "Something failed while rendering."}
        </p>
        <button
          type="button"
          onClick={this.retry}
          className="mt-1 inline-flex h-7 items-center rounded-[var(--shape-control)] border border-border bg-secondary px-3 text-[length:var(--t-12)] font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Try again
        </button>
      </div>
    );
  }
}
