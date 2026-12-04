// seo-activity.js — SEO → Reports: time spent in the SEO section.
// While someone has the SEO section open and is using it (a tap, a key, scrolling or the mouse moving in the last 5 minutes,
// with the tab showing), each 5-minute block of the clock is saved once: seo_activity/<uid>__<day>.slots
import { db, auth } from "./firebase-config.js";
import { doc, setDoc, arrayUnion, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const IDLE_MS = 5 * 60000;
const DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Perth" });
const HM = new Intl.DateTimeFormat("en-GB", { timeZone: "Australia/Perth", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
let on = false, lastUse = 0, nameNow = "";
const sent = new Set();

const inSeo = () => /^#\/seo(\/|$)/.test(location.hash || "");

async function tick() {
  if (!inSeo() || document.hidden || Date.now() - lastUse > IDLE_MS) return;
  const uid = auth.currentUser && auth.currentUser.uid;
  if (!uid) return;
  const now = new Date();
  const day = DAY.format(now);
  const [h, m] = HM.format(now).split(":").map(Number);
  const slot = Math.floor((((h % 24) * 60) + m) / 5);
  const k = `${uid}|${day}|${slot}`;
  if (sent.has(k)) return;
  sent.add(k);
  try {
    await setDoc(doc(db, "seo_activity", `${uid}__${day}`),
      { uid, name: nameNow.slice(0, 120), day, slots: arrayUnion(slot), at: serverTimestamp() }, { merge: true });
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
  setInterval(tick, 60000);
  tick();
}