/**
 * MemorySpikeRecorder - personal build diagnostics for sudden growth of the main window's renderer.
 * Profiling starts while memory climbs, so the functions holding the new memory can be named. It
 * stores counts, sizes and code locations, never page text.
 *
 * @module MemorySpikeRecorder
 */
import type * as Electron from "electron";
import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { makeRotatingLogFileWriter } from "../app/DesktopObservability.ts";

const POLL_INTERVAL = "10 seconds";
const DEFAULT_SPIKE_MB = 700;
/** How far below a spike profiling starts, so it sees the climb. */
const CLIMB_MARGIN_MB = 110;
const MAX_PROFILED_POLLS = 9;
const PROFILE_COOLDOWN_POLLS = 60;
const TOP_ALLOCATIONS = 30;
const DEFAULT_CLEANUP_MB = 250;
/** Below this the renderer is too small to hold that much engine memory, so its map is not read. */
const CLEANUP_CHECK_MARGIN_MB = 200;
const CLEANUP_GAP_POLLS = 6;
const CLEANUP_BACKOFF_POLLS = 60;
const WORTHWHILE_CLEANUP_MB = 50;

class MemoryProbeError extends Schema.TaggedError<MemoryProbeError>()("MemoryProbeError", {
  cause: Schema.Defect(),
}) {}

interface SamplingNode {
  readonly callFrame: {
    readonly functionName: string;
    readonly url: string;
    readonly lineNumber: number;
    readonly columnNumber: number;
  };
  readonly selfSize: number;
  readonly children: ReadonlyArray<SamplingNode>;
}

const ENGINE_REGION = "[anon:v8]";

const PAGE_STATE = `(() => {
  const canvases = [...document.querySelectorAll("canvas")];
  const images = [...document.images];
  return {
    route: location.hash,
    visibility: document.visibilityState,
    focused: document.hasFocus(),
    elements: document.getElementsByTagName("*").length,
    canvases: canvases.length,
    canvasMegapixels: Math.round(canvases.reduce((n, c) => n + c.width * c.height, 0) / 1e5) / 10,
    images: images.length,
    imageMegapixels: Math.round(images.reduce((n, i) => n + i.naturalWidth * i.naturalHeight, 0) / 1e5) / 10,
    animations: document.getAnimations().filter((a) => a.playState === "running").map((a) => a.animationName ?? a.constructor.name),
    timelineRows: document.querySelectorAll("[data-work-entry-id]").length,
    terminals: document.querySelectorAll(".t3-ghostty-input").length,
  };
})()`;

/** Each region's memory in MB, by the name Chromium gives it. */
export function summarizeMemoryMap(smaps: string): Record<string, number> {
  const totals: Record<string, number> = {};
  let region = "other";
  for (const line of smaps.split("\n")) {
    const header = /^[0-9a-f]+-[0-9a-f]+ \S+ \S+ \S+ \d+\s*(.*)$/.exec(line);
    if (header) {
      const name = header[1] ?? "";
      region = name.startsWith("[") ? name : name === "" ? "other" : "files";
      if (/memfd|\/dev\/shm/.test(name)) region = "shared";
      continue;
    }
    const size = /^(?:Pss|SwapPss):\s+(\d+)/.exec(line);
    if (size) totals[region] = (totals[region] ?? 0) + Number(size[1]);
  }
  return Object.fromEntries(
    Object.entries(totals)
      .map(([name, kb]) => [name, Math.round(kb / 1024)] as const)
      .filter(([, mb]) => mb > 0),
  );
}

/** The call paths holding the most sampled memory, innermost function first. */
export function topAllocations(head: SamplingNode) {
  const found: Array<{ kb: number; stack: ReadonlyArray<string> }> = [];
  const visit = (node: SamplingNode, parents: ReadonlyArray<string>) => {
    const { functionName, url, lineNumber, columnNumber } = node.callFrame;
    const file = url.slice(url.lastIndexOf("/") + 1);
    const stack = [
      `${functionName || "(anonymous)"} ${file}:${lineNumber + 1}:${columnNumber + 1}`,
      ...parents,
    ];
    if (node.selfSize > 0) {
      found.push({ kb: Math.round(node.selfSize / 1024), stack: stack.slice(0, 8) });
    }
    for (const child of node.children) visit(child, stack);
  };
  visit(head, []);
  return found.sort((a, b) => b.kb - a.kb).slice(0, TOP_ALLOCATIONS);
}

const encodeLine = (record: object) => `${JSON.stringify(record)}\n`;

const probe = <A>(evaluate: () => Promise<A>) =>
  Effect.tryPromise({ try: evaluate, catch: (cause) => new MemoryProbeError({ cause }) }).pipe(
    Effect.timeout("8 seconds"),
    Effect.orElseSucceed(() => null),
  );

export const makeMemorySpikeRecorder = Effect.gen(function* () {
  const personal = yield* Config.String("OYINS_PERSONAL").pipe(Config.option);
  if (Option.getOrNull(personal) !== "1") return Option.none();
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spikeMb = yield* Config.Int("OYINS_MEMORY_SPIKE_MB").pipe(
    Config.withDefault(DEFAULT_SPIKE_MB),
  );
  const cleanupMb = yield* Config.Int("OYINS_MEMORY_CLEANUP_MB").pipe(
    Config.withDefault(DEFAULT_CLEANUP_MB),
  );
  const climbMb = spikeMb - CLIMB_MARGIN_MB;
  const writer = yield* makeRotatingLogFileWriter({
    filePath: path.join(environment.logDir, "memory-spikes.ndjson"),
    maxBytes: 1024 * 1024,
    maxFiles: 2,
  });

  const watch = Effect.fn("MemorySpikeRecorder.watch")(function* (
    webContents: Electron.WebContents,
  ) {
    // Electron can crash if an attached Debugger is collected, so this reference outlives it.
    const inspector = webContents.debugger;
    let profiledPolls = 0;
    let cooldown = 0;
    let spiking = false;
    let peakMb = 0;
    let cleanupWait = 0;

    const command = (method: string, params?: object) =>
      probe<unknown>(() => inspector.sendCommand(method, params));
    const startProfile = Effect.gen(function* () {
      const attached = yield* Effect.sync(() => {
        if (inspector.isAttached()) return false;
        inspector.attach("1.3");
        return true;
      });
      if (!attached) return;
      profiledPolls = 1;
      yield* command("HeapProfiler.startSampling", { samplingInterval: 65_536 });
    });
    const readProfile = Effect.fnUntraced(function* (
      method: "getSamplingProfile" | "stopSampling",
    ) {
      const result = (yield* command(`HeapProfiler.${method}`)) as {
        readonly profile: { readonly head: SamplingNode };
      } | null;
      return result === null ? null : topAllocations(result.profile.head);
    });
    const finishProfile = Effect.gen(function* () {
      const allocations = yield* readProfile("stopSampling");
      profiledPolls = 0;
      cooldown = PROFILE_COOLDOWN_POLLS;
      yield* Effect.sync(() => {
        if (inspector.isAttached()) inspector.detach();
      });
      return allocations;
    });
    const readMemoryMap = (pid: number) =>
      fileSystem.readFileString(`/proc/${pid}/smaps`).pipe(
        Effect.map(summarizeMemoryMap),
        Effect.orElseSucceed(() => null),
      );
    const write = Effect.fnUntraced(function* (
      event: "climbing" | "spike" | "profile" | "ended" | "cleanup",
      pid: number,
      rssMb: number,
      extra: object = {},
    ) {
      const memoryMap = yield* readMemoryMap(pid);
      const page = yield* probe<unknown>(() => webContents.executeJavaScript(PAGE_STATE));
      const heap = inspector.isAttached() ? yield* command("Runtime.getHeapUsage") : null;
      const at = DateTime.formatIso(yield* DateTime.now);
      yield* writer.writeText(encodeLine({ at, event, rssMb, memoryMap, heap, page, ...extra }));
    });

    // V8 leaves its memory outside the page heap out of heap-size reports, and it can pass 300 MB
    // before a collection that frees nearly all of it.
    const cleanUp = Effect.fnUntraced(function* (pid: number, rssMb: number) {
      const engineBeforeMb = (yield* readMemoryMap(pid))?.[ENGINE_REGION] ?? 0;
      if (engineBeforeMb < cleanupMb) return;
      const attachedHere = yield* Effect.sync(() => {
        if (inspector.isAttached()) return false;
        inspector.attach("1.3");
        return true;
      });
      const [took, collected] = yield* command("HeapProfiler.collectGarbage").pipe(Effect.timed);
      yield* Effect.sync(() => {
        if (attachedHere && inspector.isAttached()) inspector.detach();
      });
      const engineAfterMb = (yield* readMemoryMap(pid))?.[ENGINE_REGION] ?? 0;
      cleanupWait =
        engineBeforeMb - engineAfterMb >= WORTHWHILE_CLEANUP_MB
          ? CLEANUP_GAP_POLLS
          : CLEANUP_BACKOFF_POLLS;
      yield* write("cleanup", pid, rssMb, {
        engineBeforeMb,
        engineAfterMb,
        pauseMs: Math.round(Duration.toMillis(took)),
        completed: collected !== null,
      });
    });

    const poll = Effect.gen(function* () {
      const pid = webContents.getOSProcessId();
      const statm = yield* fileSystem.readFileString(`/proc/${pid}/statm`);
      const rssMb = Math.round((Number(statm.split(" ")[1]) * 4096) / 1_048_576);
      cooldown = Math.max(0, cooldown - 1);

      if (rssMb >= climbMb && profiledPolls === 0 && cooldown === 0) {
        yield* startProfile;
        yield* write("climbing", pid, rssMb);
      } else if (profiledPolls > 0) {
        profiledPolls += 1;
      }
      if (rssMb >= spikeMb && !spiking) {
        spiking = true;
        peakMb = rssMb;
        // A profile lists only memory still held, so read it before a short spike clears.
        const allocations = profiledPolls > 0 ? yield* readProfile("getSamplingProfile") : null;
        yield* write("spike", pid, rssMb, { allocations });
      }
      peakMb = Math.max(peakMb, rssMb);
      if (profiledPolls >= MAX_PROFILED_POLLS || (profiledPolls > 0 && rssMb < climbMb)) {
        const allocations = yield* finishProfile;
        if (spiking) yield* write("profile", pid, rssMb, { allocations });
      }
      if (spiking && rssMb < climbMb) {
        spiking = false;
        yield* write("ended", pid, rssMb, { peakMb });
      }
      // Last, so a spike is recorded before its memory is freed.
      cleanupWait = Math.max(0, cleanupWait - 1);
      if (cleanupWait === 0 && rssMb >= cleanupMb + CLEANUP_CHECK_MARGIN_MB) {
        yield* cleanUp(pid, rssMb);
      }
    }).pipe(Effect.catchCause((cause) => Effect.logDebug("Memory spike poll failed", cause)));

    yield* Effect.sleep(POLL_INTERVAL).pipe(
      Effect.andThen(Effect.suspend(() => (webContents.isDestroyed() ? Effect.void : poll))),
      Effect.repeat({ while: () => !webContents.isDestroyed() }),
    );
  });
  return Option.some(watch);
});
