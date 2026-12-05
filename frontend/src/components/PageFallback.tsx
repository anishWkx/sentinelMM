import React from 'react';

export const PageLoadingFallback: React.FC<{ readonly label?: string }> = ({
  label = 'Loading module...',
}) => (
  <div className="panel" role="status" aria-live="polite">
    <div className="editorial-label">SentinelMM Workstation</div>
    <div className="tabular champagne-accent" style={{ marginTop: 6, fontSize: 13 }}>
      {label}
    </div>
  </div>
);

interface ErrorBoundaryProps {
  readonly resetKey: string;
  readonly children: React.ReactNode;
}

interface ErrorBoundaryState {
  readonly hasError: boolean;
  readonly message: string;
}

export class LazyPageBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public override state: ErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  public static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error.message || 'Unable to render requested view',
    };
  }

  public override componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false, message: '' });
    }
  }

  public override render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div className="alert-banner" role="alert">
          <strong>View Load Error:</strong> {this.state.message}. Try switching tabs or reloading.
        </div>
      );
    }
    return this.props.children;
  }
}
