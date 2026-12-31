import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { DesktopUpdateNeedsAgent } from "@t3tools/contracts/ipc";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useDesktopUpdateState } from "../../state/desktopUpdate";
import { readProjects } from "../../state/entities";
import { readPrimaryEnvironmentId } from "../../state/environments";
import { stackedThreadToast, toastManager } from "../ui/toast";

const KEEP_FEATURES = `My features matter more than a quick merge:
- Read both sides of each file before you change it. Keep what my change does and what T3 Code changed.
- Never settle a file by taking one whole side. If the two really cannot work together, stop and ask me.
- Prefer keeping my code in my own files, with small hooks in T3 Code's files.
- Do not remove or loosen anything in scripts/personal-features.json to make a check pass.`;

function fixPrompt({ reason, details, folder, logPath }: DesktopUpdateNeedsAgent): string {
  const list = details.map((detail) => `- ${detail}`).join("\n");
  const problem =
    reason === "clash"
      ? `The T3 Code update clashes with my changes. In ${folder}, merge upstream/main into the personal branch.\n\nClashing files:\n${list}`
      : `The T3 Code update merged into the personal branch in ${folder}, but my feature checks failed, so nothing was installed. Find what broke and fix it.\n\nFailed checks:\n${list}`;
  // oxlint-disable-next-line t3code/no-untranslated-copy -- instructions for an agent
  return `${problem}

Full log: ${logPath}

${KEEP_FEATURES}

Then run the checks and tests for the files you touched, and node scripts/check-personal-features.ts. Tell me in plain words what clashed, what you kept from each side, and anything I should look at. Wait for my OK before you commit and run t3update.`;
}

/** Offers a chat with the instructions ready when an update needs changes to the checkout. */
export function UpdateFixToast() {
  const gt = useGT();
  const needsAgent = useDesktopUpdateState()?.needsAgent;
  const openThread = useNewThreadHandler();

  const copyInstructions = async (prompt: string) => {
    await navigator.clipboard.writeText(prompt);
    toastManager.add({
      type: "info",
      title: gt`Instructions copied`,
      description: gt`Paste them into a chat for this project.`,
    });
  };

  const fixInChat = async (update: DesktopUpdateNeedsAgent) => {
    const prompt = fixPrompt(update);
    const environmentId = readPrimaryEnvironmentId();
    const project = readProjects().find(
      (candidate) =>
        candidate.environmentId === environmentId && candidate.workspaceRoot === update.folder,
    );
    const opened = project
      ? await openThread(scopeProjectRef(project.environmentId, project.id), {
          // The update builds from this checkout, so a worktree would not help.
          envMode: "local",
          worktreePath: null,
          environmentSelection: "manual",
          prompt,
        }).catch(() => null)
      : null;
    // A draft that already has text keeps it.
    const placed =
      opened !== null &&
      useComposerDraftStore.getState().getComposerDraft(opened.draftId)?.prompt === prompt;
    if (!placed) await copyInstructions(prompt);
  };

  const showToast = useEffectEvent(() => {
    const update = needsAgent;
    if (!update) return null;
    const toastId = toastManager.add(
      stackedThreadToast({
        type: "warning",
        title:
          update.reason === "clash"
            ? gt`The update clashes with your changes`
            : gt`The update failed your feature checks`,
        description: (
          <>
            {update.reason === "clash"
              ? gt`Nothing was changed. An agent can merge it and keep your features.`
              : gt`Your app was not changed. An agent can find what broke.`}
            {update.details.length > 0 ? (
              <span className="mt-1 block text-xs wrap-anywhere">
                {update.details.slice(0, 4).join(", ")}
                {update.details.length > 4 ? ` +${update.details.length - 4}` : null}
              </span>
            ) : null}
          </>
        ),
        timeout: 0,
        actionProps: {
          children: gt`Fix in chat`,
          onClick: () => {
            toastManager.close(toastId);
            void fixInChat(update);
          },
        },
      }),
    );
    return toastId;
  });

  const id = needsAgent?.id;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens and closes an imperative toastManager toast for the desktop updater's current failure
  useEffect(() => {
    // The id, not the object: every state push sends a new object for the same failure.
    if (id === undefined) return;
    const toastId = showToast();
    return () => {
      if (toastId !== null) toastManager.close(toastId);
    };
  }, [id]);

  return null;
}
