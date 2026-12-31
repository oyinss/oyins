import type { ExecutionProfile } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";
import { CornerDownRight, ShieldCheck, UserRound } from "lucide-react";
import { type MouseEventHandler, type ReactNode, useState } from "react";

import { Button } from "../ui/button";
import { MenuItem, MenuSeparator, MenuShortcut } from "../ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

export interface TerminalProfileChoices {
  readonly launch: (profile?: ExecutionProfile) => void;
  /** A split can also keep the account of the terminal it splits. */
  readonly split: boolean;
}

/** A terminal toolbar button whose hover card also offers the Linux account to use. */
export function TerminalProfileButton({
  profiles,
  onContextMenu,
  label,
  className,
  onClick,
  children,
}: {
  readonly profiles: TerminalProfileChoices;
  readonly onContextMenu?: MouseEventHandler<HTMLButtonElement> | undefined;
  readonly label: string;
  readonly className: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const select = (profile?: ExecutionProfile) => {
    setOpen(false);
    profiles.launch(profile);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next, details) => setOpen(next && details.reason !== "trigger-press")}
    >
      <PopoverTrigger
        openOnHover
        render={
          <button
            type="button"
            className={className}
            onContextMenu={(event) => {
              setOpen(false);
              onContextMenu?.(event);
            }}
            onClick={() => {
              setOpen(false);
              onClick();
            }}
            aria-label={label}
          />
        }
      >
        {children}
      </PopoverTrigger>
      <PopoverPopup
        padding="none"
        align="end"
        sideOffset={4}
        initialFocus={false}
        finalFocus={false}
      >
        <div className="flex min-w-52 flex-col gap-0.5 p-1">
          <div className="px-2 py-1 text-xs font-medium text-muted-foreground">{label}</div>
          <Button variant="ghost" size="sm" onClick={() => select()}>
            <CornerDownRight className="text-muted-foreground" />
            <span className="flex-1 text-left">
              {profiles.split ? gt`Same as current` : gt`Default`}
            </span>
          </Button>
          <div className="my-0.5 h-px bg-border" />
          <Button variant="ghost" size="sm" onClick={() => select("development")}>
            <ShieldCheck className="text-diff-addition" />
            <span className="flex-1 text-left">{gt`Development`}</span>
            <code className="text-xs text-muted-foreground">{"ai-dev"}</code>
          </Button>
          <Button variant="ghost" size="sm" onClick={() => select("personal")}>
            <UserRound className="text-oyins-mark" />
            <span className="flex-1 text-left">{gt`Personal`}</span>
            <code className="text-xs text-muted-foreground">{"oyins"}</code>
          </Button>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

/** The same choices as rows of an open menu. */
export function TerminalProfileItems({ launch }: { launch: (profile?: ExecutionProfile) => void }) {
  const gt = useGT();
  return (
    <>
      <MenuItem onClick={() => launch()}>
        <CornerDownRight aria-hidden className="text-muted-foreground" />
        {gt`Default`}
      </MenuItem>
      <MenuSeparator />
      <MenuItem onClick={() => launch("development")}>
        <ShieldCheck aria-hidden className="text-diff-addition" />
        {gt`Development`}
        <MenuShortcut>{"ai-dev"}</MenuShortcut>
      </MenuItem>
      <MenuItem onClick={() => launch("personal")}>
        <UserRound aria-hidden className="text-oyins-mark" />
        {gt`Personal`}
        <MenuShortcut>{"oyins"}</MenuShortcut>
      </MenuItem>
    </>
  );
}
