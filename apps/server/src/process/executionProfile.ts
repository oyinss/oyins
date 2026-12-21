import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { DEFAULT_EXECUTION_PROFILE, type ExecutionProfile } from "@t3tools/contracts";

export const EXECUTION_PROFILES_CONFIG_PATH = "/etc/t3code/profiles.json";

export interface DevelopmentProfileRuntime {
  readonly helper: string;
  readonly home: string;
}

export interface ActiveExecutionProfile {
  readonly profile: ExecutionProfile;
  readonly development?: DevelopmentProfileRuntime | undefined;
  readonly sourceHome?: string | undefined;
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
