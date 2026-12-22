#!/usr/bin/env node
// Berechnet die Version der App und schreibt sie nach version.json im Repo-Ordner (steht in .gitignore).
// Schema: MAJOR.MINOR stehen von Hand in der package.json (Feld "version", z. B. 1.1.0), PATCH ist die
// Anzahl der Commits (git rev-list --count HEAD). Ohne vollständigen Git-Verlauf (kein .git, flacher Klon)
// ist die Zahl unbekannt: dann gilt MAJOR.MINOR.0-dev, der Commit steht trotzdem dabei, wenn er bekannt ist.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Reine Rechnung (getestet). count = null heißt unbekannt.
export function buildInfo({ base, count, commit, builtAt }) {
  const [major, minor] = base.split(".");
  const known = Number.isInteger(count) && count > 0;
  return {
    version: known ? `${major}.${minor}.${count}` : `${major}.${minor}.0-dev`,
    commit: commit || "unknown",
    builtAt,
  };
}

function git(root, args) {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

export function computeVersion(root) {
  const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  const shallow = git(root, ["rev-parse", "--is-shallow-repository"]) === "true";
  const countText = shallow ? null : git(root, ["rev-list", "--count", "HEAD"]);
  return buildInfo({
    base: pkg.version,
    count: countText === null ? null : Number(countText),
    commit: git(root, ["rev-parse", "--short", "HEAD"]) ?? "",
    builtAt: new Date().toISOString(),
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const info = computeVersion(root);
  writeFileSync(path.join(root, "version.json"), JSON.stringify(info, null, 2) + "\n");
  console.log(`Version ${info.version} (${info.commit})`);
}
