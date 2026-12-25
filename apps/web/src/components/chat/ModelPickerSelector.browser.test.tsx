import {
  MODEL_PICKER_JUMP_KEYBINDING_COMMANDS,
  type ResolvedKeybindingsConfig,
} from "@t3tools/contracts/keybindings";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { ProviderModelPicker } from "./ProviderModelPicker";

const openai = ProviderInstanceId.make("openai");
const opencode = ProviderInstanceId.make("opencode-go");

const entries = deriveProviderInstanceEntries([
  {
    instanceId: openai,
    driver: ProviderDriverKind.make("codex"),
    displayName: "OpenAI",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
  },
  {
    instanceId: opencode,
    driver: ProviderDriverKind.make("opencode"),
    displayName: "OpenCode Go",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
  },
]);

const modelOptions = new Map([
  [
    openai,
    [
      { slug: "gpt-6-3-astra", name: "GPT-6.3-Astra" },
      { slug: "gpt-6-2-sol", name: "GPT-6.2-Sol" },
      { slug: "gpt-6-luna", name: "GPT-6-Luna" },
    ],
  ],
  [
    opencode,
    [
      { slug: "claude-haiku", name: "Claude Haiku" },
      { slug: "deepseek-v4-1-flash", name: "DeepSeek V4.1 Flash 1214" },
      { slug: "glm-5-3", name: "GLM-5.3" },
    ],
  ],
]);

// Ctrl on Linux and Windows; Cmd on macOS, through the shared `mod` modifier.
const keybindings: ResolvedKeybindingsConfig = MODEL_PICKER_JUMP_KEYBINDING_COMMANDS.map(
  (command, index) => ({
    command,
    shortcut: {
      key: String(index + 1),
      metaKey: false,
      ctrlKey: true,
      shiftKey: false,
      altKey: false,
      modKey: false,
    },
  }),
);

function Picker() {
  const [model, setModel] = useState("gpt-6-3-astra");
  const [instanceId, setInstanceId] = useState(openai);
  return (
    <>
      <output aria-label="Selected model">
        {instanceId}:{model}
      </output>
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={instanceId}
        model={model}
        lockedProvider={null}
        instanceEntries={entries}
        keybindings={keybindings}
        modelOptionsByInstance={modelOptions}
        triggerAriaLabel="Choose model"
        footer={<div data-testid="picker-footer">Footer</div>}
        onInstanceModelChange={(nextInstance, selected) => {
          setInstanceId(nextInstance);
          setModel(selected);
        }}
      />
    </>
  );
}

async function openPicker() {
  await page.getByRole("button", { name: "Choose model" }).click();
  await expect.element(page.getByPlaceholder("Search models...")).toBeVisible();
}

it("searches by model and provider name", async () => {
  await using _screen = await render(<Picker />);
  await openPicker();
  await expect.element(page.getByRole("option", { name: /GPT-6\.2-Sol/ })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /DeepSeek V4\.1 Flash/ })).toBeVisible();

  await userEvent.type(page.getByPlaceholder("Search models..."), "opencode");
  await expect.element(page.getByRole("option", { name: /DeepSeek V4\.1 Flash/ })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /GPT-6\.2-Sol/ })).not.toBeInTheDocument();

  await userEvent.clear(page.getByPlaceholder("Search models..."));
  await userEvent.type(page.getByPlaceholder("Search models..."), "gpt-6.2");
  await expect.element(page.getByRole("option", { name: /GPT-6\.2-Sol/ })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /GLM-5\.3/ })).not.toBeInTheDocument();
});

it("filters by the provider in the sidebar, and All models restores every provider", async () => {
  await using _screen = await render(<Picker />);
  await openPicker();
  await expect.element(page.getByRole("option", { name: /GLM-5\.3/ })).toBeVisible();

  await page.getByRole("button", { name: "OpenAI", exact: true }).click();
  await expect.element(page.getByRole("option", { name: /GPT-6\.2-Sol/ })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /GLM-5\.3/ })).not.toBeInTheDocument();

  const search = page.getByPlaceholder("Search models...");
  await userEvent.type(search, "opencode");
  await expect.element(page.getByRole("option", { name: /GLM-5\.3/ })).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("button", { name: "OpenAI", exact: true }))
    .toHaveAttribute("aria-pressed", "true");

  await page.getByRole("button", { name: "Clear search" }).click();
  await expect.element(search).toHaveValue("");
  await expect.element(search).toHaveFocus();
  await expect.element(page.getByRole("option", { name: /GPT-6\.2-Sol/ })).toBeVisible();

  await page.getByRole("button", { name: "All models" }).click();
  await expect.element(page.getByRole("option", { name: /GLM-5\.3/ })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /GPT-6\.2-Sol/ })).toBeVisible();
});

it("Ctrl+2 picks the second shortcut model and closes the picker", async () => {
  await using screen = await render(<Picker />);
  await openPicker();
  await expect.element(page.getByRole("option", { name: /Ctrl\+2/ })).toBeVisible();

  await userEvent.keyboard("{Control>}2{/Control}");

  await expect
    .element(screen.getByRole("status", { name: "Selected model" }))
    .toHaveTextContent(`${openai}:gpt-6-2-sol`);
  await expect.element(page.getByPlaceholder("Search models...")).not.toBeInTheDocument();
});

it("arrow keys move the highlight, Enter selects, and Escape closes without picking", async () => {
  await using screen = await render(<Picker />);
  await openPicker();

  await userEvent.keyboard("{ArrowDown}{Enter}");
  await expect
    .element(screen.getByRole("status", { name: "Selected model" }))
    .toHaveTextContent(`${openai}:gpt-6-2-sol`);

  await page.getByRole("button", { name: "Choose model" }).click();
  await expect.element(page.getByPlaceholder("Search models...")).toBeVisible();
  await userEvent.keyboard("{ArrowDown}{Escape}");
  await expect.element(page.getByPlaceholder("Search models...")).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("status", { name: "Selected model" }))
    .toHaveTextContent(`${openai}:gpt-6-2-sol`);
});

it("keeps the footer under the list", async () => {
  await using _screen = await render(<Picker />);
  await openPicker();
  await expect.element(page.getByTestId("picker-footer")).toBeVisible();
});
