import { createRoot, type Root } from "react-dom/client";
import { recordBreadcrumb, recordPerfMetric } from "../observability.ts";
import type { PlanetRecord } from "../planet-store.ts";
import { WorkspaceErrorBoundary } from "./ErrorBoundary.tsx";
import { WorkspaceApp } from "./WorkspaceApp.tsx";

export interface MountWorkspaceOptions {
  planet: PlanetRecord;
  signedInUser: string | null;
  onExitHome: () => void;
  onOpenDashboard: () => void;
  onSwitchPlanet: (slug: string) => void;
  onAuthUpdated: (handle: string) => void;
}

export function mountPlanetWorkspace(
  container: HTMLElement,
  opts: MountWorkspaceOptions
): () => void {
  const t0 = performance.now();
  recordBreadcrumb("workspace", `Mounting planet ${opts.planet.slug}`);
  const root: Root = createRoot(container);
  root.render(
    <WorkspaceErrorBoundary onExitHome={opts.onExitHome}>
      <WorkspaceApp
        initialPlanet={opts.planet}
        signedInUser={opts.signedInUser}
        onExitHome={opts.onExitHome}
        onOpenDashboard={opts.onOpenDashboard}
        onSwitchPlanet={opts.onSwitchPlanet}
        onAuthUpdated={opts.onAuthUpdated}
      />
    </WorkspaceErrorBoundary>
  );
  requestAnimationFrame(() => {
    recordPerfMetric("workspaceMountMs", performance.now() - t0);
  });

  return () => {
    root.unmount();
  };
}
