import { Component, type ErrorInfo, type ReactNode } from "react";
import {
  copyDiagnosticsForAI,
  recordClientDiagnostic,
  type OrbitClientDiagnostic,
} from "../observability.ts";

interface Props {
  children: ReactNode;
  onExitHome?: () => void;
}

interface State {
  diagnostic: OrbitClientDiagnostic | null;
  copied: boolean;
}

export class WorkspaceErrorBoundary extends Component<Props, State> {
  state: State = { diagnostic: null, copied: false };

  static getDerivedStateFromError(error: Error): Partial<State> {
    const diagnostic = recordClientDiagnostic(
      {
        code: "ORBIT_WORKSPACE_RENDER_CRASH",
        severity: "fatal",
        subsystem: "workspace-ui",
        sourceFile: "src/workspace/WorkspaceApp.tsx",
        summary: error.message || "Workspace encountered an unexpected render error.",
        rootCause: error.stack || error.message || "React component threw during render.",
        remediation: [
          "Click 'Copy Diagnostic Bundle for AI' and paste it to an AI coding agent.",
          "Inspect recentBreadcrumbs and componentStack in the diagnostic bundle.",
          "Reload the workspace or clear local planet state if corrupted.",
        ],
      },
      true
    );
    return { diagnostic };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    recordClientDiagnostic(
      {
        traceId: this.state.diagnostic?.traceId,
        code: "ORBIT_WORKSPACE_COMPONENT_STACK",
        severity: "fatal",
        subsystem: "workspace-ui",
        sourceFile: "src/workspace/ErrorBoundary.tsx",
        summary: error.message || "React component stack captured",
        rootCause: info.componentStack || error.stack || "No component stack available",
        remediation: ["Check the top component in context.componentStack."],
        context: { componentStack: info.componentStack },
      },
      true
    );
  }

  handleCopy = async (): Promise<void> => {
    const ok = await copyDiagnosticsForAI();
    if (ok) {
      this.setState({ copied: true });
      window.setTimeout(() => this.setState({ copied: false }), 2200);
    }
  };

  render(): ReactNode {
    const { diagnostic, copied } = this.state;
    if (!diagnostic) return this.props.children;

    return (
      <div
        style={{
          minHeight: "100dvh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "var(--bg, #040406)",
          color: "var(--text, #f5f5f7)",
          padding: "24px",
          fontFamily: "'Geist', system-ui, sans-serif",
        }}
      >
        <div
          style={{
            maxWidth: "560px",
            width: "100%",
            background: "var(--surface, #0b0b0f)",
            border: "1px solid var(--border, #242429)",
            borderRadius: "14px",
            padding: "24px",
          }}
        >
          <div
            style={{
              fontFamily: "'JetBrains Mono', monospace",
              fontSize: "11px",
              letterSpacing: "0.08em",
              color: "#3b82f6",
              marginBottom: "8px",
            }}
          >
            {diagnostic.code} · {diagnostic.traceId}
          </div>
          <h2 style={{ margin: "0 0 8px", fontSize: "20px", fontWeight: 600 }}>
            Workspace hit a snag
          </h2>
          <p style={{ margin: "0 0 14px", fontSize: "14px", color: "var(--text-muted, #a1a1aa)" }}>
            {diagnostic.summary}
          </p>
          <div
            style={{
              background: "rgba(59, 130, 246, 0.08)",
              border: "1px solid rgba(59, 130, 246, 0.22)",
              borderRadius: "8px",
              padding: "12px",
              fontSize: "12px",
              fontFamily: "'JetBrains Mono', monospace",
              marginBottom: "18px",
              wordBreak: "break-word",
            }}
          >
            <strong>Likely cause:</strong> {diagnostic.rootCause.slice(0, 260)}
          </div>
          <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{
                background: "#2563eb",
                color: "#fff",
                border: "none",
                borderRadius: "8px",
                padding: "9px 14px",
                fontSize: "13px",
                fontWeight: 500,
                cursor: "pointer",
              }}
            >
              Reload Workspace
            </button>
            <button
              type="button"
              onClick={() => void this.handleCopy()}
              style={{
                background: "transparent",
                color: "inherit",
                border: "1px solid var(--border, #2e2e36)",
                borderRadius: "8px",
                padding: "9px 14px",
                fontSize: "13px",
                fontWeight: 500,
                cursor: "pointer",
              }}
            >
              {copied ? "Copied AI Diagnostic Bundle" : "Copy Diagnostic Bundle for AI"}
            </button>
            {this.props.onExitHome && (
              <button
                type="button"
                onClick={this.props.onExitHome}
                style={{
                  background: "transparent",
                  color: "var(--text-muted, #a1a1aa)",
                  border: "1px solid var(--border, #2e2e36)",
                  borderRadius: "8px",
                  padding: "9px 14px",
                  fontSize: "13px",
                  cursor: "pointer",
                }}
              >
                Back to ORBIT
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }
}
