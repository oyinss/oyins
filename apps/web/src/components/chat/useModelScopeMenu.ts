import { RegistryContext } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { checkThreadHandoff } from "@t3tools/client-runtime/state/thread-workflows";
import { createModelSelection } from "@t3tools/shared/model";
import { useGT } from "gt-react";
import * as Effect from "effect/Effect";
import { createElement, useContext } from "react";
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
    const apply = async () => {
      const store = useComposerDraftStore.getState();
      const targets: ComposerThreadTarget[] = [];
      const issues: string[] = [];
      const sessions = () =>
        registry
          .get(environmentThreadShells.liveNavigationThreadShellsAtom)
          .filter(
            (thread) =>
              thread.environmentId === environmentId &&
              !thread.workflowRun &&
              !thread.delegatedFrom,
          );
      const initial = sessions();
      const decisions = await Effect.runPromise(
        Effect.forEach(
          initial,
          (thread) =>
            thread.providerInstanceId !== instanceId &&
            (thread.activeProviderThreadId || thread.latestRun)
              ? checkThreadHandoff(
                  registry,
                  environmentThreadDetails.stateAtom({ environmentId, threadId: thread.id }),
                )
              : Effect.succeed(true),
          { concurrency: 4 },
        ),
      );
      const visible = new Set(sessions().map((thread) => thread.id));
      for (const [index, thread] of initial.entries()) {
        if (!visible.has(thread.id)) continue;
        const target = { environmentId, threadId: thread.id };
        const decision = decisions[index];
        if (!decision) {
          const reason =
            decision === false ? gt`Provider switching unavailable` : gt`Could not load session`;
          issues.push(thread.title + " (" + reason + ")");
          continue;
        }
        targets.push(target);
      }
      const skipped = issues.length;
      for (const draft of Object.values(store.draftThreadsByThreadKey)) {
        if (draft.environmentId === environmentId)
          targets.push({ environmentId, threadId: draft.threadId });
      }
      store.setOpenModelSelections(targets, pick);
      const count = targets.length;
      const summary = gt`Next message: ${{ model }}. Sessions updated: ${{ count }}. Skipped: ${{ skipped }}.`;
      toastManager.add({
        type: skipped ? "warning" : "success",
        title: action === "default" ? gt`Default model saved` : gt`Model updated`,
        description: skipped
          ? createElement(
              "span",
              { className: "block max-h-48 overflow-y-auto whitespace-pre-line break-words" },
              [summary, ...issues].join("\n"),
            )
          : summary,
        ...(skipped ? { timeout: 0 } : {}),
      });
    };
    if (action === "default")
      updateSettings({ defaultModelSelection: pick }, { onSaved: () => void apply() });
    else void apply();
  };
}
