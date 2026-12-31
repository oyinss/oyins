import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect } from "react";

import { readLocalStorageValue, writeLocalStorageValue } from "../../hooks/useLocalStorage";
import {
  readThreadPreviewState,
  setActivePreviewTab,
  useThreadPreviewState,
} from "../../previewStateStore";
import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { previewEnvironment } from "../../state/preview";
import { useAtomCommand } from "../../state/use-atom-command";
import { isResumableUrl, SavedTabs, tabsToSave } from "./DesktopTabResume.logic";
import { openPreviewSession } from "./openPreviewSession";

/** The server run each thread's tabs were last reopened for; a new run starts with no tabs. */
const resumedEpochs = new Map<string, string | null>();
const resumingKeys = new Set<string>();

function saveTabs(key: string, ...current: Parameters<typeof tabsToSave>) {
  const next = tabsToSave(...current);
  if (JSON.stringify(next) !== JSON.stringify(readLocalStorageValue(key, [], SavedTabs)))
    writeLocalStorageValue(key, next, [], SavedTabs);
}

/** Remembers a thread's browser tabs and reopens them the first time it is shown after a restart. */
export function DesktopTabResume({ threadRef }: { threadRef: ScopedThreadRef }) {
  const key = "oyins:browser-tabs:" + scopedThreadKey(threadRef);
  const preview = useThreadPreviewState(threadRef);
  const panel = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, threadRef),
  );
  const openPreview = useAtomCommand(previewEnvironment.open);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- saves tabs to, and reopens them from, localStorage once the server has listed the surviving ones
  useEffect(() => {
    if (!preview.listLoaded || resumingKeys.has(key)) return;
    if (!resumedEpochs.has(key) || resumedEpochs.get(key) !== preview.serverEpoch) {
      resumedEpochs.set(key, preview.serverEpoch);
      const tabs = readLocalStorageValue(key, [], SavedTabs).filter((tab) =>
        isResumableUrl(tab.url),
      );
      if (Object.keys(preview.sessions).length === 0 && tabs.length > 0) {
        // Nothing is saved until every tab is back, so quitting midway keeps the full list.
        resumingKeys.add(key);
        void (async () => {
          for (const { active, ...tab } of tabs) {
            const result = await openPreviewSession({ openPreview, threadRef, ...tab });
            if (result._tag !== "Success" || !active) continue;
            setActivePreviewTab(threadRef, result.value.tabId);
            useRightPanelStore.getState().openBrowser(threadRef, result.value.tabId);
          }
        })().finally(() => {
          resumingKeys.delete(key);
          saveTabs(
            key,
            selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef),
            readThreadPreviewState(threadRef),
          );
        });
        return;
      }
    }
    saveTabs(key, panel, preview);
  }, [key, threadRef, preview, panel, openPreview]);
  return null;
}
