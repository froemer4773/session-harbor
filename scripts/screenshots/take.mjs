// Nimmt die Screenshots für die README auf (nach docs/images/). Braucht den Demo-Server (demo-server.mts) und Chromium.
// Aufruf im Repo-Ordner:  node scripts/screenshots/take.mjs [http://localhost:3199]
// playwright-core muss auffindbar sein (npm i playwright-core in einem beliebigen Ordner, dann PLAYWRIGHT_CORE_DIR dorthin).
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import path from "node:path";

const base = process.argv[2] ?? "http://localhost:3199";
const out = path.resolve("docs/images");
mkdirSync(out, { recursive: true });
const require = createRequire((process.env.PLAYWRIGHT_CORE_DIR ?? process.cwd()) + "/");
const { chromium } = require("playwright-core");

// CHROMIUM_PATH: eigenes Chromium verwenden, falls Playwrights Browser-Download nicht zur Version passt.
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH, args: ["--no-sandbox"] } : {});
const settle = (page, ms = 700) => page.waitForTimeout(ms);

async function newPage(viewport, scale, rail) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: scale, locale: "de-DE", colorScheme: "dark" });
  const page = await ctx.newPage();
  await page.goto(base + "/");
  await page.evaluate((r) => localStorage.setItem("sh-nav-rail", r), rail ? "1" : "0");
  await page.fill('input[autocomplete="username"], input[type="text"]', "demo");
  await page.fill('input[type="password"]', "demo-passwort-123");
  await page.keyboard.press("Enter");
  await page.waitForSelector(".shell", { timeout: 10000 });
  return page;
}
const shot = (page, name) => page.screenshot({ path: path.join(out, name) });

// Desktop, Seitenleiste ausgeklappt
let page = await newPage({ width: 1280, height: 800 }, 1, false);
await page.goto(base + "/#/hosts"); await settle(page, 1200);
await shot(page, "dashboard.png");
await page.goto(base + "/#/hosts/pi"); await settle(page, 1200);
await shot(page, "host-sessions.png");
await page.goto(base + "/#/terminal/1"); await settle(page, 2500);
await shot(page, "terminal.png");
await page.goto(base + "/#/hosts/1/details"); await settle(page, 2500);
await shot(page, "host-details.png");

// Desktop, Seitenleiste eingeklappt (mit Hinweis beim Überfahren)
page = await newPage({ width: 1280, height: 800 }, 1, true);
await page.goto(base + "/#/hosts"); await settle(page, 1200);
await page.hover('.sb-item[data-tip^="webshop"]'); await settle(page, 300);
await shot(page, "seitenleiste-eingeklappt.png");

// Handy
page = await newPage({ width: 390, height: 844 }, 2, false);
await page.goto(base + "/#/hosts"); await settle(page, 1200);
await shot(page, "handy-dashboard.png");
await page.goto(base + "/#/terminal/1"); await settle(page, 2500);
await shot(page, "handy-terminal.png");

await browser.close();
console.log("Screenshots in", out);
