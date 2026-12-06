import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

export function fileSessionArchive(directory) {
  function filename(id) {
    if (!/^[A-Z2-9]{6}-\d{1,16}$/.test(id)) throw Error("Invalid session ID.");
    return path.join(directory, `${id}.json`);
  }
  function read(id) {
    try {
      return JSON.parse(fs.readFileSync(filename(id), "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }
  return {
    read,
    list() {
      let files;
      try {
        files = fs.readdirSync(directory);
      } catch (error) {
        if (error.code === "ENOENT") return [];
        throw error;
      }
      return files
        .filter((file) => /^[A-Z2-9]{6}-\d{1,16}\.json$/.test(file))
        .map((file) => read(file.slice(0, -5))?.summary)
        .filter(Boolean);
    },
    write(archive) {
      const file = filename(archive.summary.id);
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      const temporary = `${file}.${randomUUID()}.tmp`;
      try {
        // Write the new checkpoint in the same directory and replace atomically.
        const descriptor = fs.openSync(temporary, "wx", 0o600);
        try {
          fs.writeFileSync(descriptor, JSON.stringify(archive));
          fs.fsyncSync(descriptor);
        } finally {
          fs.closeSync(descriptor);
        }
        fs.renameSync(temporary, file);
      } finally {
        fs.rmSync(temporary, { force: true });
      }
    },
  };
}
