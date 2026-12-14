// One person's log-out times (Staff → Edit → Log-out times).
// Saved in session_settings/main → people.<uid> = { idleMinutes, maxHours },
// the same place and shape as Settings → Log-out times (session-settings.js) and idle-logout.js.
import { db, auth } from "./firebase-config.js";
import { doc, getDoc, setDoc, updateDoc, deleteField, serverTimestamp, FieldPath }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

export const IDLE_CHOICES = [0, 5, 10, 15, 20, 30, 45, 60, 90, 120];   // must match firestore.rules and session-settings.js
const HOUR_CHOICES = Array.from({ length: 12 }, (_, i) => i + 1);
export const DEFAULT_IDLE = 30;    // the same as idle-logout.js
export const DEFAULT_HOURS = 12;

export const idleText = (m) => (m === 0 ? "Never" : m < 60 ? `${m} minutes` : m === 60 ? "1 hour" : `${m / 60} hours`);
export const hoursText = (h) => `${h} hour${h === 1 ? "" : "s"}`;

const ref = () => doc(db, "session_settings", "main");
const okIdle = (v) => IDLE_CHOICES.includes(v);
const okHours = (v) => HOUR_CHOICES.includes(v);

// Everyone's times, and this person's own (null = same as everyone)
export async function loadSessionFor(uid) {
  const snap = await getDoc(ref());
  const d = snap.exists() ? snap.data() : {};
  const p = (uid && d.people && d.people[uid]) || {};
  return {
    idleMinutes: okIdle(d.idleMinutes) ? d.idleMinutes : DEFAULT_IDLE,
    maxHours: okHours(d.maxHours) ? d.maxHours : DEFAULT_HOURS,
    person: {
      idleMinutes: okIdle(p.idleMinutes) ? p.idleMinutes : null,
      maxHours: okHours(p.maxHours) ? p.maxHours : null,
    },
  };
}

// Saves this person's times. Both null removes their entry, so they follow everyone's times again.
export async function saveSessionFor(uid, person, me) {
  const entry = {};
  if (okIdle(person.idleMinutes)) entry.idleMinutes = person.idleMinutes;
  if (okHours(person.maxHours)) entry.maxHours = person.maxHours;
  const empty = !Object.keys(entry).length;
  const by = (auth.currentUser && auth.currentUser.uid) || "";   // the rule checks this is the signed-in user
  const byName = String((me && me.name) || "");

  const snap = await getDoc(ref());
  if (!snap.exists()) {
    if (empty) return;   // nothing saved yet, so nothing to clear
    // First save ever: start with the standard times for everyone, as the Log-out times page shows
    await setDoc(ref(), {
      idleMinutes: DEFAULT_IDLE, maxHours: DEFAULT_HOURS,
      people: { [uid]: entry },
      updatedAt: serverTimestamp(), updatedBy: by, updatedByName: byName,
    });
    return;
  }
  // Replaces only this person's entry; everyone else's and the clinic-wide times stay as they are
  await updateDoc(ref(), new FieldPath("people", uid), empty ? deleteField() : entry,
    "updatedAt", serverTimestamp(), "updatedBy", by, "updatedByName", byName);
}