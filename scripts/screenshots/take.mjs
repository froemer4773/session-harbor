// Nimmt die Screenshots für die README auf (nach docs/images/). Braucht den Demo-Server (demo-server.mts) und Chromium.
// Aufruf im Repo-Ordner:  node scripts/screenshots/take.mjs [http://localhost:3199] [de|en]
// Ohne Sprache entstehen beide Sätze: deutsch in docs/images/, englisch in docs/images/en/.
// playwright-core muss auffindbar sein (npm i playwright-core in einem beliebigen Ordner, dann PLAYWRIGHT_CORE_DIR dorthin).
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import path from "node:path";

const base = process.argv[2] ?? "http://localhost:3199";
const langs = process.argv[3] ? [process.argv[3]] : ["de", "en"];
const require = createRequire((process.env.PLAYWRIGHT_CORE_DIR ?? process.cwd()) + "/");
const { chromium } = require("playwright-core");

// CHROMIUM_PATH: eigenes Chromium verwenden, falls Playwrights Browser-Download nicht zur Version passt.
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH, args: ["--no-sandbox"] } : {});
const settle = (page, ms = 700) => page.waitForTimeout(ms);

async function newPage(viewport, scale, rail, lang) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: scale, locale: lang === "en" ? "en-US" : "de-DE", colorScheme: "dark" });
  const page = await ctx.newPage();
  await page.goto(base + "/");
  await page.evaluate((r) => localStorage.setItem("sh-nav-rail", r), rail ? "1" : "0");
  await page.fill('input[autocomplete="username"], input[type="text"]', "demo");
  await page.fill('input[type="password"]', "demo-passwort-123");
  await page.keyboard.press("Enter");
  await page.waitForSelector(".shell", { timeout: 10000 });
  return page;
}

// Erfundene Palette-Einträge (Beispiele für die Bilder), je Sprache.
const PALETTE = {
  de: [
    { label: "Lieblings-Skill installieren", text: "/plugin install mein-skill@mein-marktplatz", send: true },
    { label: "Tests laufen lassen, Fehler beheben", text: "Führe die Tests aus und behebe fehlgeschlagene Tests, ohne die Tests selbst zu ändern.", send: true },
    { label: "Code-Review vor dem Commit", text: "Prüfe meine ungespeicherten Änderungen auf Fehler, unklare Namen und fehlende Tests. Ändere noch nichts.", send: false },
    { label: "Git-Stand", text: "git status -sb", send: true },
    { label: "Weitermachen", text: "Bitte mach an der letzten Aufgabe weiter.", send: true },
  ],
  en: [
    { label: "Install my favourite skill", text: "/plugin install my-skill@my-marketplace", send: true },
    { label: "Run tests, fix failures", text: "Run the tests and fix failing tests without changing the tests themselves.", send: true },
    { label: "Review before commit", text: "Review my uncommitted changes for bugs, unclear names and missing tests. Do not change anything yet.", send: false },
    { label: "Git status", text: "git status -sb", send: true },
    { label: "Carry on", text: "Please carry on with the last task.", send: true },
  ],
};

for (const lang of langs) {
  const out = path.resolve(lang === "en" ? "docs/images/en" : "docs/images");
  mkdirSync(out, { recursive: true });
  const shot = (page, name) => page.screenshot({ path: path.join(out, name) });

  // Desktop, Seitenleiste ausgeklappt
  let page = await newPage({ width: 1280, height: 800 }, 1, false, lang);
  await page.goto(base + "/#/hosts"); await settle(page, 1200);
  await shot(page, "dashboard.png");
  await page.goto(base + "/#/hosts/pi"); await settle(page, 1200);
  await shot(page, "host-sessions.png");
  // Datei-Explorer: Button „Dateien“ in der ersten Session-Zeile
  await page.locator(".session-row", { hasText: "webshop" }).locator("button[aria-label]").first().click().catch(() => {});
  await settle(page, 1500);
  await shot(page, "dateien.png");
  await page.evaluate((entries) => fetch("/api/palette", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ entries }) }), PALETTE[lang]);
  await page.goto(base + "/#/terminal/1"); await settle(page, 2500);
  await shot(page, "terminal.png");
  // Palette im Terminal öffnen
  await page.getByRole("button", { name: "Palette" }).first().click(); await settle(page, 800);
  await shot(page, "palette.png");
  await page.keyboard.press("Escape");
  // Palette pflegen in den Einstellungen
  await page.goto(base + "/#/einstellungen"); await settle(page, 1500);
  await page.getByRole("heading", { name: "Palette" }).first().evaluate((el) => el.scrollIntoView({ block: "start" })).catch(() => {});
  await settle(page, 500);
  await shot(page, "einstellungen-palette.png");
  await page.goto(base + "/#/hosts/1/details"); await settle(page, 2500);
  await shot(page, "host-details.png");

  // Docker: Container-Liste, Deploy-Dialog, Zugangsdaten (einmalig), Vorlagen in den Einstellungen
  const T = lang === "en"
    ? { deploy: "Deploy", now: "Deploy now", heading: "Docker" }
    : { deploy: "Deployen", now: "Jetzt deployen", heading: "Docker" };
  await page.goto(base + "/#/hosts/pi/docker"); await settle(page, 2000);
  await shot(page, "docker-container.png");
  await page.getByRole("button", { name: T.deploy, exact: true }).click(); await settle(page, 1200);
  await shot(page, "docker-deploy.png");
  await page.getByRole("button", { name: T.now }).click(); await settle(page, 800);
  await page.locator('input[type="password"]').last().fill("demo-passwort-123"); await page.keyboard.press("Enter"); await settle(page, 4000);
  await shot(page, "docker-zugang.png");
  // Aufräumen, damit der zweite Sprachdurchlauf den Namen wieder frei findet.
  await page.evaluate(async () => {
    const list = await (await fetch("/api/hosts/pi/docker/containers")).json();
    const c = (list.containers ?? list).find((x) => x.name === "sh-pi-os");
    if (c) await fetch(`/api/hosts/pi/docker/containers/${c.id}`, { method: "DELETE" });
  });
  await page.goto(base + "/#/einstellungen"); await settle(page, 1500);
  await page.getByRole("heading", { name: T.heading, exact: true }).first().evaluate((el) => el.scrollIntoView({ block: "start" })); await settle(page, 600);
  await shot(page, "einstellungen-docker.png");

  // Desktop, Seitenleiste eingeklappt: nur Symbole, Hinweis beim Überfahren der Kategorie
  page = await newPage({ width: 1280, height: 800 }, 1, true, lang);
  await page.goto(base + "/#/hosts"); await settle(page, 1200);
  await page.locator(".sb-gtoggle").nth(1).hover(); await settle(page, 400);
  await shot(page, "seitenleiste-eingeklappt.png");

  // Handy
  page = await newPage({ width: 390, height: 844 }, 2, false, lang);
  await page.goto(base + "/#/hosts"); await settle(page, 1200);
  await shot(page, "handy-dashboard.png");
  await page.goto(base + "/#/hosts/pi"); await settle(page, 1200);
  await shot(page, "handy-sessions.png");
  await page.goto(base + "/#/terminal/1"); await settle(page, 2500);
  await shot(page, "handy-terminal.png");
}

await browser.close();
console.log("Screenshots fertig:", langs.join(", "));
