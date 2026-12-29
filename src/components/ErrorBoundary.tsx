import React from "react";

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/**
 * Top-level crash guard (Spec 004): a render error shows a readable
 * diagnostic in the app's own dark blueprint theme instead of a silent white
 * screen. Success path is fully transparent (renders children as-is).
 */
export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error): void {
    console.error("INSANE-EFFECTS render error:", error);
  }

  render(): React.ReactNode {
    if (!this.state.error) {
      return this.props.children;
    }
    return (
      <div
        style={{
          minHeight: "100vh",
          background: "#0E1014",
          fontFamily: "'Segoe UI', Tahoma, Arial, sans-serif",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "24px",
        }}
      >
        <div
          style={{
            background: "#151820",
            border: "1px solid rgba(255,255,255,0.08)",
            borderRadius: "10px",
            boxShadow: "0 8px 30px rgba(0,0,0,0.5)",
            padding: "24px",
            maxWidth: "340px",
          }}
        >
          <h2 style={{ margin: "0 0 8px 0", fontSize: "16px", color: "#f87171" }}>
            INSANE-EFFECTS ran into a problem
          </h2>
          <p style={{ margin: "0 0 12px 0", fontSize: "13px", color: "#8B95A7", lineHeight: 1.5 }}>
            The interface hit an unexpected error and stopped rendering. Reloading usually clears
            transient faults; if it persists, note the message below.
          </p>
          <pre
            style={{
              margin: "0 0 16px 0",
              padding: "10px",
              background: "#0E1014",
              border: "1px solid rgba(255,255,255,0.08)",
              borderRadius: "6px",
              fontSize: "11px",
              color: "#fca5a5",
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
            }}
          >
            {this.state.error.message}
          </pre>
          <button
            onClick={() => window.location.reload()}
            style={{
              background: "#3B82F6",
              color: "white",
              border: "none",
              borderRadius: "4px",
              fontSize: "13px",
              fontWeight: 600,
              cursor: "pointer",
              padding: "8px 16px",
            }}
          >
            Reload
          </button>
        </div>
      </div>
    );
  }
}
