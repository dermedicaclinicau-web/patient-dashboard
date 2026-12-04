// What the logged-in staff member can see and do (from their login token, kept up to date with the server).
import { auth } from "./firebase-config.js";
import { signInWithCustomToken } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { callApi } from "./appointments.js";

export const PERM_KEYS = [
  "menu.patients", "menu.calendar", "calendar.billing","menu.forms", "menu.tasks",
  "patients.edit", "patients.merge", "clinical.view", "billing.view",
  "consult.record", "consult.delete", "send.patients",
  "tasks.run", "tasks.patient", "tasks.staff", "tasks.print", "tasks.history",
  "tasks.build", "forms.build", "flows.build", "data.upload", "marketing.manage",
  "ssp.create", "ssp.config",
  "menu.inventory", "inventory.view", "inventory.request", "inventory.receive", "inventory.order", "inventory.manage",
  "inventory.kit", "inventory.jt", "inventory.count", "menu.reports", "reports.patients",
  "dash.attention", "dash.appts", "dash.tasks", "dash.kit", "dash.records", "dash.usage", "dash.requests", "dash.stock", "dash.overview",
  "menu.scanner", "scanner.billing", "scanner.docket", "scanner.rx", "inventory.history", "records.move", "records.edit", "records.editOwn",
  "menu.prospects", "prospects.work", "prospects.manage",
  "social.plan", "social.approve", "rx.write",
  "scans.view", "scans.file", "scans.book", "scans.all",
  "recall.work", "recall.manage", "sms.send",
];

let admin = false;
let role = "";
let current = new Set();
let injector = false;
export const isInjector = () => injector;

export const isAdmin = () => admin;
export const can = (p) => admin || current.has(p);
// Changing the answers on a saved form: Admins, "any saved form", or "forms they saved" for their own
export const canEditRecord = (sub) => admin || current.has("records.edit")
  || (current.has("records.editOwn") && !!sub && sub.createdByUid === (auth.currentUser && auth.currentUser.uid));
// Body classes like "no-billing-view" let the CSS hide what someone can't use
export function setPerms(staff) {
  injector = !!(staff && staff.injector === true);
  role = String((staff && staff.role) || "");
  admin = /^admin$/i.test(role);
  current = new Set(Array.isArray(staff && staff.perms) ? staff.perms : []);
  PERM_KEYS.forEach((k) => document.body.classList.toggle(`no-${k.replace(/\./g, "-")}`, !can(k)));
}

const same = (list) => list.length === current.size && list.every((p) => current.has(p));

// Asks the server for this person's current access. If it changed, swaps in a fresh login token
// (so the Firestore rules see the change too). Returns { changed, role, perms }.
export async function refreshAccess() {
  const res = await callApi({ action: "staff", op: "me" });
  const perms = Array.isArray(res.perms) ? res.perms : [];
  const inj = res.injector === true;
  const changed = String(res.role || "") !== role || !same(perms) || inj !== injector;
  if (changed && res.token) await signInWithCustomToken(auth, res.token);
  return { changed, role: res.role || "", perms, injector: inj };
}

// A fresh login token with the person's current details (e.g. after changing their photo)
export async function refreshLoginToken() {
  const res = await callApi({ action: "staff", op: "me" });
  if (res.token) await signInWithCustomToken(auth, res.token);
}