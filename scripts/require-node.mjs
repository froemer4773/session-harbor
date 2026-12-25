// Bricht vor den Tests mit einer klaren Meldung ab, wenn Node zu alt ist. Sonst scheitert Vitest 5 mit Node 18 an
// `does not provide an export named 'hash'`, und `engines` in package.json warnt bei `npm run` nicht.
// Mindestversion wie `engines.node` in package.json und `.nvmrc`.
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 12)) {
  console.error(`Node >= 22.12 nötig (siehe .nvmrc), aktuell ${process.version}. Mit "nvm use" wechseln.`);
  process.exit(1);
}
