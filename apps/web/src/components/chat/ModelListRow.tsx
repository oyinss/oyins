import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { T, useGT } from "gt-react";
import { memo, useState } from "react";
import { CheckIcon, StarIcon } from "lucide-react";
import { getDisplayModelName } from "./providerIconUtils";
import { ComboboxItem } from "../ui/combobox";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import { Kbd } from "../ui/kbd";
import { cn } from "~/lib/utils";
import { modelPickerModelKey } from "./modelPickerKeys";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const FAVORITE_DRAG_TYPE = "application/x-t3-favorite-model";

function providerSubtitle(providerDisplayName: string, subProvider: string | undefined): string {
  const sub = subProvider?.trim();
  if (!sub) return providerDisplayName;
  const provider = providerDisplayName.trim();
  if (sub === provider || sub.toLowerCase().startsWith(`${provider.toLowerCase()} `)) return sub;
  return `${provider} · ${sub}`;
}

export const ModelListRow = memo(function ModelListRow(props: {
  index: number;
  slug: string;
  name: string;
  subProvider?: string | undefined;
  instanceId: ProviderInstanceId;
  driverKind: ProviderDriverKind;
  providerDisplayName: string;
  providerAccentColor?: string | undefined;
  acpRegistryAgentId?: string | undefined;
  acpRegistryIconUrl?: string | undefined;
  isFavorite: boolean;
  isSelected: boolean;
  /** Marks this instance apart from another of the same provider. */
  showInstanceBadge: boolean;
  providerBadgeText?: string | undefined;
  showNewBadge?: boolean;
  unavailable?: boolean;
  jumpLabel?: string | null;
  disabledReason?: string | null;
  onMoveFavorite: ((source: string, target: string) => void) | undefined;
  onContextMenu?: React.MouseEventHandler | undefined;
  onToggleFavorite: (instanceId: ProviderInstanceId, slug: string) => void;
}) {
  const gt = useGT();
  const model = {
    slug: props.slug,
    name: props.name,
    subProvider: props.subProvider,
  };
  const displayName = getDisplayModelName(model);
  const subtitle = providerSubtitle(props.providerDisplayName, props.subProvider);

  const key = modelPickerModelKey(props.instanceId, props.slug);
  const [dropTarget, setDropTarget] = useState(false);
  const row = (
    <ComboboxItem
      onContextMenu={props.onContextMenu}
      hideIndicator
      selectedFill={false}
      index={props.index}
      value={key}
      draggable={Boolean(props.onMoveFavorite && !props.disabledReason)}
      onPointerDownCapture={(event) => {
        if (props.onMoveFavorite && event.pointerType === "mouse") event.preventBaseUIHandler();
      }}
      onMouseDown={(event) => {
        if (props.onMoveFavorite) event.preventBaseUIHandler();
      }}
      onMouseUp={(event) => {
        if (props.onMoveFavorite) event.preventBaseUIHandler();
      }}
      onDragStart={(event) => {
        if (!props.onMoveFavorite || (event.target as Element).closest("button")) {
          event.preventDefault();
          return;
        }
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData(FAVORITE_DRAG_TYPE, key);
        event.stopPropagation();
      }}
      onDragOver={(event) => {
        if (!props.onMoveFavorite || !event.dataTransfer.types.includes(FAVORITE_DRAG_TYPE)) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "move";
        setDropTarget(true);
      }}
      onDragLeave={() => setDropTarget(false)}
      onDrop={(event) => {
        if (!props.onMoveFavorite || !event.dataTransfer.types.includes(FAVORITE_DRAG_TYPE)) return;
        event.preventDefault();
        event.stopPropagation();
        setDropTarget(false);
        props.onMoveFavorite(event.dataTransfer.getData(FAVORITE_DRAG_TYPE), key);
      }}
      disabled={Boolean(props.disabledReason)}
      accent={props.isSelected || dropTarget}
      className={cn(
        "group relative w-full !min-w-0 max-w-full cursor-pointer items-start",
        props.onMoveFavorite && "cursor-grab active:cursor-grabbing",
        props.disabledReason &&
          "data-disabled:pointer-events-auto data-disabled:cursor-not-allowed",
      )}
    >
      <ProviderInstanceIcon
        driverKind={props.driverKind}
        displayName={props.providerDisplayName}
        accentColor={props.providerAccentColor}
        acpRegistryAgentId={props.acpRegistryAgentId}
        acpRegistryIconUrl={props.acpRegistryIconUrl}
        showBadge={props.showInstanceBadge}
        badgeText={props.providerBadgeText}
        className="mt-0.5 size-4 self-start"
        size="compact"
        iconClassName="size-4"
        indicatorBackground="var(--popover)"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-left">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="min-w-0 break-words text-sm font-semibold leading-snug">
            {displayName}
          </span>
          {props.showNewBadge ? (
            <span
              className="shrink-0 rounded border border-update/35 bg-update/15 px-0.5 py-px text-3xs font-bold uppercase leading-none tracking-wide text-update-foreground"
              aria-label={gt`New model`}
            >
              {gt({ context: "badge on a newly added model" })`New`}
            </span>
          ) : null}
          {props.unavailable ? (
            <Badge variant="outline" size="sm">
              <T context="badge on a model that cannot be selected">Unavailable</T>
            </Badge>
          ) : null}
        </div>
        <span
          className="min-w-0 break-words text-xs leading-snug text-muted-foreground"
          data-model-picker-provider-label="true"
        >
          {subtitle}
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1.5 self-center">
        <SharedTooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              onClick={(event) => {
                event.stopPropagation();
                props.onToggleFavorite(props.instanceId, props.slug);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Escape") event.stopPropagation();
              }}
              disabled={Boolean(props.disabledReason)}
              aria-label={props.isFavorite ? gt`Remove from favorites` : gt`Add to favorites`}
            >
              <StarIcon
                className={cn(
                  "size-3.5 sm:size-3",
                  props.isFavorite
                    ? "fill-current text-warning"
                    : "text-muted-foreground/60 group-hover:text-muted-foreground group-data-highlighted:text-muted-foreground",
                )}
              />
            </Button>
          }
          label={props.isFavorite ? gt`Remove from favorites` : gt`Add to favorites`}
          align="center"
        />
        {props.jumpLabel ? (
          <Kbd variant="outline" className="h-6">
            {props.jumpLabel}
          </Kbd>
        ) : null}
        <span className="flex size-3.5 shrink-0 items-center justify-center">
          {props.isSelected ? (
            <CheckIcon className="size-4 text-primary" aria-hidden="true" />
          ) : null}
        </span>
      </div>
    </ComboboxItem>
  );

  if (!props.disabledReason) {
    return row;
  }

  return (
    <SharedTooltipTrigger
      render={row}
      label={props.disabledReason}
      side="left"
      align="center"
      disabled={false}
    />
  );
});
