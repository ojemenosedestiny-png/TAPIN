/**
 * Turns docs/proposal/school-proposal.html into the A4 PDF sent to schools.
 *
 *   node docs/proposal/render.mjs
 *
 * Writes TapIn-School-Proposal.pdf in the project folder. Edit the HTML (prices are on page 6, your name on
 * pages 2 and 7), then run this again. Uses Chrome; set CHROME_PATH if it is installed somewhere else.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(here, "school-proposal.html");
const OUT = path.join(here, "..", "..", "TapIn-School-Proposal.pdf");
const CHROME = process.env.CHROME_PATH
  || (process.platform === "win32" ? "C:/Program Files/Google/Chrome/Application/chrome.exe" : undefined);

const browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
try {
  const page = await browser.newPage({ viewport: { width: 794, height: 1123 } });
  await page.goto("file:///" + SRC.split(path.sep).join("/"), { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  // A page whose content no longer fits would be cut off in the PDF: say so.
  const over = await page.$$eval(".page .inner", (els) => els.map((e, i) => ({ page: i + 1, over: e.scrollHeight - e.clientHeight })).filter((x) => x.over > 2));
  if (over.length) console.warn("Too much on page(s):", over.map((o) => o.page).join(", "), "- shorten the text there.");
  await page.pdf({ path: OUT, format: "A4", printBackground: true, preferCSSPageSize: true });
  console.log("Saved", OUT);
} finally {
  await browser.close();
}
