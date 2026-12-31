import {
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
} from "@t3tools/contracts/browserProfile";
import type { PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import * as Schema from "effect/Schema";

import { previewNavStatus, type ThreadPreviewState } from "../../previewStateStore";
import type { ThreadRightPanelState } from "../../rightPanelStore";

export const SavedTabs = Schema.Array(
  Schema.Struct({ url: Schema.String, profileId: Schema.String, active: Schema.Boolean }),
);
export type SavedTabs = typeof SavedTabs.Type;

const ONE_TIME_PATH =
  /\b(auth|oauth2?|log-?out|sign-?out|reset|callback|verify|token|invite|unsubscribe)\b/i;
const ONE_TIME_PARAM = /token|secret|password|signature|ticket|^(code|state|otp|sig)$/i;

/** Pages that act when loaded, or carry a credential, are neither saved nor opened again. */
export function isResumableUrl(raw: string): boolean {
  const url = URL.parse(raw);
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) return false;
  if (url.username || url.password || ONE_TIME_PATH.test(url.pathname)) return false;
  const hashParams = new URLSearchParams(url.hash.replace(/^#[^?]*\?|^#/, ""));
  return ![...url.searchParams.keys(), ...hashParams.keys()].some((name) =>
    ONE_TIME_PARAM.test(name),
  );
}

function resumableTab(tab: PreviewSessionSnapshot, state: ThreadPreviewState) {
  const profileId = tab.profileId ?? DEFAULT_BROWSER_PROFILE_ID;
  if (tab.reveal === false || profileId === INCOGNITO_BROWSER_PROFILE_ID) return null;
  // A page that is loading or failed counts too: its dev server may only be stopped.
  const nav = previewNavStatus(tab, state.desktopByTabId[tab.tabId] ?? null);
  return nav._tag !== "Idle" && isResumableUrl(nav.url) ? { url: nav.url, profileId } : null;
}

/** The panel's browser tabs, in tab order, as they should reopen after a restart. */
export function tabsToSave(
  panel: Pick<ThreadRightPanelState, "isOpen" | "activeSurfaceId" | "surfaces">,
  state: ThreadPreviewState,
): SavedTabs {
  return panel.surfaces.flatMap((surface) => {
    if (surface.kind !== "preview" || !surface.resourceId) return [];
    if (state.closingTabIds.has(surface.resourceId)) return [];
    const session = state.sessions[surface.resourceId];
    const tab = session ? resumableTab(session, state) : null;
    return tab ? [{ ...tab, active: panel.isOpen && panel.activeSurfaceId === surface.id }] : [];
  });
}
