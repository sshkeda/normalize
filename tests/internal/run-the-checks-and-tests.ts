import { Task } from "@sshkeda/task";
import { Effect } from "effect";

import {
  directoryWithoutNormalized,
  outOfDateDirectory,
  unreadableFrontMatter,
  upToDateDirectory,
} from "./checks-data-directories.ts";

const checkCode = Task.make({
  name: "check-code",
  run: Effect.asVoid(Task.exec("bunx", ["--no-install", "@sshkeda/check"])),
});

export const ci = Task.make({
  name: "ci",
  run: Task.allSettled([
    checkCode,
    upToDateDirectory,
    outOfDateDirectory,
    unreadableFrontMatter,
    directoryWithoutNormalized,
  ]),
});
