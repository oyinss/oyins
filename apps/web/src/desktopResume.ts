import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import * as Schema from "effect/Schema";
import { readLocalStorageValue, writeLocalStorageValue } from "./hooks/useLocalStorage";
import type { AppRouter } from "./router";
import { resolveThreadRouteTarget } from "./threadRoutes";

const key = "oyins:last-thread";
let startupThread: string | null = null;

export function trackDesktopThread(router: AppRouter) {
  if (router.state.location.pathname === "/") {
    startupThread = readLocalStorageValue(key, "", Schema.String);
  }
  router.subscribe("onResolved", () => {
    if (router.state.location.pathname === "/") return;
    startupThread = null;
    const match = router.state.matches.at(-1);
    if (match?.routeId !== "/_chat/$environmentId/$threadId") return;
    const target = resolveThreadRouteTarget(match.params);
    if (target?.kind === "server") {
      writeLocalStorageValue(key, scopedThreadKey(target.threadRef), "", Schema.String);
    }
  });
}

export function takeStartupThread() {
  const saved = startupThread;
  startupThread = null;
  return saved;
}
