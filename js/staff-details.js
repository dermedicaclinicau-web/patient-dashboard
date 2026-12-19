// Staff registration details (Staff → Edit → Registration), for filling in forms.
// Comes from the staff list in Apps Script (not the login token, which has a size limit).
// Kept for 5 minutes in memory, and on this device so forms can fill in straight away next time.
import { callApi } from "./appointments.js";

const STORE_KEY = "dm.staffDetails";
const STORE_DAYS = 7;   // an older copy on this device isn't used
let cache = null;
let cachedAt = 0;
let pending = null;     // one request at a time

const clean = (arr) => (Array.isArray(arr) ? arr : []).map((s) => ({
  id: String(s.id || ""), name: String(s.name || ""), role: String(s.role || ""),
  providerNo: String(s.providerNo || ""), prescriberNo: String(s.prescriberNo || ""),
  ahpraNo: String(s.ahpraNo || ""), quals: String(s.quals || ""),
  // On the SEO task board: the SEO role, or given SEO work access (s.seo, sent by Apps Script)
  seo: s.seo === true || /^seo$/i.test(String(s.role || "")),
}));

// The last list saved on this device (straight away, no waiting), or null
export function storedStaffDetails() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
    if (!s || !Array.isArray(s.list) || Date.now() - Number(s.at || 0) > STORE_DAYS * 86400000) return null;
    return s.list;
  } catch { return null; }
}

// Staff → Save can call this so the next form asks Apps Script again
export function clearStaffDetails() { cache = null; cachedAt = 0; }

export async function listStaffDetails({ force = false } = {}) {
  if (!force && cache && Date.now() - cachedAt < 5 * 60000) return cache;
  if (pending) return pending;
  pending = callApi({ action: "staffList" })
    .then((res) => {
      cache = clean(res.staff);
      cachedAt = Date.now();
      try { localStorage.setItem(STORE_KEY, JSON.stringify({ at: cachedAt, list: cache })); } catch { /* private mode or storage full */ }
      return cache;
    })
    .finally(() => { pending = null; });
  return pending;
}

// The logged-in staff member's entry (by ID, then by name)
export function staffDetailsFor(list, staff) {
  if (!staff || !Array.isArray(list)) return null;
  const ids = [staff.uid, staff.id].filter(Boolean).map(String);
  const nm = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
  return list.find((s) => ids.includes(s.id)) || list.find((s) => nm(s.name) && nm(s.name) === nm(staff.name)) || null;
}