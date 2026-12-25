import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ProviderOptionSelection } from "@t3tools/contracts/model";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import { createModelCapabilities } from "@t3tools/shared/model";
import { mSource } from "gt-react";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { ComposerPickerFooter } from "./ComposerModelEffort";
import { resolveRuntimeModeOption } from "./runtimeModeConfig";
import type { TraitsSelectionInput } from "./TraitsPicker";

// Shaped like Devin over ACP: its session mode comes first, and its reasoning id is its own.
const models: ReadonlyArray<ServerProviderModel> = [
  {
    slug: "fusion",
    name: "Fusion (Claude Opus 5.5 Medium + SWE-2 High)",
    isCustom: false,
    capabilities: createModelCapabilities({
      optionDescriptors: [
        {
          id: "mode",
          label: "Session Mode",
          type: "select",
          currentValue: "bypass",
          options: [
            { id: "code", label: "Code" },
            { id: "plan", label: "Plan" },
            { id: "bypass", label: "Bypass Permissions" },
          ],
        },
        {
          id: "thought_level",
          label: "Thinking",
          type: "select",
          role: "reasoning",
          currentValue: "medium",
          options: [
            { id: "low", label: "Low" },
            { id: "medium", label: "Medium" },
            { id: "high", label: "High" },
          ],
        },
        { id: "auto_approve", label: "Auto-approve tools", type: "boolean", currentValue: false },
      ],
    }),
  },
];

const RUNTIME_MODES: ReadonlyArray<RuntimeMode> = [
  "approval-required",
  "auto-accept-edits",
  "full-access",
];
const runtimeModeOptions = RUNTIME_MODES.map((mode) => resolveRuntimeModeOption(mode, mSource));

// Pi models carry no current or default thinking level until one is picked.
const piModels: ReadonlyArray<ServerProviderModel> = [
  {
    slug: "hy4-flash",
    name: "Hy4 flash",
    isCustom: false,
    capabilities: createModelCapabilities({
      optionDescriptors: [
        {
          id: "thinking",
          label: "Thinking",
          type: "select",
          role: "reasoning",
          options: [
            { id: "off", label: "Off" },
            { id: "high", label: "High" },
          ],
        },
      ],
    }),
  },
];

function traitsInput(
  modelOptions: ReadonlyArray<ProviderOptionSelection>,
  onModelOptionsChange: (next: ReadonlyArray<ProviderOptionSelection> | undefined) => void,
  pi = false,
): TraitsSelectionInput {
  return pi
    ? {
        provider: ProviderDriverKind.make("pi"),
        instanceId: ProviderInstanceId.make("pi"),
        models: piModels,
        model: "hy4-flash",
        modelOptions,
        onModelOptionsChange,
      }
    : {
        provider: ProviderDriverKind.make("acpRegistry"),
        instanceId: ProviderInstanceId.make("devin"),
        models,
        model: "fusion",
        modelOptions,
        onModelOptionsChange,
      };
}

function Footer(props: { onRuntimeModeChange: (mode: RuntimeMode) => void; pi?: boolean }) {
  const [options, setOptions] = useState<ReadonlyArray<ProviderOptionSelection>>([]);
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode>("full-access");
  return (
    <ComposerPickerFooter
      traits={traitsInput(options, (next) => setOptions(next ?? []), props.pi ?? false)}
      runtimeMode={runtimeMode}
      runtimeModeOptions={runtimeModeOptions}
      onRuntimeModeChange={(mode) => {
        props.onRuntimeModeChange(mode);
        setRuntimeMode(mode);
      }}
    />
  );
}

it("lists only the reasoning levels the model supports and writes the pick to the agent", async () => {
  await using screen = await render(<Footer onRuntimeModeChange={vi.fn()} />, { router: false });

  // Reasoning is the first menu; its levels come from the model, not a fixed list.
  await page.getByRole("button", { name: "Thinking: Medium" }).click();
  await expect.element(page.getByRole("menuitemradio", { name: /^High/ })).toBeVisible();
  await expect.element(page.getByRole("menuitemradio", { name: /^Low/ })).toBeVisible();
  await expect
    .element(page.getByRole("menuitemradio", { name: /Extra High/ }))
    .not.toBeInTheDocument();
  await page.getByRole("menuitemradio", { name: /^High/ }).click();
  await expect.element(screen.getByRole("button", { name: "Thinking: High" })).toBeInTheDocument();
});

it("shows other agent options such as session mode and writes them the same way", async () => {
  await using screen = await render(<Footer onRuntimeModeChange={vi.fn()} />, { router: false });

  await page.getByRole("button", { name: "Session Mode: Bypass Permissions" }).click();
  await page.getByRole("menuitemradio", { name: "Plan" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Session Mode: Plan" }))
    .toBeInTheDocument();
});

it("switches a boolean option with an On and Off menu", async () => {
  await using screen = await render(<Footer onRuntimeModeChange={vi.fn()} />, { router: false });

  await page.getByRole("button", { name: "Auto-approve tools: Off" }).click();
  await page.getByRole("menuitemradio", { name: /^On/ }).click();
  await expect
    .element(screen.getByRole("button", { name: "Auto-approve tools: On" }))
    .toBeInTheDocument();
});

it("shows bars instead of the word Thinking when a Pi model has no thinking level yet", async () => {
  await using screen = await render(<Footer onRuntimeModeChange={vi.fn()} pi />, {
    router: false,
  });

  const trigger = page.getByRole("button", { name: "Thinking", exact: true });
  await expect.element(trigger).toBeVisible();
  await expect.element(trigger).not.toHaveTextContent("Thinking");
  expect(trigger.element().querySelector("[data-composer-effort-glyph]")).not.toBeNull();

  await trigger.click();
  await expect.element(page.getByRole("menuitemradio", { name: /^High/ })).toBeVisible();
  await page.getByRole("menuitemradio", { name: /^High/ }).click();
  await expect.element(screen.getByRole("button", { name: "Thinking: High" })).toBeInTheDocument();
});

it("changes permissions through the runtime mode, and never picks one on its own", async () => {
  const onRuntimeModeChange = vi.fn();
  await using screen = await render(<Footer onRuntimeModeChange={onRuntimeModeChange} />, {
    router: false,
  });

  await page.getByRole("button", { name: "Permissions: Full access" }).click();
  expect(onRuntimeModeChange).not.toHaveBeenCalled();
  await page.getByRole("menuitemradio", { name: "Supervised" }).click();
  expect(onRuntimeModeChange).toHaveBeenCalledWith("approval-required");
  await expect
    .element(screen.getByRole("button", { name: "Permissions: Supervised" }))
    .toBeInTheDocument();
});
