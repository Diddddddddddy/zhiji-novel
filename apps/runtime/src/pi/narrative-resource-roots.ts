import { join } from "node:path";
import { homedir } from "node:os";

export interface NarrativeResourceRoots {
  readonly bundledRoot: string;
  readonly globalRoot: string;
  readonly projectRoots: readonly string[];
  readonly agentDir: string;
  readonly defaultWorkspaceCwd: string;
  readonly defaultSessionDir: string;
}

export function resolveProjectWorkspaceCwd(dataDir: string, projectId?: string | null | undefined): string {
  if (!projectId) {
    return join(dataDir, "pi", "workspace-default");
  }
  return join(dataDir, "projects", projectId, "pi-workspace");
}

export function resolveSessionDir(dataDir: string, projectId?: string | null | undefined): string {
  const cwd = resolveProjectWorkspaceCwd(dataDir, projectId);
  return join(cwd, "sessions");
}

export function resolveResourceRoots(dataDir: string, projectWorkspaceDir?: string | undefined): NarrativeResourceRoots {
  const globalRoot = join(dataDir, "pi", "global");
  const agentDir = join(dataDir, "pi", "agent");
  const defaultWorkspaceCwd = resolveProjectWorkspaceCwd(dataDir);
  const defaultSessionDir = resolveSessionDir(dataDir);

  const projectRoots: string[] = [];
  if (projectWorkspaceDir) {
    projectRoots.push(join(projectWorkspaceDir, ".pi"));
  }

  return {
    bundledRoot: join(process.cwd(), "apps", "runtime", "resources", "pi"),
    globalRoot,
    projectRoots,
    agentDir,
    defaultWorkspaceCwd,
    defaultSessionDir
  };
}
