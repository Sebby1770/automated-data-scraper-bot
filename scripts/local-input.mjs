import { Buffer } from "node:buffer";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { stripVTControlCharacters, TextDecoder } from "node:util";
import { MAX_SNAPSHOT_BYTES, parseSnapshot } from "../docs/snapshot-model.js";

// Bound both the stat and the actual read. A growing file must not turn a
// finished export into a partial snapshot, or disclose its path on error.
export function readText(path, limit) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
    const file = fstatSync(fd);
    if (!file.isFile()) throw new Error("Choose a regular file.");
    if (file.size > limit) throw new Error("Choose a file of " + limit / 1024 + " KiB or less.");
    const bytes = Buffer.alloc(file.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!count) break;
      offset += count;
    }
    const end = fstatSync(fd);
    if (offset !== file.size || end.size !== file.size || end.mtimeMs !== file.mtimeMs)
      throw new Error("The file changed while being read. Retry after the export finishes.");
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    if (error.code) throw new Error("Choose a readable local UTF-8 file.", { cause: error });
    throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function readSnapshot(path, label) {
  try {
    return parseSnapshot(readText(path, MAX_SNAPSHOT_BYTES));
  } catch (error) {
    throw new Error(label + " snapshot · " + error.message, { cause: error });
  }
}

// Keep column names from adding fake status lines to terminal logs.
export function singleLine(text) {
  return stripVTControlCharacters(text).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ");
}
