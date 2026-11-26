#!/usr/bin/env bun
import { Task } from "@sshkeda/task";
import { Config, Effect } from "effect";

import { checkDataDirectory } from "../src/index.ts";

const DATA_DIRECTORY_VARIABLE = "SSHKEDA_NORMALIZE_DATA_DIRECTORY";

if (import.meta.main) {
  process.env[DATA_DIRECTORY_VARIABLE] = process.cwd();
}

export default Task.make({
  name: "normalize",
  run: Effect.flatMap(Config.String(DATA_DIRECTORY_VARIABLE), checkDataDirectory),
});
