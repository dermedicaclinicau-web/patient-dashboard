// seo-activity.js — SEO → Reports: time spent in the SEO section.
// Each minute someone has the SEO section showing and has used it (a tap, a key, scrolling or the mouse moving)
// in the last 3 minutes is saved once: seo_activity/<uid>__<day>.mins (minute of the Perth day, 0–1439).
// Days before this change have .slots (5-minute blocks) instead; the report reads both.
import { db, auth } from "./firebase-config.js";
import { doc, setDoc, arrayUnion, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const IDLE_MS = 3 * 60000;
const DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Perth" });
const HM = new Intl.DateTimeFormat("en-GB", { timeZone: "Australia/Perth", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
let on = false, lastUse = 0, nameNow = "";
const sent = new Set();

const inSeo = () => /^#\/seo(\/|$)/.test(location.hash || "");
const nameOf = () => nameNow || (auth.currentUser && auth.currentUser.displayName) || "";

async function tick() {
  if (!inSeo() || document.hidden || Date.now() - lastUse > IDLE_MS) return;
  const uid = auth.currentUser && auth.currentUser.uid;
  if (!uid) return;
  const now = new Date();
  const day = DAY.format(now);
  const [h, m] = HM.format(now).split(":").map(Number);
  const min = (h % 24) * 60 + m;
  const k = `${uid}|${day}|${min}`;
  if (sent.has(k)) return;
  sent.add(k);
  try {
    await setDoc(doc(db, "seo_activity", `${uid}__${day}`),
      { uid, name: nameOf().slice(0, 120), day, mins: arrayUnion(min), at: serverTimestamp() }, { merge: true });
  } catch (err) {
    sent.delete(k);
    console.warn("SEO time not saved:", err);
  }
}

export function trackSeoTime(staff) {
  nameNow = String((staff && staff.name) || nameNow || "");
  lastUse = Date.now();
  if (on) { tick(); return; }
  on = true;
  const use = () => { lastUse = Date.now(); };
  ["pointerdown", "keydown", "wheel", "touchstart", "mousemove", "scroll"].forEach((ev) =>
    window.addEventListener(ev, use, { passive: true, capture: true }));
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { use(); tick(); } });
  setInterval(tick, 30000);   // twice a minute, so no minute is missed
  tick();
}