import { expect } from "bun:test";

import { Task } from "@sshkeda/task";
import { Array, Effect, FileSystem, Path } from "effect";

import { checkDataDirectory } from "../../src/index.ts";

const sha256Of = (bytes: string) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

const normalizedFrom = (sources: readonly { readonly path: string; readonly bytes: string }[]) =>
  [
    "---",
    "sources:",
    ...sources.flatMap((source) => [
      `  - path: "${source.path}"`,
      `    sha256: "${sha256Of(source.bytes)}"`,
    ]),
    "---",
    "",
    "## Page 1",
  ].join("\n");

const checkDirectoryHolding = (files: Readonly<Record<string, string>>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fileSystem.makeTempDirectoryScoped();
      yield* Effect.forEach(Object.entries(files), ([file, text]) =>
        Effect.gen(function* () {
          const filePath = path.join(directory, file);
          yield* fileSystem.makeDirectory(path.dirname(filePath), { recursive: true });
          yield* fileSystem.writeFileString(filePath, text);
        }),
      );
      yield* checkDataDirectory(directory);
    }),
  );

const failuresOf = (files: Readonly<Record<string, string>>) =>
  checkDirectoryHolding(files).pipe(
    Effect.as(Array.empty<string>()),
    Effect.catchTag("RawAndNormalizedDoNotMatch", (failure) => Effect.succeed(failure.failures)),
  );

export const upToDateDirectory = Task.make({
  name: "passes-when-every-normalized-file-matches-its-sources",
  run: checkDirectoryHolding({
    "raw/deck.pdf": "deck",
    "raw/calls/recording.m4a": "recording",
    "raw/calls/slides.pdf": "slides",
    "raw/.DS_Store": "",
    "normalized/deck.md": normalizedFrom([{ path: "raw/deck.pdf", bytes: "deck" }]).replaceAll(
      "\n",
      "\r\n",
    ),
    "raw/notes.txt": "notes",
    "normalized/notes.md": [
      "---",
      '"~effect/Result": "metadata"',
      "sources:",
      "  - path: raw/notes.txt",
      `    sha256: "${sha256Of("notes")}"`,
      "---",
    ].join("\n"),
    "normalized/calls/recording.md": normalizedFrom([
      { path: "raw/calls/recording.m4a", bytes: "recording" },
      { path: "raw/calls/slides.pdf", bytes: "slides" },
    ]),
  }),
});

export const outOfDateDirectory = Task.make({
  name: "reports-every-failure-in-one-run",
  run: Effect.gen(function* () {
    const failures = yield* failuresOf({
      "raw/deck.pdf": "the deck after it changed",
      "raw/new.pdf": "a deck nobody normalized",
      "raw/calls/recording.m4a": "recording",
      "raw/logo.png": "logo",
      "raw/chart.png": "chart",
      "normalized/deck.md": normalizedFrom([
        { path: "raw/deck.pdf", bytes: "the deck before it changed" },
        { path: "raw/gone.pdf", bytes: "a deck that was removed" },
      ]),
      "normalized/calls.md": normalizedFrom([
        { path: "./raw/calls/recording.m4a", bytes: "recording" },
        { path: "raw/calls", bytes: "a directory" },
        { path: "normalized/deck.md", bytes: "a normalized file" },
        { path: "raw/.secret.pdf", bytes: "a hidden file" },
      ]),
      "raw/.secret.pdf": "a hidden file",
      "normalized/logo.md":
        '---\nsources:\n  - path: "raw/logo.png"\n    sha256: "NOT-A-HASH"\n---',
      "normalized/chart.md":
        '---\nsources:\n  - path: "raw/chart.png"\n  - path: "raw/chart.png"\n---',
      "normalized/notes.md": "## Page 1",
    });
    expect(failures).toEqual([
      `raw/calls/recording.m4a is not a source of any file in normalized/. Its sha256 is ${sha256Of("recording")}.`,
      `raw/new.pdf is not a source of any file in normalized/. Its sha256 is ${sha256Of("a deck nobody normalized")}.`,
      "normalized/notes.md doesn't start with front matter that lists its sources.",
      "normalized/calls.md lists ./raw/calls/recording.m4a as a source, but no file under raw/ has that exact path.",
      "normalized/calls.md lists raw/calls as a source, but no file under raw/ has that exact path.",
      "normalized/calls.md lists normalized/deck.md as a source, but no file under raw/ has that exact path.",
      "normalized/calls.md lists raw/.secret.pdf as a source, but Normalize skips names that start with a dot.",
      `normalized/chart.md lists raw/chart.png without a sha256. The file's sha256 is ${sha256Of("chart")}.`,
      `normalized/deck.md lists a sha256 for raw/deck.pdf that doesn't match the file. The file's sha256 is ${sha256Of("the deck after it changed")}.`,
      "normalized/deck.md lists raw/gone.pdf as a source, but no file under raw/ has that exact path.",
      `normalized/logo.md lists a sha256 for raw/logo.png that doesn't match the file. The file's sha256 is ${sha256Of("logo")}.`,
    ]);
  }),
});

export const unreadableFrontMatter = Task.make({
  name: "says-why-front-matter-cannot-be-read",
  run: Effect.gen(function* () {
    const failures = yield* failuresOf({
      "raw/.keep": "",
      "normalized/broken.md": "---\nsources: [\n---",
      "normalized/empty.md": "---\nsources: []\n---",
    });
    expect(failures.map((failure) => failure.slice(0, failure.indexOf(":")))).toEqual([
      "normalized/broken.md has front matter that isn't valid YAML",
      "normalized/empty.md has front matter that doesn't list its sources",
    ]);
  }),
});

export const directoryWithoutNormalized = Task.make({
  name: "reports-a-directory-without-normalized",
  run: Effect.gen(function* () {
    const missing = yield* checkDirectoryHolding({
      "raw/deck.pdf": "deck",
      normalized: "a file, not a directory",
    }).pipe(
      Effect.as(Array.empty<string>()),
      Effect.catchTag("DataDirectoryLacksItsDirectories", (failure) =>
        Effect.succeed(failure.missing),
      ),
    );
    expect(missing).toEqual(["normalized"]);
  }),
});
