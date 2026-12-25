import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { DEFAULT_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Schema from "effect/Schema";
import { useEffect, useRef } from "react";
import {
  useThreadRecentHistory,
  BROWSER_HISTORY_MAX_ENTRIES_PER_PROJECT,
} from "../../browserHistoryStore";
import { readLocalStorageValue, writeLocalStorageValue } from "../../hooks/useLocalStorage";
import {
  previewNavStatus,
  useThreadPreviewState,
  setActivePreviewTab,
} from "../../previewStateStore";
import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { previewEnvironment } from "../../state/preview";
import { useAtomCommand } from "../../state/use-atom-command";
import { openPreviewSession } from "./openPreviewSession";

const Visits = Schema.Array(
  Schema.Struct({ at: Schema.Number, origin: Schema.String, active: Schema.Boolean }),
);
const attempted = new Set<string>();

export function resumableOrigin(raw: string) {
  const url = URL.parse(raw);
  if (!url || url.username || url.password || url.search || url.hash) return null;
  if (
    url.protocol !== "https:" &&
    !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
  )
    return null;
  if (
    /\b(auth|oauth|logout|signout|reset|callback|verify|token|invite|unsubscribe)\b/i.test(
      url.pathname,
    )
  )
    return null;
  return url.origin;
}

export function DesktopTabResume({ threadRef }: { threadRef: ScopedThreadRef }) {
  const key = "oyins:browser-visits:" + scopedThreadKey(threadRef);
  const history = useThreadRecentHistory(threadRef, BROWSER_HISTORY_MAX_ENTRIES_PER_PROJECT);
  const { listLoaded, sessions, desktopByTabId, closingTabIds } = useThreadPreviewState(threadRef);
  const panel = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, threadRef),
  );
  const openPreview = useAtomCommand(previewEnvironment.open);
  const previous = useRef<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reconcile saved history references once the server has listed surviving tabs
  useEffect(() => {
    if (!listLoaded) return;
    if (!attempted.has(key)) {
      attempted.add(key);
      if (Object.keys(sessions).length === 0) {
        const visits = readLocalStorageValue(key, [], Visits);
        if (visits.length === 0) return;
        writeLocalStorageValue(key, [], [], Visits);
        for (const visit of visits) {
          const matches = history.filter((entry) => entry.lastVisitedAt === visit.at);
          const url = matches.length === 1 ? matches[0]?.url : undefined;
          if (!url || resumableOrigin(url) !== visit.origin) continue;
          void openPreviewSession({
            openPreview,
            threadRef,
            url,
            profileId: DEFAULT_BROWSER_PROFILE_ID,
          }).then((result) => {
            if (result._tag !== "Success" || !visit.active) return;
            setActivePreviewTab(threadRef, result.value.tabId);
            useRightPanelStore.getState().openBrowser(threadRef, result.value.tabId);
          });
        }
        return;
      }
    }
    const visits = panel.surfaces.flatMap((surface) => {
      if (
        surface.kind !== "preview" ||
        !surface.resourceId ||
        closingTabIds.has(surface.resourceId)
      )
        return [];
      const tab = sessions[surface.resourceId];
      if (
        !tab ||
        tab.headless ||
        tab.automationOwner ||
        tab.openerTabId ||
        tab.reveal === false ||
        tab.profileId !== DEFAULT_BROWSER_PROFILE_ID
      )
        return [];
      const nav = previewNavStatus(tab, desktopByTabId[tab.tabId] ?? null);
      if (nav._tag !== "Success") return [];
      const url = nav.url;
      const origin = resumableOrigin(url);
      const entry = history.find((item) => item.url === url);
      return origin && entry
        ? [
            {
              at: entry.lastVisitedAt,
              origin,
              active: panel.isOpen && panel.activeSurfaceId === surface.id,
            },
          ]
        : [];
    });
    const serialized = JSON.stringify(visits);
    if (previous.current === serialized) return;
    previous.current = serialized;
    writeLocalStorageValue(key, visits, [], Visits);
  }, [
    key,
    history,
    listLoaded,
    sessions,
    desktopByTabId,
    closingTabIds,
    panel,
    threadRef,
    openPreview,
  ]);
  return null;
}
