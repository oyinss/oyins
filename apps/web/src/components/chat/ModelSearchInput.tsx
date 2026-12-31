import { XIcon } from "lucide-react";
import type { ComponentProps } from "react";

import { ComboboxSearchInput } from "../ui/combobox";

/** The shared search field with a button that empties it. */
export function ModelSearchInput({
  onClear,
  clearLabel,
  ...props
}: ComponentProps<typeof ComboboxSearchInput> & {
  readonly onClear: (() => void) | undefined;
  readonly clearLabel: string;
}) {
  return (
    <div className="relative min-w-0 shrink-0 [&_input]:pe-5">
      <ComboboxSearchInput {...props} />
      {onClear ? (
        <button
          type="button"
          aria-label={clearLabel}
          className="absolute end-3 top-3 inline-flex size-5 cursor-pointer items-center justify-center rounded-md text-muted-foreground/70 outline-none transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:bg-foreground/10 focus-visible:text-foreground"
          onMouseDown={(event) => event.preventDefault()}
          onClick={onClear}
        >
          <XIcon className="size-3.5" aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}
