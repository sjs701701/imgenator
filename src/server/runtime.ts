import "server-only";

import { getCodexBridge } from "@/server/codex/bridge";
import { GenerationManager } from "@/server/generation-manager";
import { ProjectStore } from "@/server/project-store";

type ToneStudioRuntime = typeof globalThis & {
  __toneStudioProjectStore?: ProjectStore;
  __toneStudioGenerationManager?: GenerationManager;
};

const runtime = globalThis as ToneStudioRuntime;

export function getProjectStore(): ProjectStore {
  runtime.__toneStudioProjectStore ??= new ProjectStore({ workspaceRoot: process.cwd() });
  return runtime.__toneStudioProjectStore;
}

export function getGenerationManager(): GenerationManager {
  runtime.__toneStudioGenerationManager ??= new GenerationManager({
    store: getProjectStore(),
    bridge: getCodexBridge(),
  });
  return runtime.__toneStudioGenerationManager;
}
