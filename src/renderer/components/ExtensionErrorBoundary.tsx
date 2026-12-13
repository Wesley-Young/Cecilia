import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  extensionId: string;
  fallback?: ReactNode;
  children: ReactNode;
}

interface State {
  hasError: boolean;
}

/** Isolates render-time errors from an extension's UI contribution so the rest of Cecilia keeps running. */
export class ExtensionErrorBoundary extends Component<Props, State> {
  override state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[extension:${this.props.extensionId}] UI contribution crashed`, error, info.componentStack);
  }

  override render() {
    if (this.state.hasError) return this.props.fallback ?? null;
    return this.props.children;
  }
}
