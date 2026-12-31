import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { DEFAULT_EXECUTION_PROFILE, type ExecutionProfile } from "@t3tools/contracts/settings";

export const EXECUTION_PROFILES_CONFIG_PATH = "/etc/t3code/profiles.json";

export interface DevelopmentProfileRuntime {
  readonly helper: string;
  readonly home: string;
}

export interface ActiveExecutionProfile {
  readonly profile: ExecutionProfile;
  readonly development?: DevelopmentProfileRuntime | undefined;
  readonly sourceHome?: string | undefined;
  readonly worktreeRoots?: ReadonlyArray<string> | undefined;
}

export const ExecutionProfileContext = Context.Reference<ActiveExecutionProfile>(
  "t3/executionProfile/Current",
  { defaultValue: () => ({ profile: DEFAULT_EXECUTION_PROFILE }) },
);

export const PERSONAL_PROFILE: ActiveExecutionProfile = {
  profile: DEFAULT_EXECUTION_PROFILE,
};

export function withExecutionProfile<A, E, R>(
  effect: Effect.Effect<A, E, R>,
  profile: ActiveExecutionProfile,
): Effect.Effect<A, E, R> {
  return profile.profile === DEFAULT_EXECUTION_PROFILE
    ? effect
    : Effect.provideService(effect, ExecutionProfileContext, profile);
}

const RESERVED_ENV_KEYS = new Set([
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "PATH",
  "TMPDIR",
  "PWD",
  "OLDPWD",
  "SHLVL",
  "_",
  "XDG_RUNTIME_DIR",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "XDG_STATE_HOME",
]);

const DROPPED_ENV_KEYS = new Set([
  "T3_AI_DEV_ENV",
  "T3CODE_CLI_PATH",
  "T3CODE_HOME",
  "ELECTRON_RUN_AS_NODE",
  "ELECTRON_OZONE_PLATFORM_HINT",
]);
const DROPPED_ENV_KEY_PREFIXES = [
  "LD_",
  "DYLD_",
  "SUDO_",
  "ELECTRON_",
  "NODE_CHANNEL_",
  "NODE_UNIQUE_ID",
];

function shouldDropEnvKey(key: string): boolean {
  return (
    DROPPED_ENV_KEYS.has(key) || DROPPED_ENV_KEY_PREFIXES.some((prefix) => key.startsWith(prefix))
  );
}

function unwrapEnvValue(value: string | Redacted.Redacted<string>): string {
  return Redacted.isRedacted(value) ? Redacted.value(value) : value;
}

export function rewriteAiDevString(value: string, active: ActiveExecutionProfile): string {
  if (active.sourceHome === undefined || active.development === undefined) return value;
  const sourcePrefix = `${active.sourceHome}/.`;
  if (!value.includes(sourcePrefix)) return value;
  return value.replaceAll(sourcePrefix, `${active.development.home}/.`);
}

export function encodeAiDevEnv(payloadEnv: Readonly<Record<string, string>>): string {
  const entries = Object.entries(payloadEnv).map(([key, value]) => `${key}=${value}`);
  return Buffer.from(entries.length === 0 ? "" : `${entries.join("\0")}\0`, "utf8").toString(
    "base64",
  );
}

export function buildAiDevEnvPayload(input: {
  readonly baseEnv: Readonly<Record<string, string>>;
  readonly active: ActiveExecutionProfile;
}): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(input.baseEnv)) {
    if (RESERVED_ENV_KEYS.has(key) || shouldDropEnvKey(key)) continue;
    if (
      key === "BROWSER" &&
      input.active.sourceHome !== undefined &&
      value.startsWith(`${input.active.sourceHome}/.t3/`)
    ) {
      continue;
    }
    result[key] = rewriteAiDevString(value, input.active);
  }
  return result;
}

function mergeSpawnEnv(
  options: ChildProcess.CommandOptions,
  active: ActiveExecutionProfile,
): Record<string, string> {
  const merged: Record<string, string> = {};
  const add = (env: Readonly<Record<string, string | Redacted.Redacted<string> | undefined>>) => {
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete merged[key];
      else merged[key] = unwrapEnvValue(value);
    }
  };
  if (options.env === undefined) {
    add(process.env);
  } else {
    if (options.extendEnv === true) add(process.env);
    add(options.env);
  }
  const payload = buildAiDevEnvPayload({ baseEnv: merged, active });
  for (const key of Object.keys(payload)) {
    if (payload[key]!.includes("\0")) delete payload[key];
  }
  return payload;
}

export function buildAiDevCommand(
  command: ChildProcess.StandardCommand,
  active: ActiveExecutionProfile,
): ChildProcess.StandardCommand {
  const development = active.development;
  if (development === undefined) return command;
  const options = command.options;
  const mappedCommand = rewriteAiDevString(command.command, active);
  const mappedArgs = command.args.map((arg) =>
    rewriteAiDevString(unwrapEnvValue(arg as string | Redacted.Redacted<string>), active),
  );
  const cwd = options.cwd ?? process.cwd();
  const env = {
    T3_AI_DEV_ENV: encodeAiDevEnv(mergeSpawnEnv(options, active)),
  };
  return ChildProcess.make(development.helper, [cwd, mappedCommand, ...mappedArgs], {
    cwd: "/tmp",
    env,
    extendEnv: false,
    ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
    ...(options.stdout === undefined ? {} : { stdout: options.stdout }),
    ...(options.stderr === undefined ? {} : { stderr: options.stderr }),
    ...(options.additionalFds === undefined ? {} : { additionalFds: options.additionalFds }),
    ...(options.killSignal === undefined ? {} : { killSignal: options.killSignal }),
    ...(options.forceKillAfter === undefined ? {} : { forceKillAfter: options.forceKillAfter }),
    ...(options.detached === undefined ? {} : { detached: options.detached }),
    ...(options.windowsHide === undefined ? {} : { windowsHide: options.windowsHide }),
  });
}

export interface AiDevPtyCommand {
  readonly shell: string;
  readonly args: Array<string>;
  readonly cwd: string;
  readonly env: Record<string, string>;
}

export function buildAiDevPtyCommand(input: {
  readonly cwd: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly active: ActiveExecutionProfile;
}): AiDevPtyCommand | undefined {
  const development = input.active.development;
  if (development === undefined) return undefined;
  const baseEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(input.env)) {
    if (value !== undefined) baseEnv[key] = value;
  }
  const mappedCommand = rewriteAiDevString(input.command, input.active);
  const mappedArgs = input.args.map((arg) => rewriteAiDevString(arg, input.active));
  return {
    shell: development.helper,
    args: [input.cwd, mappedCommand, ...mappedArgs],
    cwd: "/tmp",
    env: {
      T3_AI_DEV_ENV: encodeAiDevEnv(buildAiDevEnvPayload({ baseEnv, active: input.active })),
    },
  };
}

export interface AccessCommandResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export type AccessCommandRunner = (
  command: string,
  args: ReadonlyArray<string>,
) => Effect.Effect<AccessCommandResult>;

function trimTrailingSlash(value: string): string {
  let result = value;
  while (result.length > 1 && result.endsWith("/")) result = result.slice(0, -1);
  return result;
}

function parentDirectory(value: string): string {
  const index = value.lastIndexOf("/");
  return index <= 0 ? "/" : value.slice(0, index);
}

const ensureWorktreeAccessLogic = Effect.fn("executionProfile.ensureDevelopmentWorktreeAccess")(
  function* (input: {
    readonly cwd: string | null | undefined;
    readonly active: ActiveExecutionProfile;
    readonly run: AccessCommandRunner;
  }) {
    const development = input.active.development;
    const sourceHome = input.active.sourceHome;
    if (development === undefined || sourceHome === undefined || !input.cwd) return;

    const cwd = trimTrailingSlash(input.cwd);
    const roots = (input.active.worktreeRoots ?? []).map(trimTrailingSlash);
    const root = roots.find((candidate) => cwd.startsWith(`${candidate}/`));
    if (root === undefined) return;
    const relative = cwd
      .slice(root.length + 1)
      .split("/")
      .filter(Boolean);
    if (relative.length < 2) return;

    const worktreeRoot = `${root}/${relative[0]}/${relative[1]}`;
    const developmentUser = development.home.slice(development.home.lastIndexOf("/") + 1);
    const ownerUser = sourceHome.slice(sourceHome.lastIndexOf("/") + 1);
    if (developmentUser === "" || ownerUser === "") return;

    const runChecked = Effect.fn("executionProfile.worktreeAclCommand")(function* (
      command: string,
      args: ReadonlyArray<string>,
    ) {
      const result = yield* input.run(command, args);
      if (result.exitCode !== 0) {
        yield* Effect.logWarning("Worktree ACL command failed", {
          command,
          args,
          exitCode: result.exitCode,
          stderr: result.stderr.slice(0, 400),
        });
      }
      return result;
    });

    const traverseDirectories = new Set<string>([root, `${root}/${relative[0]}`]);
    let ancestor = parentDirectory(root);
    while (
      ancestor.startsWith(`${trimTrailingSlash(sourceHome)}/`) &&
      ancestor !== trimTrailingSlash(sourceHome)
    ) {
      traverseDirectories.add(ancestor);
      const next = parentDirectory(ancestor);
      if (next === ancestor) break;
      ancestor = next;
    }
    for (const directory of traverseDirectories) {
      yield* runChecked("setfacl", ["-m", `u:${developmentUser}:--x`, directory]);
    }

    const acl = yield* runChecked("getfacl", ["-p", worktreeRoot]);
    const alreadyGranted =
      acl.exitCode === 0 &&
      acl.stdout.includes(`user:${developmentUser}:rwx`) &&
      acl.stdout.includes(`default:user:${developmentUser}:rwx`) &&
      acl.stdout.includes(`default:user:${ownerUser}:rwx`);
    if (alreadyGranted) return;

    const accessSpec = `u:${developmentUser}:rwX,u:${ownerUser}:rwX`;
    yield* runChecked("setfacl", ["-R", "-m", accessSpec, worktreeRoot]);
    yield* runChecked("find", [
      worktreeRoot,
      "-type",
      "d",
      "-exec",
      "setfacl",
      "-d",
      "-m",
      accessSpec,
      "{}",
      "+",
    ]);
  },
);

export const ensureDevelopmentWorktreeAccess = (input: {
  readonly cwd: string | null | undefined;
  readonly active: ActiveExecutionProfile;
  readonly run: AccessCommandRunner;
}): Effect.Effect<void> =>
  ensureWorktreeAccessLogic(input).pipe(
    Effect.catchCause(() =>
      Effect.logWarning("Could not provision ai-dev access for the Development worktree", {
        cwd: input.cwd,
      }),
    ),
  );

export const wrapSpawner = (
  native: ChildProcessSpawner.ChildProcessSpawner["Service"],
): ChildProcessSpawner.ChildProcessSpawner["Service"] =>
  ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      const active = yield* ExecutionProfileContext;
      if (active.profile !== "development" || active.development === undefined) {
        return yield* native.spawn(command);
      }
      if (command._tag !== "StandardCommand") {
        yield* Effect.logWarning(
          "Execution profile Development cannot wrap a piped child command; running it unchanged.",
        );
        return yield* native.spawn(command);
      }
      return yield* native.spawn(buildAiDevCommand(command, active));
    }),
  );

type AnyEffect = Effect.Effect<never, never, never>;

const isAnyEffect = (value: unknown): value is AnyEffect => Effect.isEffect(value);

export const wrapProviderRuntime = <Runtime extends object>(
  runtime: Runtime,
  active: ActiveExecutionProfile,
): Runtime => {
  if (active.profile !== "development") return runtime;
  return new Proxy(runtime, {
    get(target, property, receiver) {
      const value: unknown = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      return (...args: ReadonlyArray<unknown>) => {
        const result: unknown = Reflect.apply(value, target, args);
        return isAnyEffect(result) ? withExecutionProfile(result, active) : result;
      };
    },
  });
};

/** Opens the adapter's session under the thread's account, and keeps later calls there too. */
export const openSessionAs =
  <Input, Runtime extends object, E, R>(
    adapter: { readonly openSession: (input: Input) => Effect.Effect<Runtime, E, R> },
    active: ActiveExecutionProfile,
  ) =>
  (input: Input): Effect.Effect<Runtime, E, R> =>
    withExecutionProfile(adapter.openSession(input), active).pipe(
      Effect.map((runtime) => wrapProviderRuntime(runtime, active)),
    );

export const makeAccessCommandRunner =
  (
    spawner: Option.Option<ChildProcessSpawner.ChildProcessSpawner["Service"]>,
  ): AccessCommandRunner =>
  (command, args) =>
    Option.isNone(spawner)
      ? Effect.succeed({ exitCode: 1, stdout: "", stderr: "spawner unavailable" })
      : Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* spawner.value.spawn(
              ChildProcess.make(command, [...args], { stdin: "ignore" }),
            );
            const decoder = new TextDecoder();
            const collect = (stream: typeof handle.stdout) =>
              Stream.runFold(
                stream,
                () => "",
                (text, chunk) => text + decoder.decode(chunk, { stream: true }),
              );
            const [stdout, stderr, exitCode] = yield* Effect.all(
              [collect(handle.stdout), collect(handle.stderr), handle.exitCode],
              { concurrency: "unbounded" },
            );
            return { exitCode: Number(exitCode), stdout, stderr };
          }),
        ).pipe(
          Effect.catchCause(() =>
            Effect.succeed({ exitCode: 1, stdout: "", stderr: "command failed" }),
          ),
        );
