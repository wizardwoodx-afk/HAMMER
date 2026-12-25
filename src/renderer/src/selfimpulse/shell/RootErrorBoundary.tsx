import { Component, type ErrorInfo, type ReactNode } from 'react'
import { GateMark } from '../components/GateIcons'

interface RootErrorBoundaryProps {
  children: ReactNode
}

interface RootErrorBoundaryState {
  error: Error | null
  copied: boolean
}

/**
 * Top-level boundary for the whole renderer. Without it, any uncaught render
 * error unmounts the React tree and leaves a permanent blank window with no
 * way back. This keeps a recoverable screen with Reload / Quit instead.
 */
export class RootErrorBoundary extends Component<RootErrorBoundaryProps, RootErrorBoundaryState> {
  state: RootErrorBoundaryState = { error: null, copied: false }

  static getDerivedStateFromError(error: Error): Partial<RootErrorBoundaryState> {
    return { error, copied: false }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('RootErrorBoundary caught a render error', error, info)
    /* Persist the component stack synchronously: intermittent boot
       crashes (#185 update-depth loops) vanish before DevTools can
       attach, but the NEXT successful launch can still read exactly
       which component tree was looping when this one died. One slot,
       overwritten per crash — a support artifact, not a log. */
    try {
      window.localStorage.setItem(
        'selfimpulse.last-error.v1',
        JSON.stringify({
          at: new Date().toISOString(),
          message: String(error?.message ?? error).slice(0, 500),
          stack: String(error?.stack ?? '').slice(0, 3000),
          componentStack: String(info?.componentStack ?? '').slice(0, 6000),
        }),
      )
    } catch {
      /* storage unavailable — the console line above still stands */
    }
  }

  private readonly reload = (): void => {
    window.location.reload()
  }

  private readonly copyError = (): void => {
    const { error } = this.state
    if (!error) return
    const detail = [error.message, error.stack].filter(Boolean).join('\n\n')
    void navigator.clipboard?.writeText(detail).then(() => {
      this.setState({ copied: true })
    }).catch(() => undefined)
  }

  private readonly quit = (): void => {
    window.close()
  }

  render(): ReactNode {
    const { error, copied } = this.state
    if (!error) return this.props.children
    return (
      <div className="fatal-state flex h-dvh min-h-0 flex-col items-center justify-center gap-3 bg-background text-foreground">
        <GateMark size={30} />
        <h1>The workspace hit an unexpected error</h1>
        <p>{error.message || 'Reload the window to recover, or copy the error details below.'}</p>
        <div className="flex items-center gap-2">
          <button type="button" onClick={this.reload}>Reload</button>
          <button type="button" onClick={this.copyError}>{copied ? 'Copied' : 'Copy error'}</button>
          <button type="button" onClick={this.quit}>Quit</button>
        </div>
      </div>
    )
  }
}