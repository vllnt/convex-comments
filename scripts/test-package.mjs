import { execFileSync } from "node:child_process";
import console from "node:console";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

import ts from "typescript";

import { locked, run, typecheck, withConsumer } from "./package-consumer.mjs";

// Fails when the npm tarball is missing a required doc or an `exports` target,
// ships a file outside the allowlist, or README.md / llms.txt link to a file that
// is not inside the tarball or link a shipped file through GitHub `main` (not
// version-matched). Then installs the real tarball in a clean project, imports
// every runtime entry point under Node and type-checks a strict NodeNext consumer
// that imports every entry point. Run `pnpm build` first so `dist/` is packed.

const DOCS = new Set([
  "package.json",
  "README.md",
  "LICENSE",
  "CHANGELOG.md",
  "llms.txt",
  "docs/API.md",
]);
const LINKED = ["README.md", "llms.txt"];
const GITHUB_MAIN =
  /^https:\/\/github\.com\/vllnt\/convex-comments\/(?:blob|tree)\/main\/([^#?]+)/;

const output = execFileSync(
  "npm",
  ["pack", "--dry-run", "--json", "--ignore-scripts"],
  { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
);
/** @type {[{ files: { path: string }[] }]} */
const report = JSON.parse(output);
const packed = new Set(report[0].files.map((file) => file.path));
/** @type {{ exports: Record<string, { default?: unknown }>, module?: string, name: string, types?: string }} */
const metadata = JSON.parse(readFileSync("package.json", "utf8"));
const relative = (/** @type {string} */ path) =>
  path.replace(/#.*$/, "").replace(/^\.\//, "");

/**
 * A link that points at a shipped file through GitHub `main`, or a relative link
 * whose target is not in the tarball.
 * @param {string} file @param {string} target @returns {string[]}
 */
function linkProblems(file, target) {
  const shipped = GITHUB_MAIN.exec(target)?.[1];
  if (shipped !== undefined) {
    return packed.has(shipped)
      ? [`${file} links shipped ${shipped} via GitHub main; use ./${shipped}`]
      : [];
  }
  return /^(?:[a-z]+:|#)/.test(target) || packed.has(relative(target))
    ? []
    : [`${file} link does not resolve inside the tarball: ${target}`];
}

/** @param {unknown} value @returns {string[]} */
const targets = (value) =>
  typeof value === "string"
    ? [value]
    : Object.values(value ?? {}).flatMap(targets);

/** @type {string[]} */
const problems = [
  ...[...DOCS]
    .filter((path) => !packed.has(path))
    .map((path) => `missing from tarball: ${path}`),
  ...targets([metadata.exports, metadata.types, metadata.module])
    .filter((target) => !packed.has(relative(target)))
    .map((target) => `exports target missing from tarball: ${target}`),
  ...[...packed]
    .filter(
      (path) =>
        !DOCS.has(path) &&
        !path.startsWith("dist/") &&
        !(path.startsWith("src/") && !/\.(test|spec)\./.test(path)),
    )
    .map((path) => `must not ship: ${path}`),
  ...LINKED.flatMap((file) =>
    [...readFileSync(file, "utf8").matchAll(/\]\(([^)\s]+)\)/g)].flatMap(
      ([, target = ""]) => linkProblems(file, target),
    ),
  ),
];

// Install the tarball as a host would and use every entry point.
const entries = Object.keys(metadata.exports).filter(
  (key) => key !== "./package.json",
);
const specifier = (/** @type {string} */ key) =>
  `${metadata.name}${key.slice(1)}`;
/**
 * Imports every runtime entry point under Node in the consumer project and
 * returns the count of runtime entries.
 * @param {string} consumer
 */
function importRuntime(consumer) {
  const runtime = entries.filter(
    (key) => typeof metadata.exports[key]?.default === "string",
  );
  run(
    "node",
    [
      "--input-type=module",
      "--eval",
      runtime.map((key) => `await import("${specifier(key)}");`).join("\n"),
    ],
    consumer,
  );
  return runtime.length;
}

try {
  withConsumer(
    "comments-package-",
    ["convex", "convex-test", "vite"].map(locked),
    (consumer) => {
      const runtime = importRuntime(consumer);
      writeFileSync(
        join(consumer, "consumer.ts"),
        [
          ...entries.map(
            (key, index) =>
              `import type * as e${String(index)} from "${specifier(key)}";`,
          ),
          `export type Entries = [${entries.map((_, index) => `typeof e${String(index)}`).join(", ")}];`,
        ].join("\n"),
      );
      typecheck(consumer, ["consumer.ts"], {
        module: ts.ModuleKind.NodeNext,
        moduleResolution: ts.ModuleResolutionKind.NodeNext,
        noEmit: true,
        skipLibCheck: false,
        strict: true,
        target: ts.ScriptTarget.ES2022,
        types: [],
      });
      console.info(
        `OK    installed package: ${String(runtime)} runtime entries import under Node; ${String(entries.length)} entries type-check (strict, NodeNext)`,
      );
    },
  );
} catch (error) {
  problems.push(
    `installed package check failed: ${error instanceof Error ? error.message : String(error)}`,
  );
}

if (problems.length > 0) {
  console.error(
    `FAIL package contents:\n${problems.map((p) => `  ${p}`).join("\n")}`,
  );
  process.exitCode = 1;
} else {
  console.info(
    `OK    package contents: ${packed.size} files, docs, exports and links resolve`,
  );
}
