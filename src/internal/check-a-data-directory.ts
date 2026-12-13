import { Array, Effect, FileSystem, Path, Result, Schema, Stream } from "effect";
import { Yaml } from "effect/encoding";

const RAW_DIRECTORY = "raw";

const NORMALIZED_DIRECTORY = "normalized";

const NAME_STARTING_WITH_A_DOT = /(?:^|\/)\.(?!\.?(?:\/|$))/u;

const FRONT_MATTER = /^---\r?\n(?<yaml>[\s\S]*?)\r?\n---(?:\r?\n|$)/u;

const decodeFrontMatter = Schema.decodeUnknownResult(
  Schema.Struct({
    sources: Schema.NonEmptyArray(
      Schema.Struct({
        path: Schema.NonEmptyString,
        sha256: Schema.optional(Schema.String),
      }),
    ),
  }),
);

class DataDirectoryLacksItsDirectories extends Schema.TaggedError<DataDirectoryLacksItsDirectories>()(
  "DataDirectoryLacksItsDirectories",
  { directory: Schema.String, missing: Schema.NonEmptyArray(Schema.String) },
) {
  public override get message() {
    return `${this.directory} has no ${this.missing.map((name) => `${name}/`).join(" or ")} directory. Normalize checks a directory that holds ${RAW_DIRECTORY}/ and ${NORMALIZED_DIRECTORY}/.`;
  }
}

class RawAndNormalizedDoNotMatch extends Schema.TaggedError<RawAndNormalizedDoNotMatch>()(
  "RawAndNormalizedDoNotMatch",
  { directory: Schema.String, failures: Schema.NonEmptyArray(Schema.String) },
) {
  public override get message() {
    return [
      `${RAW_DIRECTORY}/ and ${NORMALIZED_DIRECTORY}/ don't match in ${this.directory}:`,
      ...this.failures.map((failure) => `  ${failure}`),
    ].join("\n");
  }
}

const isDirectory = (target: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    if (!(yield* fileSystem.exists(target))) {
      return false;
    }
    return (yield* fileSystem.stat(target)).type === "Directory";
  });

const listFiles = (directory: string, pattern: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const entries = yield* fileSystem.glob(pattern, { root: directory });
    return yield* Effect.filter(entries, (entry) =>
      Effect.map(
        fileSystem.stat(path.join(directory, entry)),
        (information) => information.type === "File",
      ),
    );
  });

const sha256Of = (filePath: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    return yield* Effect.map(
      Stream.runFold(
        fileSystem.stream(filePath),
        () => new Bun.CryptoHasher("sha256"),
        (hasher, chunk) => hasher.update(chunk),
      ),
      (hasher) => hasher.digest("hex"),
    );
  });

const onOneLine = (text: string) => text.replaceAll(/\s*\n\s*/gu, " ");

const parseYaml = (yaml: string) =>
  Result.try(() => Yaml.parse(yaml)).pipe(
    Result.flatMap((value) => {
      const isParseResult = Result.isResult(value) && typeof value.pipe === "function";
      return isParseResult ? value : Result.succeed(value);
    }),
  );

const sourcesListedIn = (file: string, markdown: string) =>
  Result.fromNullishOr(
    FRONT_MATTER.exec(markdown)?.groups?.["yaml"],
    () => `${file} doesn't start with front matter that lists its sources.`,
  ).pipe(
    Result.flatMap((yaml) =>
      Result.mapError(
        parseYaml(yaml),
        (cause) => `${file} has front matter that isn't valid YAML: ${String(cause)}`,
      ),
    ),
    Result.flatMap((frontMatter) =>
      Result.mapError(
        decodeFrontMatter(frontMatter),
        (issue) =>
          `${file} has front matter that doesn't list its sources: ${onOneLine(issue.message)}`,
      ),
    ),
    Result.map(({ sources }) => sources.map((source) => ({ file, source }))),
  );

export const checkDataDirectory = (directory: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const missing = yield* Effect.filter([RAW_DIRECTORY, NORMALIZED_DIRECTORY], (name) =>
      Effect.map(isDirectory(path.join(directory, name)), (isThere) => !isThere),
    );
    if (Array.isArrayNonEmpty(missing)) {
      return yield* new DataDirectoryLacksItsDirectories({ directory, missing });
    }
    const rawFiles = yield* listFiles(directory, `${RAW_DIRECTORY}/**/*`);
    const normalizedFiles = yield* listFiles(directory, `${NORMALIZED_DIRECTORY}/**/*.md`);
    const frontMatters = yield* Effect.forEach(normalizedFiles, (file) =>
      Effect.map(fileSystem.readFileString(path.join(directory, file)), (markdown) =>
        sourcesListedIn(file, markdown),
      ),
    );
    const [listings, unreadable] = Array.separate(frontMatters);
    const listedSources = listings.flat();
    const listedPaths = new Set(listedSources.map(({ source }) => source.path));
    const digests = yield* Effect.forEach(rawFiles, (rawFile) =>
      sha256Of(path.join(directory, rawFile)),
    );
    const sha256ByRawFile = new Map(Array.zip(rawFiles, digests));
    const failures = Array.dedupe([
      ...[...sha256ByRawFile]
        .filter(([rawFile]) => !listedPaths.has(rawFile))
        .map(
          ([rawFile, sha256]) =>
            `${rawFile} is not a source of any file in ${NORMALIZED_DIRECTORY}/. Its sha256 is ${sha256}.`,
        ),
      ...unreadable,
      ...listedSources.flatMap(({ file, source }) => {
        const sha256 = sha256ByRawFile.get(source.path);
        if (sha256 === undefined) {
          return [
            NAME_STARTING_WITH_A_DOT.test(source.path)
              ? `${file} lists ${source.path} as a source, but Normalize skips names that start with a dot.`
              : `${file} lists ${source.path} as a source, but no file under ${RAW_DIRECTORY}/ has that exact path.`,
          ];
        }
        if (source.sha256 === undefined) {
          return [`${file} lists ${source.path} without a sha256. The file's sha256 is ${sha256}.`];
        }
        if (source.sha256 !== sha256) {
          return [
            `${file} lists a sha256 for ${source.path} that doesn't match the file. The file's sha256 is ${sha256}.`,
          ];
        }
        return [];
      }),
    ]);
    if (Array.isArrayNonEmpty(failures)) {
      return yield* new RawAndNormalizedDoNotMatch({ directory, failures });
    }
  });
