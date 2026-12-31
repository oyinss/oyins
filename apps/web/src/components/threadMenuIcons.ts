import type { ContextMenuItem } from "@t3tools/contracts/ipc";

/** Matches the icons the chat header's thread menu gives the same actions. */
const THREAD_MENU_ICONS: Readonly<Record<string, string>> = {
  pin: "pin",
  unpin: "pin-off",
  snooze: "clock",
  unsnooze: "clock",
  settle: "circle-check",
  unsettle: "circle-check",
  "mark-unread": "mail-open",
  rename: "pencil",
  "regenerate-title": "refresh-cw",
  organize: "folder-tree",
  group: "list-tree",
  ungroup: "ungroup",
  "move-workspace": "folder",
  "turn-into-project": "folder-plus",
  "new-thread-on-branch": "message-square-plus",
  popout: "square-arrow-out-up-right",
  "hand-off": "monitor-up",
  "continue-elsewhere": "monitor-up",
  "share-guest": "user-plus",
  "copy-thread": "link",
  copy: "copy",
  "copy-thread-id": "hash",
  "copy-branch": "git-branch",
  "copy-path": "folder",
  archive: "archive",
  delete: "trash",
};

/** Adds an icon to each known thread action that has none, submenus included. */
export function withThreadMenuIcons<T extends string>(
  items: ReadonlyArray<ContextMenuItem<T>>,
): ReadonlyArray<ContextMenuItem<T>> {
  return items.map((item) => {
    const icon = item.icon ?? THREAD_MENU_ICONS[item.id];
    return {
      ...item,
      ...(icon ? { icon } : {}),
      ...(item.children ? { children: withThreadMenuIcons(item.children) } : {}),
    };
  });
}
