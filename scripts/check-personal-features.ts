// oxlint-disable effecttsgo/node-builtin-import -- a build script that only reads files and runs the checks
/** Fails when an update dropped or broke one of the personal build's features. t3update runs it. */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const root = NodePath.join(import.meta.dirname, "..");
const {
  features,
  tests,
}: {
  features: ReadonlyArray<{
    name: string;
    needs: ReadonlyArray<{ file: string; text: string }>;
  }>;
  tests: ReadonlyArray<string>;
} = JSON.parse(
  NodeFS.readFileSync(NodePath.join(import.meta.dirname, "personal-features.json"), "utf8"),
);

const read = (file: string) => {
  try {
    return NodeFS.readFileSync(NodePath.join(root, file), "utf8");
  } catch {
    return null;
  }
};

const log = (line: string) => process.stdout.write(`${line}\n`);
const logError = (line: string) => process.stderr.write(`${line}\n`);

const failures: Array<string> = [];
for (const { name, needs } of features) {
  const missing = needs.filter(({ file, text }) => !read(file)?.includes(text));
  if (missing.length === 0) continue;
  failures.push(`${name} (${[...new Set(missing.map(({ file }) => file))].join(", ")})`);
  for (const { file, text } of missing) logError(`Missing in ${file}: ${text}`);
}

const git = (...args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync("git", args, { cwd: root, encoding: "utf8" });
const changedFiles = git(
  "diff",
  "--name-only",
  "--diff-filter=d",
  git("merge-base", "HEAD", "upstream/main").trim(),
  "--",
  "*.ts",
  "*.tsx",
)
  .split("\n")
  .filter(Boolean);

const run = (name: string, command: string, args: ReadonlyArray<string>) =>
  new Promise<void>((resolve) => {
    const child = NodeChildProcess.spawn(command, args, { cwd: root });
    const output: Array<Buffer> = [];
    child.stdout.on("data", (chunk: Buffer) => output.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => output.push(chunk));
    child.on("error", (error) => output.push(Buffer.from(String(error))));
    child.on("close", (code) => {
      log(`${name}: ${code === 0 ? "passed" : "failed"}`);
      if (code !== 0) {
        logError(Buffer.concat(output).toString("utf8"));
        failures.push(name);
      }
      resolve();
    });
  });

// A test file that upstream deleted must not pass by matching nothing.
for (const test of tests) if (read(test) === null) failures.push(`Missing test: ${test}`);

const vp = NodePath.join(root, "node_modules/.bin/vp");
await Promise.all([
  run("Tests of your features", vp, ["test", "run", ...tests]),
  run("Code check of your files", process.execPath, [
    NodePath.join(root, "node_modules/@effect/tsgo/dist/effect-tsgo.cjs"),
    "vp",
    "check",
    ...changedFiles,
  ]),
]);

for (const failure of failures) logError(`NEEDS-AGENT: ${failure}`);
if (failures.length > 0) process.exit(1);
log(`All ${features.length} personal features are in place.`);
