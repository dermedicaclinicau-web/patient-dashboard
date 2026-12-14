// One person's log-out times (Staff → Edit → Log-out times).
// Saved in session_settings/main → people.<uid>, the same place Settings → Log-out times uses.

// These two lines must match the top of session-settings.js.
import { db } from "./firebase.js";
import { doc, getDoc, setDoc, updateDoc, deleteField, serverTimestamp, FieldPath }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

export const IDLE_CHOICES = [0, 5, 10, 15, 20, 30, 45, 60, 90, 120];
export const DEFAULT_IDLE = 30;
export const DEFAULT_HOURS = 12;

export const idleText = (m) => (m === 0 ? "Never" : m < 60 ? `${m} minutes` : m === 60 ? "1 hour"
  : m === 90 ? "1½ hours" : `${m / 60} hours`);
export const hoursText = (h) => (h === 1 ? "1 hour" : `${h} hours`);

const ref = () => doc(db, "session_settings", "main");
const okIdle = (v) => Number.isInteger(v) && v >= 0 && v <= 120;
const okHours = (v) => Number.isInteger(v) && v >= 1 && v <= 12;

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
  if (person.idleMinutes != null) entry.idleMinutes = person.idleMinutes;
  if (person.maxHours != null) entry.maxHours = person.maxHours;
  const empty = !Object.keys(entry).length;
  const by = (me && (me.uid || me.id)) || "";
  const byName = (me && me.name) || "";
  try {
    // Replaces only this person's entry; everyone else's stays as it is
    await updateDoc(ref(), new FieldPath("people", uid), empty ? deleteField() : entry,
      "updatedAt", serverTimestamp(), "updatedBy", by, "updatedByName", byName);
  } catch (err) {
    if (!err || err.code !== "not-found") throw err;
    if (empty) return;                                   // nothing saved yet, nothing to clear
    await setDoc(ref(), { people: { [uid]: entry }, updatedAt: serverTimestamp(), updatedBy: by, updatedByName: byName });
  }
}