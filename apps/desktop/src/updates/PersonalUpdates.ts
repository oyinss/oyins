/**
 * PersonalUpdates - the DesktopUpdates service for the personal Linux build. "Download" merges
 * upstream and rebuilds with `t3update`; "install" reopens the app through its launcher.
 *
 * @module PersonalUpdates
 */
import type {
  DesktopUpdateNeedsAgent,
  DesktopUpdateReleaseNote,
  DesktopUpdateState,
} from "@t3tools/contracts/ipc";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopObservability from "../app/DesktopObservability.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as IpcChannels from "../ipc/channels.ts";
import * as DesktopUpdates from "./DesktopUpdates.ts";
import {
  createInitialDesktopUpdateState,
  reduceDesktopUpdateStateOnCheckFailure,
  reduceDesktopUpdateStateOnCheckStart,
  reduceDesktopUpdateStateOnDownloadComplete,
  reduceDesktopUpdateStateOnDownloadFailure,
  reduceDesktopUpdateStateOnDownloadStart,
  reduceDesktopUpdateStateOnNoUpdate,
  reduceDesktopUpdateStateOnUpdateAvailable,
} from "./updateMachine.ts";

const STARTUP_DELAY = "15 seconds";
const POLL_INTERVAL = "1 hour";
const RELEASE_NOTE_LIMIT = 15;
/** t3update's exit codes for a problem that only a change to the checkout can solve. */
const NEEDS_AGENT_REASONS = new Map([
  [3, "clash"],
  [4, "failed-checks"],
] as const);
const NEEDS_AGENT_PREFIX = "NEEDS-AGENT: ";

class PersonalUpdateError extends Schema.TaggedError<PersonalUpdateError>()("PersonalUpdateError", {
  message: Schema.String,
}) {}

const { logInfo, logWarning } = DesktopObservability.makeComponentLogger("personal-updater");

const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const electronApp = yield* ElectronApp.ElectronApp;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const executable = yield* HostProcess.ExecutablePath;

  const checkout = path.join(environment.homeDirectory, "Apex", "oyins");
  const builds = path.join(environment.homeDirectory, "Oynix", ".local-builds");
  const bin = path.join(environment.homeDirectory, ".local", "bin");
  const logPath = path.join(builds, "auto-update.log");

  const stateRef = yield* Ref.make<DesktopUpdateState>({
    ...createInitialDesktopUpdateState(environment.appVersion, environment.runtimeInfo, "latest"),
    enabled: true,
    status: "idle",
  });
  const stateChanges = yield* PubSub.sliding<DesktopUpdateState>(16);
  const stateMutex = yield* Semaphore.make(1);
  const actionLock = yield* Semaphore.make(1);
  const actionActive = yield* Ref.make(false);

  const emitState = Ref.get(stateRef).pipe(
    Effect.flatMap((state) => electronWindow.sendAll(IpcChannels.UPDATE_STATE_CHANNEL, state)),
  );
  const updateState = (f: (state: DesktopUpdateState) => DesktopUpdateState) =>
    stateMutex
      .withPermits(1)(
        Ref.updateAndGet(stateRef, (state) => {
          const { needsAgent, ...next } = f(state);
          return needsAgent && next.errorContext === "download" ? { ...next, needsAgent } : next;
        }).pipe(Effect.tap((state) => PubSub.publish(stateChanges, state))),
      )
      .pipe(Effect.tap(() => emitState));

  /** None when another check, build or restart already holds the updater. */
  const exclusively = <A, E, R>(action: Effect.Effect<A, E, R>) =>
    actionLock.withPermitsIfAvailable(1)(
      Ref.set(actionActive, true).pipe(
        Effect.andThen(action),
        Effect.ensuring(Ref.set(actionActive, false)),
      ),
    );

  const git = (...args: ReadonlyArray<string>) =>
    ChildProcess.make("git", ["-C", checkout, ...args], {
      stdin: "ignore",
      stderr: "ignore",
      env: { GIT_TERMINAL_PROMPT: "0" },
      extendEnv: true,
      forceKillAfter: "2 seconds",
    });
  const gitText = (...args: ReadonlyArray<string>) =>
    spawner.string(git(...args)).pipe(
      Effect.map((output) => output.trim()),
      Effect.timeout("30 seconds"),
    );

  const revisionOf = (binary: string) =>
    fileSystem
      .readFileString(path.join(binary.split("/unpacked/")[0] ?? "", "revision"))
      .pipe(Effect.map((revision) => revision.trim()));

  // Build metadata keeps the version equal to this one in semver order, so other machines are
  // never offered a release that exists only here.
  const offer = Effect.fn("PersonalUpdates.offer")(function* (from: string, to: string) {
    const upstream = yield* gitText("merge-base", to, "upstream/main");
    const commits = (yield* gitText("log", "--no-merges", "--format=%cI %s", `${from}..${to}`))
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => {
        const space = line.indexOf(" ");
        return { date: line.slice(0, space), subject: line.slice(space + 1) };
      });
    const shown = commits.slice(0, RELEASE_NOTE_LIMIT);
    const version = `${environment.appVersion}+${upstream.slice(0, 9)}`;
    const notes: ReadonlyArray<DesktopUpdateReleaseNote> =
      commits.length === 0
        ? []
        : [
            {
              version,
              items: shown.map((commit) => commit.subject),
              itemDates: shown.map((commit) => commit.date),
              totalItems: commits.length,
            },
          ];
    return { version, notes, count: commits.length };
  });

  /** A finished build this process is not running, whoever started it. */
  const readyBuild = Effect.gen(function* () {
    const current = yield* fileSystem.realPath(path.join(builds, "current"));
    if (current === executable) return Option.none();
    return Option.some(yield* offer(yield* revisionOf(executable), yield* revisionOf(current)));
  });

  const showReadyBuild = readyBuild.pipe(
    Effect.tap(
      Option.match({
        onNone: () => Effect.void,
        onSome: ({ version, notes }) =>
          updateState((state) => ({
            ...reduceDesktopUpdateStateOnDownloadComplete(state, version),
            releaseNotes: notes,
          })),
      }),
    ),
    Effect.map(Option.isSome),
  );

  const runCheck = Effect.gen(function* () {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    yield* updateState((state) => reduceDesktopUpdateStateOnCheckStart(state, checkedAt));
    yield* Effect.gen(function* () {
      if (yield* showReadyBuild) return;
      const fetched = yield* spawner
        .exitCode(git("fetch", "--quiet", "--no-write-fetch-head", "upstream", "main"))
        .pipe(Effect.timeout("90 seconds"));
      if (fetched !== 0) {
        return yield* new PersonalUpdateError({
          message: "Could not reach the T3 Code repository.",
        });
      }
      const { version, notes, count } = yield* offer(
        yield* revisionOf(executable),
        "upstream/main",
      );
      yield* updateState((state) =>
        count === 0
          ? reduceDesktopUpdateStateOnNoUpdate(state, checkedAt)
          : reduceDesktopUpdateStateOnUpdateAvailable(state, version, checkedAt, notes),
      );
    }).pipe(
      Effect.catch((error) =>
        logWarning("update check failed", { error }).pipe(
          Effect.andThen(
            updateState((state) =>
              reduceDesktopUpdateStateOnCheckFailure(state, error.message, checkedAt),
            ),
          ),
        ),
      ),
    );
  });

  const buildFailure = fileSystem.readFileString(logPath).pipe(
    Effect.map((log) => log.trim().split("\n").at(-1)?.trim().slice(0, 300) ?? ""),
    Effect.orElseSucceed(() => ""),
    Effect.map((lastLine) => `${lastLine} Full log: ${logPath}`.trim()),
  );

  const readNeedsAgent = Effect.fn("PersonalUpdates.readNeedsAgent")(function* (code: number) {
    const reason = NEEDS_AGENT_REASONS.get(code as 3 | 4);
    if (reason === undefined) return {};
    const log = yield* fileSystem.readFileString(logPath).pipe(Effect.orElseSucceed(() => ""));
    const needsAgent: DesktopUpdateNeedsAgent = {
      id: DateTime.formatIso(yield* DateTime.now),
      reason,
      details: log
        .split("\n")
        .filter((line) => line.startsWith(NEEDS_AGENT_PREFIX))
        .map((line) => line.slice(NEEDS_AGENT_PREFIX.length)),
      folder: checkout,
      logPath,
    };
    return { needsAgent };
  });

  const runBuild = Effect.gen(function* () {
    if (yield* showReadyBuild) return true;
    yield* updateState((state) => ({
      ...reduceDesktopUpdateStateOnDownloadStart(state),
      // t3update reports no progress.
      downloadPercent: null,
    }));
    // Detached with its output in a file, so quitting the app does not stop a merge halfway.
    const code = yield* spawner.exitCode(
      ChildProcess.make("sh", ["-c", 'exec "$0" >"$1" 2>&1', path.join(bin, "t3update"), logPath], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        detached: true,
      }),
    );
    const ready = yield* showReadyBuild;
    if (code === 0 && ready) {
      yield* logInfo("personal build ready");
      return true;
    }
    const message = yield* buildFailure;
    const needsAgent = yield* readNeedsAgent(code);
    yield* logWarning("t3update failed", { code, ready });
    // t3update installs before it pushes the backup, so a failure can still leave a usable build.
    yield* updateState((state) =>
      ready
        ? { ...state, message }
        : { ...reduceDesktopUpdateStateOnDownloadFailure(state, message), ...needsAgent },
    );
    return false;
  }).pipe(
    Effect.catch((error) =>
      logWarning("personal build failed", { error }).pipe(
        Effect.andThen(
          updateState((state) => reduceDesktopUpdateStateOnDownloadFailure(state, error.message)),
        ),
        Effect.as(false),
      ),
    ),
  );

  const install = Effect.fn("PersonalUpdates.install")(function* (expectedVersion?: string) {
    const state = yield* Ref.get(stateRef);
    const accepted =
      state.downloadedVersion !== null &&
      (expectedVersion === undefined || state.downloadedVersion === expectedVersion);
    const started = accepted
      ? yield* exclusively(
          electronApp
            .relaunch({ execPath: path.join(bin, "t3personal"), args: [] })
            .pipe(Effect.andThen(electronApp.quit)),
        )
      : Option.none();
    return { accepted: Option.isSome(started), completed: false, failed: false, state };
  });

  const check = Effect.fn("PersonalUpdates.check")(function* (reason: string) {
    yield* Effect.annotateCurrentSpan({ reason });
    const checked = Option.isSome(yield* exclusively(runCheck));
    return { checked, state: yield* Ref.get(stateRef) };
  });

  return DesktopUpdates.DesktopUpdates.of({
    getState: Ref.get(stateRef),
    isActionActive: Ref.get(actionActive),
    // The restart is an ordinary quit, which this would block.
    isInstallActive: Effect.succeed(false),
    subscribe: stateMutex.withPermits(1)(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(stateChanges);
        return {
          latest: yield* Ref.get(stateRef),
          changes: Stream.fromSubscription(subscription),
        };
      }),
    ),
    emitState,
    disabledReason: Effect.succeedNone,
    configure: Effect.sleep(STARTUP_DELAY).pipe(
      Effect.andThen(
        check("poll").pipe(Effect.andThen(Effect.sleep(POLL_INTERVAL)), Effect.forever),
      ),
      Effect.forkScoped,
      Effect.asVoid,
    ),
    setChannel: Effect.fn("PersonalUpdates.setChannel")(function* (channel) {
      return yield* new DesktopUpdates.DesktopUpdateChannelManagedError({
        channel,
        policyMessage: "This personal build follows T3 Code's main branch.",
      });
    }),
    check,
    download: Effect.gen(function* () {
      const completed = yield* exclusively(runBuild);
      return {
        accepted: Option.isSome(completed),
        completed: Option.getOrElse(completed, () => false),
        state: yield* Ref.get(stateRef),
      };
    }).pipe(Effect.withSpan("PersonalUpdates.download")),
    install: install(),
    installPrepared: install,
  });
});

export const layer = Layer.effect(DesktopUpdates.DesktopUpdates, make);
