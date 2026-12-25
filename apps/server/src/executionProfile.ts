import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import {
  DEFAULT_EXECUTION_PROFILE,
  type ExecutionProfile,
  type ServerSettings as ServerSettingsValue,
} from "@t3tools/contracts/settings";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ServerConfig from "./config.ts";
import { managedWorktreesDirectories } from "./worktreesDirectory.ts";
import type * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import type * as ServerSettings from "./serverSettings.ts";
import {
  type ActiveExecutionProfile,
  type DevelopmentProfileRuntime,
  EXECUTION_PROFILES_CONFIG_PATH,
  PERSONAL_PROFILE,
} from "./process/executionProfile.ts";

export * from "./process/executionProfile.ts";

const EXECUTION_PROFILES_STATE_FILE = "execution-profiles.json";

interface ExecutionProfilesState {
  readonly version: 1;
  readonly activatedAt: string;
  readonly threads: Readonly<Record<string, ExecutionProfile>>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseState(raw: string): ExecutionProfilesState | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || typeof parsed.activatedAt !== "string" || !isRecord(parsed.threads)) {
      return undefined;
    }
    const threads: Record<string, ExecutionProfile> = {};
    for (const [threadId, profile] of Object.entries(parsed.threads)) {
      if (profile === "personal" || profile === "development") threads[threadId] = profile;
    }
    return { version: 1, activatedAt: parsed.activatedAt, threads };
  } catch {
    return undefined;
  }
}

function parseRuntimeConfig(raw: string): Option.Option<DevelopmentProfileRuntime> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !isRecord(parsed.profiles)) return Option.none();
    const development = parsed.profiles.development;
    if (
      !isRecord(development) ||
      typeof development.helper !== "string" ||
      typeof development.home !== "string"
    ) {
      return Option.none();
    }
    return Option.some({
      helper: development.helper,
      home: development.home,
    });
  } catch {
    return Option.none();
  }
}

function activeProfileFor(
  profile: ExecutionProfile,
  development: Option.Option<DevelopmentProfileRuntime>,
  sourceHome: string,
  worktreeRoots: ReadonlyArray<string>,
): ActiveExecutionProfile {
  if (profile !== "development") return { profile: "personal", sourceHome };
  return Option.match(development, {
    onNone: () => ({ profile: "personal", sourceHome }),
    onSome: (runtime) => ({
      profile: "development",
      development: runtime,
      sourceHome,
      worktreeRoots,
    }),
  });
}

export interface ExecutionProfileDependencies {
  readonly terminalProfile?: ExecutionProfile;
  readonly draftCwd?: string;
  readonly projectStore?:
    | import("./orchestration-v2/ProjectStore.ts").ProjectStoreV2["Service"]
    | undefined;
  readonly projectionStore?: ProjectionStore.ProjectionStoreV2["Service"] | undefined;
  readonly serverSettings?: ServerSettings.ServerSettingsService["Service"] | undefined;
}

export interface ExecutionProfileServiceShape {
  readonly terminalProfiles?: boolean;
  readonly resolveForThread: (
    threadId: ThreadId,
    dependencies: ExecutionProfileDependencies,
  ) => Effect.Effect<ActiveExecutionProfile>;
}

export class ExecutionProfileService extends Context.Service<
  ExecutionProfileService,
  ExecutionProfileServiceShape
>()("t3/executionProfile/ExecutionProfileService") {}

export const layer = Layer.effect(
  ExecutionProfileService,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* ServerConfig.ServerConfig;
    const sourceHome = yield* HostProcess.HomeDirectory;
    const statePath = path.join(config.stateDir, EXECUTION_PROFILES_STATE_FILE);
    const lock = yield* Semaphore.make(1);

    const developmentRuntime = yield* fs.readFileString(EXECUTION_PROFILES_CONFIG_PATH).pipe(
      Effect.map(parseRuntimeConfig),
      Effect.catchCause(() => Effect.succeed(Option.none<DevelopmentProfileRuntime>())),
    );

    const nowIso = Effect.map(DateTime.now, DateTime.formatIso);
    const initialState: ExecutionProfilesState = {
      version: 1,
      activatedAt: yield* nowIso,
      threads: {},
    };
    const stateRef = yield* Ref.make(initialState);

    const formatState = (state: ExecutionProfilesState): string =>
      `${JSON.stringify(state, null, 2)}\n`;
    const writeState = Effect.fn("ExecutionProfileService.writeState")(function* (
      state: ExecutionProfilesState,
    ) {
      const temporaryPath = `${statePath}.${process.pid}.tmp`;
      yield* fs.makeDirectory(config.stateDir, { recursive: true });
      yield* fs.writeFileString(temporaryPath, formatState(state));
      yield* fs.rename(temporaryPath, statePath);
      yield* fs.chmod(statePath, 0o600).pipe(Effect.ignore);
    });
    const persistState = (state: ExecutionProfilesState) =>
      writeState(state).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not persist thread execution profile", {
            statePath,
            cause,
          }),
        ),
      );

    // One-time activation marker: threads that already existed stay on Personal after the upgrade.
    const persisted = yield* fs.readFileString(statePath).pipe(
      Effect.map(parseState),
      Effect.catchCause(() => Effect.undefined),
    );
    if (persisted !== undefined) {
      yield* Ref.set(stateRef, persisted);
    } else {
      yield* persistState(initialState);
    }

    const resolveForThreadLogic = Effect.fn("executionProfile.resolveForThread")(function* (
      threadId: ThreadId,
      dependencies: ExecutionProfileDependencies,
    ) {
      return yield* lock.withPermits(1)(
        Effect.gen(function* () {
          const loadSettings = Effect.gen(function* () {
            if (dependencies.serverSettings === undefined) return undefined;
            return yield* dependencies.serverSettings.getSettings.pipe(
              Effect.catchCause(() => Effect.undefined),
            );
          });
          const current = yield* Ref.get(stateRef);
          // An explicit terminal must never pin or modify the agent's thread profile.
          if (dependencies.terminalProfile) {
            const settings = yield* loadSettings;
            return activeProfileFor(
              dependencies.terminalProfile,
              developmentRuntime,
              sourceHome,
              settings
                ? managedWorktreesDirectories(settings, config.worktreesDir, path, sourceHome)
                : [config.worktreesDir],
            );
          }
          const existing = current.threads[threadId];
          if (existing !== undefined) {
            if (existing !== "development") {
              return activeProfileFor(existing, developmentRuntime, sourceHome, []);
            }
            const settings = yield* loadSettings;
            const worktreeRoots =
              settings === undefined
                ? [config.worktreesDir]
                : managedWorktreesDirectories(settings, config.worktreesDir, path, sourceHome);
            return activeProfileFor(existing, developmentRuntime, sourceHome, worktreeRoots);
          }

          const thread =
            dependencies.projectionStore === undefined
              ? undefined
              : yield* dependencies.projectionStore
                  .getThread(threadId)
                  .pipe(Effect.catchCause(() => Effect.undefined));
          // A draft can open a terminal before the first message creates its thread.
          // Resolve its workspace for this launch only. Never pin a guessed profile.
          if (thread === undefined) {
            if (!dependencies.projectStore || !dependencies.draftCwd) return PERSONAL_PROFILE;
            const project = yield* dependencies.projectStore
              .findActiveByWorkspaceRoot(path.resolve(dependencies.draftCwd))
              .pipe(Effect.catchCause(() => Effect.succeedNone));
            if (Option.isNone(project)) return PERSONAL_PROFILE;
            const settings = yield* loadSettings;
            if (!settings) return PERSONAL_PROFILE;
            return activeProfileFor(
              resolveProjectSettings(settings, project.value.projectId).settings.executionProfile,
              developmentRuntime,
              sourceHome,
              managedWorktreesDirectories(settings, config.worktreesDir, path, sourceHome),
            );
          }
          let profile: ExecutionProfile = DEFAULT_EXECUTION_PROFILE;
          let resolvedSettings: ServerSettingsValue | undefined = undefined;
          {
            const activatedMs = Date.parse(current.activatedAt);
            const createdAtMs = DateTime.toEpochMillis(thread.createdAt);
            if (
              !Number.isFinite(activatedMs) ||
              !Number.isFinite(createdAtMs) ||
              createdAtMs >= activatedMs
            ) {
              resolvedSettings = yield* loadSettings;
              if (resolvedSettings === undefined) return PERSONAL_PROFILE;
              {
                profile = resolveProjectSettings(resolvedSettings, thread.projectId).settings
                  .executionProfile;
              }
            }
          }

          const next: ExecutionProfilesState = {
            ...current,
            threads: { ...current.threads, [threadId]: profile },
          };
          yield* Ref.set(stateRef, next);
          yield* persistState(next);
          if (profile !== "development") {
            return activeProfileFor(profile, developmentRuntime, sourceHome, []);
          }
          const settings = resolvedSettings ?? (yield* loadSettings);
          const worktreeRoots =
            settings === undefined
              ? [config.worktreesDir]
              : managedWorktreesDirectories(settings, config.worktreesDir, path, sourceHome);
          return activeProfileFor(profile, developmentRuntime, sourceHome, worktreeRoots);
        }),
      );
    });

    return ExecutionProfileService.of({
      terminalProfiles:
        Option.isSome(developmentRuntime) &&
        developmentRuntime.value.home === "/home/ai-dev" &&
        sourceHome === "/home/oyins",
      resolveForThread: resolveForThreadLogic,
    });
  }),
);

export const getExecutionProfileService = Effect.serviceOption(ExecutionProfileService);

// Helper for callers resolving an arbitrary thread id, with personal fallback if the service
// or profile resolution is unavailable (for example in focused unit tests).
export const resolveActiveExecutionProfile = (
  service: Option.Option<ExecutionProfileService["Service"]>,
  threadId: ThreadId | string,
  dependencies: ExecutionProfileDependencies = {},
): Effect.Effect<ActiveExecutionProfile> =>
  Option.match(service, {
    onNone: () => Effect.succeed(PERSONAL_PROFILE),
    onSome: (value) =>
      value
        .resolveForThread(ThreadId.make(threadId), dependencies)
        .pipe(Effect.catchCause(() => Effect.succeed(PERSONAL_PROFILE))),
  });
