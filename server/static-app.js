import express from "express";
import { readFileSync } from "node:fs";
import path from "node:path";

// Compare the actual entry Vite served, including its content hash.
export function builtAppEntry(root) {
  try {
    const html = readFileSync(path.join(root, "dist/index.html"), "utf8");
    return html.match(
      /<script\b(?=[^>]*\btype="module")[^>]*\bsrc="([^"]+)"/,
    )?.[1];
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

export function serveBuiltApp(app, root) {
  const directory = path.join(root, "dist");
  app.use(express.static(directory));
  // User-owned TV installs often live under ~/.local. Only the requested file,
  // rather than any absolute parent directory, participates in dotfile checks.
  app.use((_req, res) => res.sendFile("index.html", { root: directory }));
}
