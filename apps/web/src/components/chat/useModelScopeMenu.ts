import { RegistryContext } from "@effect/atom-react";
import type { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import { threadSupportsProviderHandoff } from "@t3tools/client-runtime/state/thread-workflows";
import { createModelSelection } from "@t3tools/shared/model";
import { useGT } from "gt-react";
import { useContext } from "react";
import { useComposerDraftStore, type ComposerThreadTarget } from "../../composerDraftStore";

import { useUpdateEnvironmentSettings } from "../../hooks/useSettings";

import { environmentThreadDetails, environmentThreadShells } from "../../state/threads";
import { toastManager } from "../ui/toast";

export function useModelScopeMenu(environmentId: EnvironmentId | null) {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  return (
    action: "current" | "open" | "default",
    instanceId: ProviderInstanceId,
    model: string,
    select: () => void,
    close: () => void,
  ) => {
    if (!environmentId) return;
    if (action === "current") return select();
    close();
    const pick = createModelSelection(instanceId, model);
    const apply = () => {
      const store = useComposerDraftStore.getState();
      const targets: ComposerThreadTarget[] = [];
      let skipped = 0;
      for (const thread of registry.get(environmentThreadShells.liveNavigationThreadShellsAtom)) {
        if (thread.environmentId !== environmentId || thread.workflowRun || thread.delegatedFrom)
          continue;
        const target = { environmentId, threadId: thread.id };
        if (
          thread.providerInstanceId !== instanceId &&
          (thread.activeProviderThreadId || thread.latestRun) &&
          !threadSupportsProviderHandoff(
            registry.get(environmentThreadDetails.quietThreadAtom(target))?.projection,
          )
        ) {
          skipped++;
          continue;
        }
        targets.push(target);
      }
      for (const draft of Object.values(store.draftThreadsByThreadKey)) {
        if (draft.environmentId === environmentId)
          targets.push({ environmentId, threadId: draft.threadId });
      }
      store.setOpenModelSelections(targets, pick);
      const count = targets.length;
      toastManager.add({
        type: skipped ? "warning" : "success",
        title: action === "default" ? gt`Default model saved` : gt`Model updated`,
        description: gt`Next message: ${{ model }}. Sessions updated: ${{ count }}. Skipped: ${{ skipped }}.`,
      });
    };
    if (action === "default") updateSettings({ defaultModelSelection: pick }, { onSaved: apply });
    else apply();
  };
}
