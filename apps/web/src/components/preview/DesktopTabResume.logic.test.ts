import { describe, expect, it } from "vite-plus/test";

import type { ThreadPreviewState } from "../../previewStateStore";
import { isResumableUrl, tabsToSave } from "./DesktopTabResume.logic";

const tab = (tabId: string, url: string, extra: object = {}) => ({
  threadId: "thread",
  tabId,
  navStatus: { _tag: "Success", url, title: "" },
  runtime: "server",
  profileId: "default",
  ...extra,
});

function save(tabs: ReadonlyArray<ReturnType<typeof tab>>, closing: ReadonlyArray<string> = []) {
  return tabsToSave(
    {
      isOpen: true,
      activeSurfaceId: "browser:b",
      surfaces: tabs.map(({ tabId }) => ({
        id: `browser:${tabId}` as const,
        kind: "preview" as const,
        resourceId: tabId,
      })),
    },
    {
      sessions: Object.fromEntries(tabs.map((entry) => [entry.tabId, entry])),
      desktopByTabId: {},
      closingTabIds: new Set(closing),
    } as unknown as ThreadPreviewState,
  );
}

describe("tabsToSave", () => {
  it("keeps agent tabs, query strings and pages whose dev server is down", () => {
    const query = "http://localhost:8000/reports?selectedMonth=12";
    const failed = { _tag: "LoadFailed", url: "http://localhost:8000/", title: "", code: -102 };
    expect(
      save([
        tab("a", query, { automationOwner: "agent", profileId: undefined }),
        tab("b", "", { navStatus: failed }),
      ]),
    ).toEqual([
      { url: query, profileId: "default", active: false },
      { url: "http://localhost:8000/", profileId: "default", active: true },
    ]);
  });

  it("drops incognito, hidden and closing tabs", () => {
    const url = "https://example.com/";
    expect(
      save(
        [
          tab("a", url, { profileId: "incognito" }),
          tab("b", url, { reveal: false }),
          tab("c", url),
        ],
        ["c"],
      ),
    ).toEqual([]);
  });
});

it("never reopens one-time or credential links", () => {
  for (const url of [
    "https://example.com/logout",
    "https://example.com/auth-verify.aspx?t=1",
    "https://example.com/page?access_token=1",
    "https://example.com/#access_token=1",
    "https://example.com/?code=1&state=2",
    "https://user:pass@example.com/",
    "file:///etc/hosts",
  ])
    expect(isResumableUrl(url), url).toBe(false);
  expect(isResumableUrl("https://mail.example.com/u/0/#inbox/abc")).toBe(true);
});
