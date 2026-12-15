// End of Day reviews: an Admin marks someone's day as reviewed, with an optional note back to them.
// One doc per person per day: eod_reviews/<dayKey>_<staffUid>. They see the note on My dashboard until they tap "Got it".
import { db, auth } from "./firebase-config.js";
import { doc, setDoc, deleteDoc, updateDoc, getDocs, collection, query, where, serverTimestamp }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const clip = (v, n) => String(v ?? "").trim().slice(0, n);
export const reviewId = (key, uid) => `${key}_${uid}`;

// Admins: every review for one day, by staff ID
export async function listReviewsOn(key) {
  const snap = await getDocs(query(collection(db, "eod_reviews"), where("dayKey", "==", key)));
  return new Map(snap.docs.map((d) => [d.data().staffUid, { id: d.id, ...d.data() }]));
}

export async function saveReview({ key, uid, name, note }, staff) {
  const rec = {
    dayKey: key, staffUid: uid, staffName: clip(name, 120), note: clip(note, 1000),
    reviewedBy: clip(staff && staff.name, 120), reviewedByUid: (auth.currentUser && auth.currentUser.uid) || "", seenAt: null,
  };
  await setDoc(doc(db, "eod_reviews", reviewId(key, uid)), { ...rec, reviewedAt: serverTimestamp() });
  return { id: reviewId(key, uid), ...rec, reviewedAt: new Date() };
}

export const removeReview = (key, uid) => deleteDoc(doc(db, "eod_reviews", reviewId(key, uid)));

// Staff: notes from an Admin they haven't seen yet, newest day first
export async function myUnseenReviews(uid) {
  if (!uid) return [];
  const snap = await getDocs(query(collection(db, "eod_reviews"), where("staffUid", "==", uid), where("seenAt", "==", null)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((r) => r.note)
    .sort((a, b) => String(b.dayKey).localeCompare(String(a.dayKey)));
}

export const markReviewSeen = (id) => updateDoc(doc(db, "eod_reviews", id), { seenAt: serverTimestamp() });