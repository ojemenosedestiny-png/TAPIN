#!/usr/bin/env node
/**
 * Development only: the morning rush, measured. Creates a throwaway school with N students and cards, opens the
 * real kiosk page in Chrome, taps every card through the USB-reader path, and reports:
 *   - time from tap (Enter) to the person's name on screen (target: under 200 ms);
 *   - that every tap reached the server exactly once, including taps made while the network was switched off.
 * Then deletes the school.
 *
 *   npx next dev -p 3100          (in another terminal)
 *   node scripts/kiosk-load-test.mjs --taps 300 --interval 1000 --base http://localhost:3100
 *
 * Options: --taps N (default 300), --interval ms between taps (default 1000: 300 taps in 5 minutes),
 *          --offline-from 0.4 --offline-to 0.6 (part of the run with the network off), --base URL.
 * Needs .env.local with NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY, and Chrome installed.
 */
import { readFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { chromium } from "playwright";

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
};
const TAPS = Number(arg("taps", 300));
const INTERVAL = Number(arg("interval", 1000));
const OFF_FROM = Number(arg("offline-from", 0.4));
const OFF_TO = Number(arg("offline-to", 0.6));
const BASE = arg("base", "http://localhost:3100");
const CHROME = arg("chrome", process.platform === "win32" ? "C:/Program Files/Google/Chrome/Application/chrome.exe" : undefined);

const env = Object.fromEntries(readFileSync(".env.local", "utf8").split(/\r?\n/).filter((l) => l.includes("=") && !l.startsWith("#"))
  .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).replace(/^"|"$/g, "")]));
const url = env.NEXT_PUBLIC_SUPABASE_URL;
const key = env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY;
if (!url || !key) throw new Error("Needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local");
const H = { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json", Prefer: "return=representation" };
const rest = async (path, init = {}) => {
  const r = await fetch(`${url}/rest/v1/${path}`, { ...init, headers: { ...H, ...(init.headers ?? {}) } });
  const text = await r.text();
  const body = text ? JSON.parse(text) : null;
  if (!r.ok) throw new Error(`${path}: ${JSON.stringify(body)}`);
  return body;
};

let schoolId = null;
try {
  // ---- a throwaway school: everyone arrives "today", closing late so every first tap is a sign-in
  const [school] = await rest("schools", { method: "POST", body: JSON.stringify({ name: `Load test ${Date.now()}`, resumption_time: "23:00", closing_time: "23:59", absence_cutoff_time: "23:58" }) });
  schoolId = school.id;
  const [cls] = await rest("classes", { method: "POST", body: JSON.stringify({ school_id: schoolId, name: "JSS 1A" }) });
  const students = await rest("students", { method: "POST", body: JSON.stringify(Array.from({ length: TAPS }, (_, i) => ({
    school_id: schoolId, class_id: cls.id, admission_no: `LT-${i + 1}`, first_name: `Pupil${i + 1}`, last_name: "Test",
  }))) });
  const cards = students.map((s) => ({ school_id: schoolId, uid: `04${randomBytes(6).toString("hex").toUpperCase()}`, holder_type: "student", holder_id: s.id }));
  await rest("cards", { method: "POST", body: JSON.stringify(cards), headers: { Prefer: "return=minimal" } });
  const token = `tapin_dev_${randomBytes(32).toString("base64url")}`;
  const [device] = await rest("devices", { method: "POST", body: JSON.stringify({ school_id: schoolId, name: "Load test gate", token_hash: createHash("sha256").update(token).digest("hex") }) });
  console.log(`School ready: ${TAPS} students and cards.`);

  // ---- the kiosk
  const browser = await chromium.launch({ executablePath: CHROME });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await page.goto(`${BASE}/kiosk`);
  await page.evaluate((t) => localStorage.setItem("tapin.kiosk.token", t), token);
  await page.goto(`${BASE}/kiosk`, { waitUntil: "load" });
  await page.getByRole("button", { name: /start scanning/i }).click({ timeout: 60_000 });
  // Wait until the roster is saved on the device.
  await page.waitForFunction(async () => {
    const c = await caches.open("tapin-kiosk-roster-v1");
    const r = await c.match("/kiosk/roster");
    return r ? (await r.json()).entries.length > 0 : false;
  }, null, { timeout: 120_000, polling: 500 });
  console.log("Roster saved on the kiosk. Tapping…");

  // Time from Enter to the expected name on screen, measured inside the page.
  await page.evaluate(() => {
    window.__lat = [];
    window.__gap = 0;
    window.__lastKey = 0;
    window.addEventListener("keydown", (e) => {
      if (window.__lastKey) window.__gap = Math.max(window.__gap, e.timeStamp - window.__lastKey);
      window.__lastKey = e.timeStamp;
      if (e.key === "Enter") window.__t0 = performance.now();
    }, true);
    new MutationObserver(() => {
      const h = document.querySelector("h1");
      if (window.__want && h && h.textContent === window.__want) {
        window.__lat.push(performance.now() - window.__t0);
        window.__want = null;
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });

  let offline = false;
  const missed = [];
  for (let i = 0; i < TAPS; i++) {
    const f = i / TAPS;
    if (!offline && f >= OFF_FROM && f < OFF_TO) { await context.setOffline(true); offline = true; console.log(`  network OFF at tap ${i + 1}`); }
    if (offline && f >= OFF_TO) { await context.setOffline(false); offline = false; console.log(`  network ON at tap ${i + 1}`); }
    await page.evaluate((name) => { window.__want = name; window.__gap = 0; window.__lastKey = 0; }, `${students[i].first_name} ${students[i].last_name}`);
    // Like a USB reader: the whole card number and Enter as one burst of key events. (Typing key by key through
    // the automation tool waits on the page between keys, which a real reader doesn't.)
    await page.evaluate((uid) => {
      for (const key of [...uid, "Enter"]) window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    }, cards[i].uid);
    await page.waitForTimeout(INTERVAL);
    const [left, gap] = await page.evaluate(() => [window.__want ? (document.querySelector("h1")?.textContent ?? "(no name on screen)") + (document.body.innerText.includes("Reading card") ? " [reading card]" : "") : null, window.__gap]);
    if (left !== null) missed.push(`tap ${i + 1}: screen showed "${left}"${offline ? " (offline)" : ""}; slowest key gap ${Math.round(gap)} ms`);
  }
  if (offline) await context.setOffline(false);
  const lat = await page.evaluate(() => window.__lat);

  // Let the kiosk send what it saved while offline.
  console.log("Waiting for saved taps to send…");
  const deadline = Date.now() + 120_000;
  for (;;) {
    const left = await page.evaluate(() => { try { return JSON.parse(localStorage.getItem("tapin.kiosk.queue.v1") || "[]").length; } catch { return -1; } });
    if (left === 0 || Date.now() > deadline) break;
    await page.waitForTimeout(2000);
  }
  await browser.close();

  // ---- exactly once
  const taps = await rest(`tap_events?select=client_id,holder_id,result&device_id=eq.${device.id}&limit=10000`);
  const clientIds = new Set(taps.map((t) => t.client_id));
  const att = await rest(`attendance?select=holder_id&school_id=eq.${schoolId}&limit=10000`);
  const perStudent = new Map();
  for (const a of att) perStudent.set(a.holder_id, (perStudent.get(a.holder_id) ?? 0) + 1);

  const sorted = [...lat].sort((a, b) => a - b);
  const pct = (p) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))].toFixed(0) : "–";
  console.log("\nTap to screen (ms):");
  console.log(`  shown ${lat.length} of ${TAPS}  ·  median ${pct(50)}  ·  95th ${pct(95)}  ·  max ${pct(100)}  ·  over 200 ms: ${lat.filter((x) => x > 200).length}`);
  for (const m of missed.slice(0, 10)) console.log(`  not seen on screen: ${m}`);
  console.log("Server:");
  console.log(`  taps saved ${taps.length} (unique ids ${clientIds.size})  ·  students signed in ${perStudent.size} of ${TAPS}  ·  signed in twice: ${[...perStudent.values()].filter((n) => n > 1).length}`);
  const ok = taps.length === TAPS && clientIds.size === TAPS && perStudent.size === TAPS && [...perStudent.values()].every((n) => n === 1);
  console.log(ok ? "\nPASS: every tap reached the server exactly once." : "\nFAIL: see the counts above.");
  process.exitCode = ok ? 0 : 1;
} finally {
  if (schoolId) await fetch(`${url}/rest/v1/schools?id=eq.${schoolId}`, { method: "DELETE", headers: H }).catch(() => {});
  console.log("Test school deleted.");
}
