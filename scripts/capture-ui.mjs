import { chromium } from "playwright";

const BASE = "https://vix-pi.vercel.app";
const OUT = "docs/screenshots";

const pages = [
  { path: "/", name: "01-dashboard" },
  { path: "/markets", name: "02-markets" },
  { path: "/portfolio", name: "03-portfolio" },
];

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();

for (const p of pages) {
  console.log(`capturing ${p.path}`);
  await page.goto(`${BASE}${p.path}`, { waitUntil: "networkidle", timeout: 30_000 }).catch(() => {});
  await page.waitForTimeout(3500);
  await page.screenshot({ path: `${OUT}/${p.name}.png`, fullPage: true });
}

// Also grab the first market detail if any markets exist
try {
  await page.goto(`${BASE}/markets`, { waitUntil: "networkidle", timeout: 30_000 });
  await page.waitForTimeout(3000);
  const firstMarket = await page.locator('a[href^="/markets/"]').first();
  if (await firstMarket.count()) {
    const href = await firstMarket.getAttribute("href");
    console.log(`capturing ${href}`);
    await page.goto(`${BASE}${href}`, { waitUntil: "networkidle" });
    await page.waitForTimeout(3500);
    await page.screenshot({ path: `${OUT}/04-market-detail.png`, fullPage: true });
  }
} catch (e) {
  console.log("market detail skipped:", e.message);
}

await browser.close();
console.log("done");
