// Inventory (#/inventory/<tab>): stock on the Shelf and in JT storage, products, suppliers and the activity log.
import {
  INV_CATEGORIES, LOCATIONS, qtyText, packText, boxText, batchName, batchText, WEEKDAYS, WRITEOFF_REASONS, ADD_REASONS, MOVE_TYPES, REQ_STATUS, PO_STATUS, catLabel, locLabel, plural, unitPlural,
  expiryState, fefo, reqNumber, myUid, awaitingApproval, suggestOrder, listProducts, saveProduct, listSuppliers, saveSupplier, listAllLots, listMoves,
  applyStock, listRequests, setRequestStatus, cancelRequest, getRequestSettings, saveRequestSettings,
  listPos, createPo, poTotals, itemOnPo, lineFromProduct, cleanPoLine,
  productSuppliers, supplierTerms, suppliesProduct, suggestOrderFor,
  listCounts, listInvestigations, dayKey, 
  isSharedProduct, listOpenContainers, openContainer, finishContainer, openState, expectedUses, FINISH_REASONS,
  setStartingStock, PO_EMAIL_TAGS, fillPoTemplate, poNumberBase, PO_ORDER_TAG_RE, setTracking, correctLot,
  listKits, listKitDays, recordManualSale, undoMove, recordPaperUse, isKitProduct, editWriteoff,
  recordPatientReturn, recordSupplierReturn, markReturnCredited, listReturns, RETURN_REASONS, RETURN_STATUS,
  rebuildPlan, applyRebuild, listCountsOn, getInvoiceSettings, saveInvoiceSettings,
  listBaseCounts, saveBaseCount, planFromBases, productLedger, suggestInvoiceLinks, invoiceNameKey,
  removeBaseCount, canUndoCorrection, undoCorrection, productSales, settlePendingSales, settleShortSales,
  settleInvoiceFixes, countFixPlan, fixCountDifference, closeCountLines, fillRequestFromJt, linkRequestItem, deleteRequest,
} from "./inventory-api.js";
import { getPlaces, savePlaces, orderedPlaces, placeName, placedQty, newPlaceId, PLACE_KINDS, MAIN_SHELF,
  getTopUpLevels, saveTopUpLevels, topUpPlan, topUpFlags, topUpPlace,
  isMachineProduct, machineLeft, machinePlan, machineAlert,
  PRODUCT_PHOTO_MAX, addProductPhoto, removeProductPhoto, moveProductPhoto, listMovesBetween, listUsageBetween } from "./inventory-api.js";
import { chooseVialDialog } from "./consumables-field.js";
import { searchPatients } from "./task-runner.js";
import { openSetKitDialog, openKitFromShelfDialog } from "./kit-admin.js";
import { renderInvestigations, mountInvestigation } from "./investigations.js";
import { mountPurchaseOrder } from "./purchase-order.js";
import { fetchStaffList } from "./task-types.js";
import { callApi } from "./appointments.js";
import { confirmDialog } from "./dialog.js";
import { can, isInjector } from "./perms.js";
import { showToast } from "./utils.js";
import { mountReceivePo, deliveryStatus } from "./receive-po.js";
import { listWaitingDockets } from "./scanner-api.js";
import { renderKits } from "./inventory-kits.js";
import { openKitDays, openKitBoard, findMissedRestocks, missedLeadsHtml, missedRestockDialog } from "./kit-days.js";
import { openKitTrace } from "./kit-trace.js";
import { openProductImport, exportProductsCsv } from "./inventory-import.js";
import { renderNotifications } from "./notifications.js";
import { renderServiceLinks } from "./service-links.js";
import { enableUiText } from "./ui-text.js";
import { openInvoiceLinks } from "./invoice-links.js";
import { renderBillingCheck } from "./billing-check.js";
import { renderDockets } from "./inventory-dockets.js";
import { mountSavedDocket } from "./scanner-docket.js";


const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const SEARCH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>';
const PENCIL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>';
// Tab icons: 24×24 outline, drawn in the tab's own colour
const TAB_ICONS = {
  stock: '<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><path d="M3.3 7 12 12l8.7-5"/><path d="M12 22V12"/>',
  kits: '<rect x="2" y="6" width="20" height="14" rx="2"/><path d="M16 6V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2"/><path d="M12 10v6"/><path d="M9 13h6"/>',
  investigations: '<path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><circle cx="11.5" cy="11.5" r="3"/><path d="m16 16-2.4-2.4"/>',
  billing: '<path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z"/><path d="M8 8h8"/><path d="M8 12h8"/><path d="M8 16h5"/>',
  requests: '<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M12 11h4"/><path d="M12 16h4"/><path d="M8 11h.01"/><path d="M8 16h.01"/>',
  receive: '<path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2"/><path d="M15 18H9"/><path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.62l-3.48-4.35A1 1 0 0 0 17.52 8H14"/><circle cx="17" cy="18" r="2"/><circle cx="7" cy="18" r="2"/>',
  orders: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M8 13h8"/><path d="M8 17h8"/><path d="M8 9h2"/>',
  products: '<path d="M12.59 2.59A2 2 0 0 0 11.17 2H4a2 2 0 0 0-2 2v7.17a2 2 0 0 0 .59 1.42l8.7 8.7a2.43 2.43 0 0 0 3.42 0l6.58-6.58a2.43 2.43 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r="1"/>',
  services: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  suppliers: '<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M9 22v-4h6v4"/><path d="M8 6h.01"/><path d="M12 6h.01"/><path d="M16 6h.01"/><path d="M8 10h.01"/><path d="M12 10h.01"/><path d="M16 10h.01"/><path d="M8 14h.01"/><path d="M12 14h.01"/><path d="M16 14h.01"/>',
  activity: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
  notifications: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
};
TAB_ICONS.dockets = '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="m9 15 2 2 4-4"/>';
TAB_ICONS.places = '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0z"/><circle cx="12" cy="10" r="3"/>';
TAB_ICONS.topups = '<path d="M3 21h18"/><path d="M6 21V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17"/><path d="M12 15V8"/><path d="m9 11 3-3 3 3"/>';
TAB_ICONS.roomuse = '<path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="1"/><path d="m9 14 2 2 4-4"/>';
// Inventory → Places: one icon per kind of place
const PL_SVG = {
  room: '<path d="M3 21h18"/><path d="M6 21V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17"/><path d="M14 12h.01"/>',
  machine: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8"/><path d="M12 16v4"/><path d="M7 8h4"/>',
  facility: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M9 21v-5h6v5"/><path d="M9 8h6"/>',
  retail: '<path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><path d="M3 6h18"/><path d="M16 10a4 4 0 0 1-8 0"/>',
};
// Place names for Activity (filled in when Inventory loads)
let PLACE_NAMES = new Map();
const tabIcon = (k) => (TAB_ICONS[k]
  ? `<svg class="inv-tab-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${TAB_ICONS[k]}</svg>`
  : "");
const TABS = [["stock", "Stock"], ["topups", "Room top-ups"], ["roomuse", "Room usage"], ["kits", "Kits"], ["investigations", "Investigations"], ["billing", "Billing check"], ["requests", "Requests"],
  ["receive", "Pending delivery"], ["dockets", "Dockets"], ["orders", "Purchase orders"], ["products", "Products"], ["places", "Places"], ["services", "Service links"],
  ["suppliers", "Suppliers"], ["activity", "Activity"], ["notifications", "Notifications"]];
const niceDate = (key) => {
const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key || "");
  return m ? new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "";
};
const when = (d) => (d ? d.toLocaleString("en-AU", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : "");
// "today", "10 Nov", or "10 Nov 2025" for another year
const countDay = (key) => {
  if (key === dayKey()) return "today";
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key || "");
  if (!m) return "";
  return new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString("en-AU",
    +m[1] === new Date().getFullYear() ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" });
};
const money = (n) => (n === null || n === undefined ? "" : `$${Number(n).toFixed(2)}`);
const fmtN = (n) => String(+Number(n || 0).toFixed(2));
const errText = (err, fallback) => (err && err.code === "permission-denied"
  ? "You don't have access to do this. Ask an Admin to check your Inventory access in Staff."
  : err && err.message && !err.code ? err.message : fallback);
// items: [value, label] or [value, label, count] (the count shows as a small badge)
const seg = (name, items, cur) => `<div class="fe-seg">${items.map(([v, l, n]) =>
  `<label class="fe-seg-btn"><input type="radio" name="${name}" value="${v}"${v === cur ? " checked" : ""} /><span>${esc(l)}${
    n === undefined ? "" : `<em class="seg-n${n ? "" : " is-zero"}">${n}</em>`}</span></label>`).join("")}</div>`;
const lowAt = (p, loc) => p.reorder[loc] !== null && p.reorder[loc] !== undefined && p.stock[loc] <= p.reorder[loc];

// Requests: "today 11:11 am", "yesterday 5:24 pm", or the date
const whenShort = (d) => {
  if (!d) return "";
  const t = d.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" });
  if (dayKey(d) === dayKey()) return `today ${t}`;
  if (dayKey(d) === dayKey(new Date(Date.now() - 864e5))) return `yesterday ${t}`;
  return when(d);
};
const REQ_WAIT_DAYS = 2;   // amber "waiting" tag from this many days
// Requests: action buttons with an icon, a label and a tooltip
const rqIc = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const RQ_IC = {
  po: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M8 13h8"/><path d="M8 17h5"/>',
  jt: '<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><path d="M3.3 7 12 12l8.7-5"/>',
  ordered: '<path d="M20 6 9 17l-5-5"/>',
  decline: '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>',
  email: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 5L2 7"/>',
  cancel: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
  del: '<path d="M3 6h18"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>',
};
const rqBtn = (attrs, icon, label, tip, cls = "") =>
  `<button type="button" class="lh-btn rq2-btn${cls}" ${attrs} title="${esc(tip)}">${rqIc(RQ_IC[icon])}<span>${label}</span></button>`;
const REQ_CSS = `
.rq2-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin:0 0 14px}
.rq2-stat.is-appr{background:#f5f3ff;border-color:#ddd6fe}.rq2-stat.is-appr span,.rq2-stat.is-appr b{color:#6d28d9}
.rq2-wait{margin:10px 0 0}
.rq2-stat{display:block;width:100%;padding:10px 14px;border-radius:12px;background:#f8fafc;border:1px solid #e5e7eb;
  font:inherit;text-align:left;cursor:pointer;transition:border-color .12s,box-shadow .12s}
.rq2-stat:hover{border-color:#94a3b8}
.rq2-stat:focus-visible{outline:2px solid #0f766e;outline-offset:2px}
.rq2-stat.is-on{border-color:#0f766e;box-shadow:0 0 0 2px #0f766e}
.rq2-quick{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:0 0 10px;font-size:13px;color:#475569}
.rq2-stat span{display:block;font-size:12.5px;color:#64748b}
.rq2-stat b{font-size:22px;font-weight:700;color:#0f172a}
.rq2-stat.is-bad{background:#fef2f2;border-color:#fecaca}.rq2-stat.is-bad span,.rq2-stat.is-bad b{color:#b91c1c}
.rq2-stat.is-warn{background:#fffbeb;border-color:#fde68a}.rq2-stat.is-warn span,.rq2-stat.is-warn b{color:#92400e}
.rq2-list{border:1px solid #e5e7eb;border-radius:14px;background:#fff;overflow:visible}
.rq2-bar{display:flex;align-items:center;gap:10px;padding:8px 14px;background:#f8fafc;border-bottom:1px solid #e5e7eb;border-radius:14px 14px 0 0;font-size:13px}
.rq2-row{border-bottom:1px solid #eef0f3}
.rq2-row:last-child{border-bottom:0}
.rq2-row.is-urgent{box-shadow:inset 3px 0 0 #dc2626}
.rq2-row.is-open{background:#fcfcfd}
.rq2-row.is-picked{background:#f0fdfa}
.rq2-head{display:flex;align-items:center;gap:12px;padding:11px 14px;cursor:pointer}
.rq2-head:hover{background:#f8fafc}
.rq2-head:focus-visible{outline:2px solid #0f766e;outline-offset:-2px}
.rq2-pick{width:18px;height:18px;flex:none}
.rq2-main{flex:1;min-width:0}
.rq2-top{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px}
.rq2-top strong{font-size:14.5px}
.rq2-top small{font-size:12px}
.rq2-sum{margin-top:2px;font-size:13px;color:#475569;display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.rq2-tag{display:inline-block;padding:1px 8px;border-radius:999px;background:#f1f5f9;color:#475569;font-size:11.5px}
.rq2-tag.is-purple{background:#ede9fe;color:#5b21b6}
.rq2-tag.is-info{background:#dbeafe;color:#1d4ed8}
.rq2-tag.is-green{background:#dcfce7;color:#166534}
.rq2-tag.is-amber{background:#fef3c7;color:#92400e}
.rq2-addp{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:6px}
.rq2-stat.is-good{background:#f0fdfa;border-color:#99f6e4}.rq2-stat.is-good span,.rq2-stat.is-good b{color:#0f766e}
.rq2-chev{color:#94a3b8;font-size:14px}
.rq2-body{padding:0 14px 14px 44px}
.rq2-table th,.rq2-table td{text-align:left}
.rq2-stock{display:inline-block;min-width:22px;padding:1px 7px;border-radius:999px;text-align:center;font-size:12px;background:#f1f5f9;color:#334155}
.rq2-stock.is-low{background:#fef3c7;color:#92400e}
.rq2-stock.is-out{background:#fee2e2;color:#b91c1c}
.rq2-acts{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:10px}
.rq2-acts .inv-pd-more{right:0;left:auto}
.rq2-btn{display:inline-flex;align-items:center;gap:6px}
.rq2-btn svg{width:15px;height:15px;flex:none}
.rq2-btn.is-danger{color:#b91c1c;border-color:#fecaca}
.rq2-btn.is-danger:hover{background:#fef2f2}
.rq2-sep{width:1px;align-self:stretch;min-height:24px;background:#e5e7eb;margin:0 2px}
.lh-btn.rq2-solid-danger{background:#b91c1c;border-color:#b91c1c;color:#fff}
.lh-btn.rq2-solid-danger:hover{background:#991b1b}
@media (max-width:640px){.rq2-sep{display:none}}
.pow-dlg{width:min(760px,96vw)}
.pow-steps{display:flex;gap:6px;list-style:none;margin:0 0 16px;padding:0}
.pow-steps li{flex:1;display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:10px;background:#f1f5f9;color:#64748b;font-size:13px}
.pow-steps b{display:grid;place-items:center;width:24px;height:24px;border-radius:50%;background:#fff;color:#64748b;font-size:12px;flex:none}
.pow-steps li.is-on{background:#f0fdfa;color:#0f766e;font-weight:600;box-shadow:inset 0 0 0 1.5px #0f766e}
.pow-steps li.is-on b{background:#0f766e;color:#fff}
.pow-steps li.is-done{color:#0f766e}
.pow-steps li.is-done b{background:#ccfbf1;color:#0f766e}
.pow-lead{margin:0 0 10px;color:#334155;font-size:14px}
.pow-list{display:flex;flex-direction:column;gap:8px}
.pow-item{display:flex;align-items:center;gap:12px;padding:10px 12px;border:1px solid #e5e7eb;border-radius:12px;background:#fff}
.pow-item.is-sug{background:#f8fafc;border-style:dashed}
.pow-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.pow-main small{color:#64748b}
.pow-who{display:flex;flex-wrap:wrap;gap:6px;margin-top:4px}
.pow-chip{border:1px solid #cbd5e1;background:#fff;border-radius:999px;padding:2px 10px;font:inherit;font-size:12px;cursor:pointer;color:#475569}
.pow-chip.is-on{border-color:#0f766e;background:#f0fdfa;color:#0f766e;font-weight:600}
.pow-note{color:#92400e !important}
.pow-sec{margin-top:16px}
.pow-sec h4{margin:0 0 2px;font-size:14px}
.pow-sec > p{margin:0 0 8px}
.pow-sup{min-width:240px}
.pow-card{border:1px solid #e5e7eb;border-radius:12px;padding:12px 14px;margin-bottom:10px;background:#fff}
.pow-card-h{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px;margin-bottom:4px}
.pow-card-h small{color:#64748b}
.pow-row{display:flex;align-items:center;gap:12px;padding:8px 0;border-top:1px solid #f1f5f9}
.pow-qty{display:flex;align-items:center;gap:6px;font-size:13px;color:#475569}
.pow-qty .inv-num{width:80px}
.pow-total{margin-top:6px;text-align:right;font-weight:600;color:#0f172a}
.pow-done{display:flex;flex-direction:column;gap:8px}
@media (max-width:640px){.pow-steps span{display:none}.pow-item{flex-wrap:wrap}.pow-sup{min-width:0;width:100%}}
@media (max-width:800px){.rq2-stats{grid-template-columns:repeat(2,minmax(0,1fr))}.rq2-body{padding-left:14px}}
`;

// Kits tab: the Stock now strip above the injectors
const KST_CSS = `
.kst{margin:0 0 14px;padding:14px 16px;border:1px solid #e5e7eb;border-radius:16px;background:#fff}
.kst-h{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:10px}
.kst-h strong{display:block;font-size:15px}
.kst-h small{font-size:12.5px;color:#64748b}
.kst-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px}
.kst-card{padding:10px 14px;border:1px solid #eef0f3;border-radius:12px;background:#f8fafc}
.kst-card > span,.kst-card small{display:block;font-size:12px;color:#64748b}
.kst-card b{display:block;margin:2px 0;font-size:20px;color:#0f172a}
.kst-card.is-ok{background:#f0fdf4;border-color:#bbf7d0}
.kst-card.is-warn{background:#fffbeb;border-color:#fde68a}
.kst-flag{font-weight:600}
.kst-card.is-ok .kst-flag{color:#166534}
.kst-card.is-warn .kst-flag{color:#92400e}
.kst-card .inv-pd-fix{margin-top:8px}
.kst-acts{display:inline-flex;gap:8px;flex:none}`;
function injectKitStockCss() {
  if (document.getElementById("inv-kst-css")) return;
  const s = document.createElement("style");
  s.id = "inv-kst-css";
  s.textContent = KST_CSS;
  document.head.appendChild(s);
}

function injectReqCss() {
  if (document.getElementById("inv-req-css")) return;
  const s = document.createElement("style");
  s.id = "inv-req-css";
  s.textContent = REQ_CSS;
  document.head.appendChild(s);
}

// Who is using Inventory, for admin-editable wording in its windows
let uiStaff = null;
const isAdminStaff = (s) => /^admin$/i.test(String((s && s.role) || ""));

// editWording: show "✎ Edit wording" to Admins in this window. Edited wording is shown to everyone everywhere.
function openDialog(cls, html, { editWording = false } = {}) {
  const dlg = document.createElement("dialog");
  dlg.className = `lh-dialog ${cls}`;
  dlg.innerHTML = html;
  document.body.appendChild(dlg);
  dlg.addEventListener("close", () => dlg.remove());
  dlg.showModal();
  enableUiText(dlg, { scope: "inv", admin: editWording && isAdminStaff(uiStaff), staff: uiStaff });
  return dlg;
}

// When it happened: a move dated another day (a backdated write-off, a paper record, a late invoice) shows that day,
// with when it was entered underneath
function moveWhen(m) {
  const eff = /^\d{4}-\d{2}-\d{2}$/.test(m.effectiveDate || "") ? m.effectiveDate : "";
  if (!eff || (m.at && dayKey(m.at) === eff)) return esc(when(m.at));
  return `<span title="Entered ${esc(when(m.at))}">${esc(niceDate(eff))}</span>`;
}
// Dates saved in notes ("Written off 2026-11-02") shown as "2 Nov 2026"
const niceNote = (t) => String(t || "").replace(/\b\d{4}-\d{2}-\d{2}\b/g, (k) => niceDate(k) || k);

function linesText(m, label = "Batch") {
  return (m.lines || []).map((l) => `${l.place ? PLACE_NAMES.get(l.place) || "Another place" : locLabel(l.loc)} ${l.delta > 0 ? "+" : "−"}${Math.abs(l.delta)}${
    l.batch ? ` (${label} ${l.batch})` : ""}`).join(" · ");
}
// acts: Edit, Undo and "Used on a patient…" on write-offs; Undo on paper records and hand corrections (Manage inventory).
// An edited write-off shows once, as it is now: the entries behind the edit are left out.
function movesHtml(moves, showProduct = true, labelOf = () => "Batch", acts = false) {
  const list = moves.filter((m) => !m.replaced && !(m.type === "undo" && m.undoKind === "edit"));
  if (!list.length) return '<p class="tb-none">No stock changes yet.</p>';
  const undoable = (m) => !!m.id && !m.undone && (m.type === "writeoff" || m.type === "room-use"
    || (m.type === "use" && m.paper === true) || canUndoCorrection(m));
  return `<ul class="inv-moves">${list.map((m) => {
    const detail = [linesText(m, labelOf(m.productId)), m.reason, m.note && niceNote(m.note)].filter(Boolean).join(" · ");
    const edited = m.replaces ? ` <span class="inv-flag is-info" title="${esc(`Edited by ${m.editedBy || m.by || "someone"}${
      m.editedAt ? `, ${when(new Date(m.editedAt))}` : ""}`)}">Edited</span>` : "";
    return `
    <li${m.undone ? ' class="is-undone"' : ""}>
      <span class="inv-m-when">${moveWhen(m)}</span>
      <span class="inv-m-main"><strong>${esc(MOVE_TYPES[m.type] || m.type)}</strong>${m.undone ? ' <span class="inv-flag">Undone</span>' : ""}${edited}${
        showProduct ? ` · ${esc(m.productName || "")}` : ""}
        <small>${esc(detail)}${m.photo && m.photo.url
          ? ` · <a class="rc-link" href="${esc(m.photo.url)}" target="_blank" rel="noopener">Photo</a>` : ""}</small>
        ${acts && undoable(m) ? `<span class="inv-m-acts">
          ${m.type === "writeoff" ? `<button type="button" class="lh-btn is-quiet" data-editmove="${esc(m.id)}">Edit</button>` : ""}
          <button type="button" class="lh-btn is-quiet" data-undo="${esc(m.id)}">Undo</button>
          ${m.type === "writeoff" ? `<button type="button" class="lh-btn is-quiet" data-touse="${esc(m.id)}">Used on a patient…</button>` : ""}</span>` : ""}</span>
      <span class="inv-m-by">${esc(m.writtenOffBy || m.by || "")}</span>
    </li>`;
  }).join("")}</ul>`;
}

// Used on a patient, recorded on paper. from: a write-off to turn into this instead.
function paperUseDialogFor(p, lots, staff, from = null, prefill = null) {
      const today = dayKey();
      const unit = p.stockUnit;
      const avail = lots.filter((l) => l.qty > 0);
      // A write-off's note often says when and who: "Usage: 22/10 Dianne Anderson"
      let guessDate = today, guessName = "";
      if (prefill && /^\d{4}-\d{2}-\d{2}$/.test(prefill.date || "") && prefill.date <= today) guessDate = prefill.date;
      if (from && /^\d{4}-\d{2}-\d{2}$/.test(from.effectiveDate || "") && from.effectiveDate <= today) guessDate = from.effectiveDate;
      if (from) {
        const t = String(from.note || "").replace(/Written off \d{4}-\d{2}-\d{2}\s*·?\s*/i, "");
        const dm = /(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/.exec(t);
        if (dm) {
          const y = dm[3] ? (dm[3].length === 2 ? 2000 + +dm[3] : +dm[3]) : new Date().getFullYear();
          let k = `${y}-${String(+dm[2]).padStart(2, "0")}-${String(+dm[1]).padStart(2, "0")}`;
          if (!dm[3] && k > today) k = `${y - 1}${k.slice(4)}`;
          if (/^\d{4}-\d{2}-\d{2}$/.test(k) && k <= today && niceDate(k)) guessDate = k;
        }
        guessName = t.replace(/\d{1,2}\/\d{1,2}(?:\/\d{2,4})?/g, " ").replace(/\b(usage|used|use|on|for)\b:?/gi, " ")
          .replace(/[·:,]/g, " ").replace(/\s+/g, " ").trim();
      }
      const whereHtml = from
        ? `<p class="inv-hint">From the write-off on ${esc(when(from.at))}: ${esc(linesText(from, batchName(p)))}. It's already off stock,
            so stock doesn't change: the write-off is undone and it becomes this patient's usage instead.</p>`
        : p.tracked
          ? (avail.length ? `<label class="lh-field"><span class="lh-label">Which one</span><select class="fb-select" name="lot">${avail.map((l, i) =>
              `<option value="${i}">${esc(`${l.place ? PLACE_NAMES.get(l.place) || "Another place" : locLabel(l.loc)} · ${batchText(p, l.batch)} · Exp ${niceDate(l.expiry)} · ${plural(l.qty, unit)}`)}</option>`).join("")}</select></label>`
            : '<p class="tb-none">There is no stock to take it from.</p>')
          : `<div class="lh-field"><span class="lh-label">Taken from</span>${seg("loc", LOCATIONS.map((l) => [l.key, `${l.label} (${p.stock[l.key]})`]),
              p.stock.shelf > 0 ? "shelf" : "jt")}</div>`;
      const canSave = !!from || !p.tracked || avail.length > 0;

      return new Promise((resolve) => {
        let saved = false, found = [], timer = null, seq = 0;
        let chosen = prefill && prefill.patientId ? { id: prefill.patientId, name: prefill.patientName || "Patient", dob: "", pttId: "" } : null;
        const d2 = openDialog("inv-dlg", `
          <form class="lh-form" novalidate>
            <div class="lh-dialog-head"><h3>Used on a patient: ${esc(p.name)}</h3>
              <p>For a treatment recorded on paper (or a form outside the portal). It's saved to the patient's usage on the day it was
                used, so it counts as usage, not waste, and opening counts done since are corrected.</p></div>
            <label class="lh-field" data-role="find"><span class="lh-label">Patient</span>
              <input type="search" name="q" placeholder="Search by name" autocomplete="off" value="${esc(guessName)}" /></label>
            <div class="ef-test-hits" data-role="hits"></div>
            <div data-role="pick"></div>
            <div class="inv-two">
              <label class="lh-field"><span class="lh-label">Date used</span>
                <input type="date" name="date" value="${guessDate}" max="${today}" /></label>
              ${from ? "" : `<label class="lh-field"><span class="lh-label">How many</span>
                <div class="fe-num"><input class="fe-input" name="qty" type="number" min="1" max="99" step="1" value="1" inputmode="numeric" />
                  <span>${esc(unitPlural(unit))}</span></div></label>`}
            </div>
            ${whereHtml}
            ${p.doseUnit ? `<label class="lh-field"><span class="lh-label">Amount given (${esc(p.doseUnit)}), optional</span>
              <input name="dose" type="number" min="0" step="any" inputmode="decimal" placeholder="e.g. ${esc(fmtN(p.dosePer || 1))}" /></label>` : ""}
            <label class="lh-field"><span class="lh-label">Note (optional)</span>
              <input name="note" maxlength="300" placeholder="e.g. Paper consent and treatment record, Dr Teh" /></label>
            <p class="lh-error" role="alert" hidden></p>
            <div class="lh-actions">
              <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
              ${canSave ? `<button type="submit" class="lh-btn is-primary">${from ? "Move to their record" : "Record it"}</button>` : ""}
            </div>
          </form>`);
        const form = d2.querySelector("form");
        const f = form.elements;
        const err = d2.querySelector(".lh-error");
        const hits = d2.querySelector('[data-role="hits"]');
        const pick = d2.querySelector('[data-role="pick"]');
        const findBox = d2.querySelector('[data-role="find"]');

        const showPick = () => {
          pick.innerHTML = chosen ? `<div class="ef-chosen"><span><strong>${esc(chosen.name)}</strong><br>
            <small class="muted">${esc([chosen.dob && `DOB ${chosen.dob}`, chosen.pttId && `ID ${chosen.pttId}`].filter(Boolean).join(" · "))}</small></span>
            <button type="button" class="lh-btn is-quiet" data-act="unpick">Change</button></div>` : "";
          findBox.hidden = !!chosen;
          if (chosen) hits.innerHTML = "";
        };
        const search = () => {
          clearTimeout(timer);
          const q = f.q.value;
          if (q.trim().length < 2) { hits.innerHTML = ""; return; }
          const my = ++seq;
          timer = setTimeout(async () => {
            try { found = await searchPatients(q); } catch (ex) { console.warn(ex); found = []; }
            if (my !== seq || !d2.open) return;
            hits.innerHTML = found.length ? found.map((x, i) => `<button type="button" class="ef-hit" data-hit="${i}">
              <strong>${esc(x.name)}</strong><small>${esc([x.dob && `DOB ${x.dob}`, x.email].filter(Boolean).join(" · "))}</small></button>`).join("")
              : '<p class="tb-none">No patients found. Try their last name.</p>';
          }, 250);
        };
        f.q.addEventListener("input", search);
        if (guessName) search();
        if (chosen) showPick();
        if (prefill && prefill.formName && !f.note.value) f.note.value = `Products for: ${prefill.formName}`;

        d2.addEventListener("click", (e) => {
          if (e.target.closest('[data-act="cancel"]')) { d2.close(); return; }
          if (e.target.closest('[data-act="unpick"]')) { chosen = null; showPick(); f.q.focus(); return; }
          const h = e.target.closest("[data-hit]");
          if (h) { chosen = found[Number(h.dataset.hit)] || null; showPick(); }
        });

        form.addEventListener("submit", async (e) => {
          e.preventDefault();
          err.hidden = true;
          if (!chosen) { err.textContent = "Choose the patient."; err.hidden = false; return; }
          if (!f.date.value || f.date.value > today) { err.textContent = "Choose the date it was used. It can't be in the future."; err.hidden = false; return; }
          const lot = !from && p.tracked ? avail[Number(f.lot.value)] : null;
          const btn = form.querySelector('[type="submit"]');
          btn.disabled = true;
          btn.textContent = "Saving…";
          try {
            const r = await recordPaperUse(p, {
              patientId: chosen.id, patientName: chosen.name, date: f.date.value,
              loc: lot ? lot.loc : (f.loc ? f.loc.value : "shelf"), place: lot ? lot.place || "" : "",
              batch: lot ? lot.batch : "", expiry: lot ? lot.expiry : "",
              qty: f.qty ? f.qty.value : 1, dose: f.dose ? f.dose.value : "", note: f.note.value, fromMove: from,
              submissionId: prefill ? prefill.submissionId || "" : "", formName: prefill ? prefill.formName || "" : "",
            }, staff);
            saved = true;
            d2.close();
            const bd = r.backdated || {};
            showToast([
              `Recorded on ${chosen.name}'s usage for ${niceDate(f.date.value)}${from ? ", and the write-off undone" : ""}.`,
              bd.lines ? `${bd.lines} count line${bd.lines === 1 ? "" : "s"} corrected${bd.closed ? `, ${bd.closed} investigation${bd.closed === 1 ? "" : "s"} closed` : ""}.` : "",
              bd.skipped && bd.skipped.length ? `Already accepted, so not changed: ${bd.skipped.join(", ")}.` : "",
            ].filter(Boolean).join(" "));
          } catch (ex) {
            console.error("Paper use failed:", ex);
            err.textContent = errText(ex, "Couldn't save. Try again.");
            err.hidden = false;
            btn.disabled = false;
            btn.textContent = from ? "Move to their record" : "Record it";
          }
        });
        d2.addEventListener("close", () => { clearTimeout(timer); resolve(saved); });
        f.q.focus();
      });
    }

// Reporting → Treatment check: "Record <product>" on a visit whose record has no product. Opens Used on a patient, pre-filled.
export async function openPaperUse({ productId, patientId, patientName, date, submissionId = "", formName = "", staff = null }) {
  const [products, lots] = await Promise.all([listProducts(), listAllLots()]);
  const p = products.find((x) => x.id === productId);
  if (!p) throw new Error("That product isn't on the product list any more.");
  if (isKitProduct(p) || isSharedProduct(p) || isMachineProduct(p)) throw new Error(`${p.name} is used from a kit, an opened container or a machine, so it's recorded there, not here.`);
  uiStaff = staff;
  return paperUseDialogFor(p, lots.filter((l) => l.productId === p.id).sort(fefo), staff, null,
    { patientId, patientName, date, submissionId, formName });
}

// Inventory tabs ticked for this person (Staff → Edit → Access → Inventory tabs). Asked once per page load.
// null = no limit. If the request fails, every tab their access allows is shown: ticks only hide tabs.
// Inventory tabs ticked for this person (Staff → Edit → Access → Inventory tabs). Asked once per page load, per person
// (another login on this browser asks again). null = no limit. If the request fails, every tab their access allows is
// shown (ticks only hide tabs), and the next visit asks again.
let invTabsAsk = null;
function invTabsPicked() {
  const uid = myUid() || "";
  if (!invTabsAsk || invTabsAsk.uid !== uid) {
    const ask = callApi({ action: "staff", op: "invTabs" })
      .then((r) => {
        if (!r || r.all || !Array.isArray(r.tabs)) return null;
        const known = r.tabs.filter((k) => TABS.some(([t]) => t === k));
        return known.length ? known : null;
      })
      .catch((err) => {
        console.warn("Inventory tabs not loaded:", err);
        if (invTabsAsk && invTabsAsk.ask === ask) invTabsAsk = null;
        return null;
      });
    invTabsAsk = { uid, ask };
  }
  return invTabsAsk.ask;
}
export async function mountInventory(container, { param = "", staff = null } = {}) {
  uiStaff = staff;
  const parts = String(param || "").split("/");
  if (parts[0] === "plans") { location.replace("#/settings/plans"); return; } // moved to System configuration

  // Who can see what. Every tab follows the permission behind it.
  const canManage = can("inventory.manage");
  const canMove = canManage || can("inventory.order");
  const canReceive = canMove || can("inventory.receive");
  const canView = canMove || can("inventory.view") || can("inventory.count");   // actions inside windows (unchanged)
  // The stock tabs follow "See stock, products, suppliers and activity". Doing the opening count alone doesn't open them.
  const canSee = canMove || can("inventory.view");
  const canPlaceMove = canMove || can("inventory.count");   // e.g. Reception topping up rooms
  const canRequest = can("inventory.request");
  const canKit = isInjector();
  const canJt = can("inventory.jt");
  const showKits = canKit || canJt || canManage;
  // Investigations and Billing check: the ordering team, or people who can see stock and count or review it
  const showInv = canMove || (can("inventory.view") && (can("menu.reports") || can("inventory.count")));
  const TAB_OK = {
    stock: canSee, kits: showKits, investigations: showInv, billing: showInv,
    // Requests and Dockets: the ordering team, or people who can see stock.
    // Someone who only receives gets Pending delivery, which shows the scanned dockets beside each order.
    requests: canMove || (canRequest && canSee), receive: canReceive,
    orders: canMove, dockets: canSee, products: canSee, places: canSee,
    topups: canMove || (canPlaceMove && canSee), roomuse: canSee, services: canManage, suppliers: canSee,
    activity: canSee, notifications: canManage,
  };

  const noAccess = () => {
    container.innerHTML = '<section class="page wide"><div class="state"><strong>No access</strong>Ask an Admin to give you Inventory access in Staff.</div></section>';
  };

  if (parts[0] === "po" && parts[1]) { mountPurchaseOrder(container, { id: parts[1], staff }); return; }
  if (parts[0] === "docket" && parts[1]) {   // a saved docket, to choose its order and receive it
    if (!canReceive) { noAccess(); return; }
    mountSavedDocket(container, { id: decodeURIComponent(parts[1]), staff });
    return;
  }
  if (parts[0] === "investigations" && parts[1]) { mountInvestigation(container, { id: decodeURIComponent(parts[1]), staff }); return; }
  if (parts[0] === "receive" && parts[1]) {          // receiving one purchase order: its own page
    if (!canReceive) { noAccess(); return; }
    const page = document.createElement("section");
    page.className = "page wide";
    container.replaceChildren(page);
    mountReceivePo(page, decodeURIComponent(parts[1]), staff);
    return;
  }
  // The ticks are asked for before the tabs are drawn
  const holder = document.createElement("section");
  holder.className = "page wide";
  holder.innerHTML = '<div class="skeleton" style="height:320px;border-radius:14px"></div>';
  container.replaceChildren(holder);
  const picked = await invTabsPicked();
  if (!holder.isConnected) return;   // they went to another page while waiting
  // Ticked tabs (Staff → Access → Inventory tabs) show on their own, whatever access they usually need.
  // None ticked: every tab their access opens. Admins see every tab. What they can do inside a tab still follows their access.
  const tabOn = (k) => (picked && !isAdminStaff(staff) ? picked.includes(k) : !!TAB_OK[k]);
  const tabs = TABS.filter(([k]) => tabOn(k));
  if (!tabs.length) {
    if (!picked) { noAccess(); return; }
    container.innerHTML = '<section class="page wide"><div class="state"><strong>No Inventory tabs</strong>None of the Inventory tabs ticked for you are open with your access. Ask an Admin to check Staff → Edit → Access.</div></section>';
    return;
  }
  const first = parts[0];
  if (first && !tabs.some(([k]) => k === first)) { location.replace(`#/inventory/${tabs[0][0]}`); return; }
  // Someone who only receives lands on Pending delivery (when that tab is shown to them)
  const tab = first || (!canSee && tabOn("receive") ? "receive" : tabs[0][0]);
  const sub = canSee ? "Stock on the Shelf and in JT storage, products and suppliers." : "Order requests and deliveries.";

  const root = document.createElement("section");
  root.className = "page wide";
  root.innerHTML = `
    <div class="fb-head">
      <div><h2>Inventory</h2><p class="muted">${sub}</p></div>
      ${(tabOn("receive") && tab !== "receive") || canManage ? `<div class="fb-head-actions">
        ${tabOn("receive") && tab !== "receive" ? '<a class="btn-ghost inv-head-link" href="#/inventory/receive" title="Click here to check delivery and match delivery docket.">Pending delivery</a>' : ""}
        ${canManage ? `<button type="button" class="btn-ghost" data-act="new-supplier">+ New supplier</button>
        <button type="button" class="btn-primary" data-act="new-product">+ New product</button>` : ""}
      </div>` : ""}
    </div>
    <nav class="pt-tabs inv-tabs" aria-label="Inventory">${tabs.map(([k, l]) =>
        `<a href="#/inventory/${k}"${k === tab ? ' class="active" aria-current="page"' : ""}${
          k === "receive" ? ' title="Click here to check delivery and match delivery docket."' : ""}>${tabIcon(k)}<span>${l}</span>${
        k === "requests" ? ' <em class="inv-tabcount" data-role="reqcount" hidden></em>' : ""}${
        k === "investigations" ? ' <em class="inv-tabcount" data-role="ivxcount" hidden></em>' : ""}${
        k === "topups" ? ' <em class="inv-tabcount" data-role="tucount" hidden></em>' : ""}</a>`).join("")}</nav>
    <div data-role="body"><div class="skeleton" style="height:320px;border-radius:14px"></div></div>`;

  container.replaceChildren(root);
  const body = root.querySelector('[data-role="body"]');

  const st = {
    products: [], suppliers: [], lots: [], requests: [], q: "", cat: "", view: "all", flagged: false, showInactive: false,
    reqFilter: "open", reqView: "list", pos: [], poFilter: "sent", lineSup: {},
    reqOpen: null, reqSel: new Set(),   // Requests: which are opened up, and which are ticked
    reqQuick: "",                       // Requests: a summary card used as a filter ("", approval, urgent, waiting, jt)
    reqCfg: { notifyIds: [], urgentOnly: false, approverId: "", approverName: "" },   // who approves order requests
    sel: new Set(), pq: "", pcat: "", psup: "",  pcount: "",
    pquick: "", pfold: new Set(),   // Products: the quick filter chip, and the category groups folded away
    kitNow: null, kq: "", kf: "",   // Kits: everyone's kits as loaded, the name search, and the filter chip
    counts: [], invs: [], lastCounts: new Map(), open: [], bases: new Map(),
    quick: false, qv: new Map(),   // Stock → Update digital count: on/off, and what's been typed ("productId|loc" → "12")
    dockets: null,   // Purchase orders: scanned dockets not yet received (loaded when the tab opens)
    poq: "", posup: "", poper: "all",   // Purchase orders: search, supplier and when it was ordered
    places: [], placesDraft: null,   // Inventory → Places: saved, and being changed
    levels: {}, flags: [],           // Room top-ups: each product's level per place, and rooms found empty on treatment records
    ru: { range: 7, place: "", who: "", dbl: false, data: null },   // Room usage: days shown, filters, and what was loaded
  };
  const supplierOf = (id) => st.suppliers.find((s) => s.id === id) || null;
  // "Merz Aesthetics / Medical Supplies Co" (main first)
  const suppliersText = (p) => productSuppliers(p).map((t) => (supplierOf(t.supplierId) || {}).name).filter(Boolean).join(" / ");
  const lotsOf = (pid) => st.lots.filter((l) => l.productId === pid).sort(fefo);
  const labelOf = (pid) => batchName(st.products.find((p) => p.id === pid));
  // A batch's place: a room or machine, otherwise the Shelf or JT storage
  const lotWhere = (l) => (l.loc === "shelf" && l.place ? placeName(st.places, l.place) : locLabel(l.loc));
  // An untracked product's Main shelf: the Shelf total less what's in rooms and machines
  const mainQty = (p) => Math.max(0, p.stock.shelf - placedQty(st.lots, p.id));
  function flags(p) {
    const out = [];
    if (st.invs.some((v) => v.productId === p.id)) out.push(["bad", "Investigating"]);
    if (lowAt(p, "shelf")) out.push(["warn", "Low on Shelf"]);
    if (lowAt(p, "jt")) out.push(["warn", "Low in JT storage"]);
    const ex = lotsOf(p.id).map((l) => expiryState(l.expiry));
    if (ex.includes("expired")) out.push(["bad", "Expired stock"]);
    else if (ex.includes("soon")) out.push(["warn", "Expires soon"]);
    const opened = st.open.filter((c) => c.productId === p.id);
    if (opened.some((c) => openState(c) === "overdue")) out.push(["bad", "Opened one past its use-by"]);
    else if (opened.some((c) => openState(c) === "soon")) out.push(["warn", "Opened one due to be discarded"]);
    // Machine consumables: nothing fitted, or running low
    if (isMachineProduct(p)) {
      const fitted = opened.filter((c) => c.kind === "machine");
      const m = machineLeft(p, fitted.reduce((a, c) => a + Math.max(0, (c.size || p.dosePer) - c.used), 0));
      if (!fitted.length) out.push(["warn", "Nothing fitted"]);
      else if (m.low) out.push([m.out ? "bad" : "warn", `${fmtN(m.left)} ${p.doseUnit} left on ${placeName(st.places, p.machine)}`]);
    }
    return out;
  }

  // The latest opening count of each product + storage (batches added together), and which count it was (for Fix difference)
  function lastCountsOf(counts) {
    const m = new Map();
    counts.filter((c) => c.kind === "opening" && !c.superseded).forEach((c) => {     // newest first
      const per = new Map();
      c.lines.forEach((l) => {
        if (l.loc === "kit") return;
        const k = `${l.productId}|${l.loc}`;
        const a = per.get(k) || { counted: 0, system: 0, statuses: [], invIds: [], countId: c.id, at: c.at, dateKey: c.dateKey, by: c.by };
        a.counted += Number(l.counted) || 0;
        a.system += Number(l.system) || 0;
        a.statuses.push(l.status);
        if (l.investigationId) a.invIds.push(l.investigationId);
        per.set(k, a);
      });
      per.forEach((a, k) => { if (!m.has(k)) m.set(k, a); });
    });
    return m;
  }

  async function load() {
    try {
      [st.products, st.suppliers, st.lots, st.requests, st.pos, st.counts, st.invs, st.open, st.bases, st.reqCfg, st.places,
        st.levels, st.flags] = await Promise.all([
        listProducts(), listSuppliers(), listAllLots(), listRequests({ max: 300 }).catch(() => []), listPos().catch(() => []),
        listCounts({ from: dayKey(new Date(Date.now() - 120 * 864e5)) }).catch(() => []),
        listInvestigations({ open: true }).catch(() => []),
        listOpenContainers().catch(() => []),
        listBaseCounts().catch((err) => { console.warn("Base counts not loaded:", err); return new Map(); }),
        getRequestSettings().catch(() => st.reqCfg),
        getPlaces().catch(() => []),
        getTopUpLevels().catch((err) => { console.warn("Top-up levels not loaded:", err); return {}; }),
        topUpFlags().catch(() => []),
      ]);
      PLACE_NAMES = new Map(st.places.map((x) => [x.id, x.name]));
      if (!root.isConnected) return;
      st.lastCounts = lastCountsOf(st.counts);
      const open = st.requests.filter((r) => r.status === "open").length;
      const badge = root.querySelector('[data-role="reqcount"]');
      if (badge) { badge.textContent = open; badge.hidden = !open; }
      const ib = root.querySelector('[data-role="ivxcount"]');
      if (ib) { ib.textContent = st.invs.length; ib.hidden = !st.invs.length; }
      const tb = root.querySelector('[data-role="tucount"]');
      if (tb) {
        const n = topups().length + machines().reduce((a, g) => a + g.items.filter(machineAlert).length, 0);
        tb.textContent = n;
        tb.hidden = !n;
      }
      render();
    } catch (err) {
      console.error("Inventory load failed:", err);
      if (root.isConnected) body.innerHTML = `<div class="tm-empty is-error">${err && err.code === "permission-denied"
        ? "Inventory is blocked. Check the Inventory Firestore rules have been published, and your Inventory access in Staff."
        : "Couldn't load the inventory. Check your connection and try again."}</div>`;
    }
  }

    function render() {
    if (tab === "stock") renderStock();
    else if (tab === "receive") mountReceivePo(body, "", staff);
    else if (tab === "dockets") renderDockets(body, { canScanInbox: can("scans.view") || can("scans.file") || isAdminStaff(staff) });
    else if (tab === "kits") renderKitsTab();
    else if (tab === "investigations") renderInvestigations(body, { staff });
    else if (tab === "billing") renderBillingCheck(body, { staff });
    else if (tab === "services") {
      if (canManage) renderServiceLinks(body, { staff, products: st.products });
      else body.innerHTML = '<div class="tm-empty">Only Manage inventory can link services to products.</div>';
    }
    else if (tab === "requests") renderRequests();
    else if (tab === "orders") renderOrders();
    else if (tab === "products") renderProducts();
    else if (tab === "places") renderPlaces();
    else if (tab === "topups") renderTopups();
    else if (tab === "roomuse") renderRoomUse();
    else if (tab === "suppliers") renderSuppliers();
    else if (tab === "notifications") {
      if (canManage) renderNotifications(body, { staff });
      else body.innerHTML = '<div class="tm-empty">Only Manage inventory can set up notifications.</div>';
    }
    else renderActivity();
  }
  /* ---------- Kits: everyone's kit now (Admins and JT approvers), then handovers, releases and saved short ---------- */
  function renderKitsTab() {
    const opts = { staff, products: st.products, lots: st.lots, canKit, canJt, canManage, reload: load };
    if (!canManage && !canJt) { renderKits(body, opts); return; }   // injectors: their own kit
    body.innerHTML = `
      <div class="kt-hero">
        <div><h3>Kits</h3><p class="muted">What each injector is carrying now. Below: handovers between colleagues,
          JT storage releases and records saved short.</p></div>
        <div class="kt-hero-acts">
          <button type="button" class="ff-btn" data-act="kit-board"
            title="Every injector's kit on one day: in, used, and whether it adds up">Everyone's day</button>
          ${canManage ? `<button type="button" class="ff-btn" data-act="kit-from-shelf"
            title="Vials added to someone's kit by hand that are still showing on the Shelf">Already in a kit, still on the Shelf</button>
          <button type="button" class="ff-btn is-primary" data-act="set-kit"
            title="Moving someone over from the old app, or their kit is wrong? Set it to what they physically have.">Set an injector's kit</button>` : ""}
        </div>
      </div>
      <div data-role="kitsnow"><div class="skeleton" style="height:240px;border-radius:16px"></div></div>
      <h3 class="kt-sec">Handovers, releases and saved short</h3>
      <div data-role="kits"></div>`;
    renderKits(body.querySelector('[data-role="kits"]'), opts);
    loadKitsNow();
  }

  async function loadKitsNow() {
    const box = body.querySelector('[data-role="kitsnow"]');
    if (!box) return;
    try {
      const [kits, staffList, days] = await Promise.all([
        listKits(),
        fetchStaffList().catch(() => []),
        listKitDays(new Date(Date.now() - 14 * 864e5), new Date(Date.now() + 864e5)).catch(() => []),
      ]);
      st.kitNow = { kits, staffList, days, leads: null };
      drawKitsNow();
      // The Shelf shortfall, matched to kits that went up by a whole vial: worked out after the page shows
      const people = new Map();
      staffList.forEach((s) => { if (s.injector === true || s.carriesKit === true) people.set(String(s.id || s.uid), s.name || "Unnamed"); });
      kits.forEach((k) => { if (k.staffUid && !people.has(k.staffUid)) people.set(k.staffUid, k.staffName || "Unnamed"); });
      const now = st.kitNow;
      findMissedRestocks({ products: st.products, counts: st.counts, people })
        .then((leads) => {
          if (st.kitNow !== now || !leads.size) return;
          now.leads = leads;
          const el = body.querySelector('[data-role="kst"]');
          if (el) el.innerHTML = kitStockHtml();
        })
        .catch((err) => console.warn("Missed restocks not checked:", err));
    } catch (err) {
      console.error("Kits not loaded:", err);
      if (box.isConnected) box.innerHTML = `<div class="tm-empty is-error">${esc(errText(err, "Couldn't load everyone's kits. Try again."))}</div>`;
    }
  }

  // Everyone carrying a kit, and every injector with nothing in theirs
  function kitPeople() {
    const { kits, staffList, days } = st.kitNow;
    const kitPs = st.products.filter((p) => p.active && isKitProduct(p));
    const today = dayKey();
    const people = new Map();
    const add = (uid, name) => { if (uid && !people.has(uid)) people.set(uid, { uid: String(uid), name: String(name || "Unnamed"), kits: [] }); };
    staffList.forEach((s) => { if (s.injector === true || s.carriesKit === true) add(s.id || s.uid, s.name); });
    kits.forEach((k) => { add(k.staffUid, k.staffName); people.get(String(k.staffUid)).kits.push(k); });
    const r1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
    const byExp = (a, b) => (a.expiry || "9999").localeCompare(b.expiry || "9999");
    return [...people.values()].map((x) => {
      const prods = kitPs.map((p) => {
        const ks = x.kits.filter((k) => k.productId === p.id).sort(byExp);
        const per = Number(p.dosePer) || 0;
        const total = r1(ks.reduce((a, k) => a + k.sealed * (k.dosePer || per) + k.open, 0));
        const states = ks.map((k) => expiryState(k.expiry));
        return {
          p, ks, total, sealed: ks.reduce((a, k) => a + k.sealed, 0),
          opened: ks.filter((k) => k.open > 0)[0] || null,
          exp: states.includes("expired") ? "expired" : states.includes("soon") ? "soon" : "",
          tone: !total ? "empty" : total < per ? "low" : "ok",
        };
      }).filter((y) => y.ks.length || kitPs.length === 1);
      const day = days.filter((d) => d.staffUid === x.uid && (d.start || d.end))
        .sort((a, b) => b.dateKey.localeCompare(a.dateKey))[0] || null;
      return {
        ...x, prods, day,
        flags: {
          low: prods.some((y) => y.tone !== "ok"),
          exp: prods.some((y) => y.exp),
          expired: prods.some((y) => y.exp === "expired"),
          notToday: !(day && day.dateKey === today && day.start),
        },
      };
    }).sort((a, b) => a.name.localeCompare(b.name, "en-AU"));
  }

  const KT_FILTERS = [["", "Everyone"], ["low", "Running low"], ["exp", "Expiry to check"], ["today", "Not counted today"]];
  const ktOk = (x) => !st.kf || (st.kf === "low" ? x.flags.low : st.kf === "exp" ? x.flags.exp : x.flags.notToday);
  // Kits: each kit product's stock now. Shelf counted (the last opening count), Shelf and JT storage digital, and in kits.
  function kitStockHtml() {
    const kitPs = st.products.filter((p) => p.active && isKitProduct(p));
    if (!kitPs.length || !st.kitNow) return "";
    const tm = (d) => (d instanceof Date && !isNaN(d) ? d.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" }) : "");
    return kitPs.map((p) => {
      const u = p.doseUnit || "units";
      const per = Number(p.dosePer) || 0;
      const vials = (n) => `<b>${esc(plural(n, p.stockUnit))}</b>${per ? `<small>${esc(fmtN(n * per))} ${esc(u)}</small>` : ""}`;
      const card = (label, inner, tone = "") => `<div class="kst-card${tone ? ` is-${tone}` : ""}"><span>${esc(label)}</span>${inner}</div>`;

      // The last opening count of the Shelf, against digital at the moment it was counted
      const c = st.lastCounts.get(`${p.id}|shelf`);
      const off = !!c && (c.counted !== c.system || c.statuses.some((s) => s !== "ok"));
      const inv = c ? c.invIds.map((iid) => st.invs.find((v) => v.id === iid)).find(Boolean) : null;
      // A difference already accepted, explained or fixed: still shown, but not as something to do
      const todo = off && (c.statuses.includes("open") || !!inv);
      const flag = !c ? "" : !off ? "✓ Matched digital"
        : `${c.counted === c.system ? "Total matched, but the batches didn't" : `Digital said ${c.system} then`}${todo ? "" : " · sorted since"}`;
      const counted = !c
        ? `<b>—</b><small>${(p.countFreq || "never") !== "never" && p.countWhere !== "jt" ? "No opening count yet" : "Not in the opening count"}</small>`
        : `${vials(c.counted)}<small>Counted ${esc(countDay(c.dateKey))}${tm(c.at) ? ` at ${esc(tm(c.at))}` : ""}${c.by ? ` by ${esc(c.by)}` : ""}</small>
          <small class="kst-flag">${esc(flag)}${inv ? ` · <a href="#/inventory/investigations/${esc(inv.id)}">Investigating</a>` : ""}</small>
          ${fixBtn(p.id, "shelf")}`;

      // Everyone's kits
      const ks = st.kitNow.kits.filter((k) => k.productId === p.id);
      const kitU = ks.reduce((a, k) => a + k.sealed * (k.dosePer || per) + k.open, 0);
      const who = new Set(ks.map((k) => k.staffUid)).size;
      const sealed = ks.reduce((a, k) => a + k.sealed, 0);
      const inKits = `<b>${esc(fmtN(kitU))} ${esc(u)}</b><small>${esc(who
        ? `${plural(who, "injector")}${sealed ? ` · ${plural(sealed, p.stockUnit)} unopened` : ""}` : "Nobody is carrying any")}</small>`;
      const total = (p.stock.shelf + p.stock.jt) * per + kitU;

      return `<section class="kst">
        <div class="kst-h"><div><strong>${esc(p.name)}</strong>
          <small>Stock now${per ? ` · ${esc(fmtN(total))} ${esc(u)} in the clinic altogether` : ""}</small></div>
          <span class="kst-acts"><button type="button" class="lh-btn" data-trace="${esc(p.id)}"
            title="Every place it's kept: what's really missing, and what only moved without being recorded">Trace</button>
            <button type="button" class="lh-btn is-quiet" data-product="${esc(p.id)}">Details</button></span></div>
        <div class="kst-grid">
          ${card("Shelf · counted", counted, c ? (todo ? "warn" : "ok") : "")}
          ${card("Shelf · digital", `${vials(p.stock.shelf)}<small>In the portal now</small>`, lowAt(p, "shelf") ? "warn" : "")}
          ${card("JT storage", `${vials(p.stock.jt)}<small>In the portal now</small>`, lowAt(p, "jt") ? "warn" : "")}
          ${card("In kits", inKits)}
        </div>${missedLeadsHtml(st.kitNow.leads && st.kitNow.leads.get(p.id))}</section>`;
    }).join("");
  }

  // Kits → Stock now → Record it: a vial that went into a kit without being recorded
  async function recordKitLead(btn) {
    if (btn.disabled) return;
    const [pid, i] = btn.dataset.lead.split("|");
    const m = st.kitNow && st.kitNow.leads && st.kitNow.leads.get(pid);
    const l = m && m.leads[Number(i)];
    if (!l) return;
    btn.disabled = true;
    const saved = await missedRestockDialog({ p: m.p, uid: l.uid, name: l.name, count: l.count, which: l.which,
      day: l.day, vials: l.vials, staff });
    if (btn.isConnected) btn.disabled = false;
    if (saved) await load();
  }

  function drawKitsNow() {
    const box = body.querySelector('[data-role="kitsnow"]');
    if (!box || !st.kitNow) return;
    if (!st.products.some((p) => p.active && isKitProduct(p))) {
      box.innerHTML = '<div class="tm-empty">No products are carried in kits yet.</div>';
      return;
    }
    const people = kitPeople();
    st.kitList = people;
    const kits = st.kitNow.kits;
    const expN = kits.filter((k) => expiryState(k.expiry)).length;
    const expiredN = kits.filter((k) => expiryState(k.expiry) === "expired").length;
    const tile = (n, label, tone = "") => `<div class="kt-stat${n && tone ? ` is-${tone}` : ""}"><b>${n}</b><span>${esc(label)}</span></div>`;
    const count = (fn) => people.filter(fn).length;
    injectKitStockCss();
    box.innerHTML = `
      <div data-role="kst">${kitStockHtml()}</div>
      <div class="kt-stats">
        ${tile(count((x) => x.kits.length), "Carrying a kit")}
        ${tile(kits.reduce((a, k) => a + k.sealed, 0), "Unopened vials")}
        ${tile(kits.filter((k) => k.open > 0).length, "Opened vials")}
        ${tile(expN, expiredN ? `Batches expiring or expired (${expiredN} expired)` : "Batches expiring within 60 days", expiredN ? "bad" : "warn")}
        ${tile(count((x) => x.flags.notToday), "Not counted today", "warn")}
      </div>
      <div class="kt-tools">
        <label class="ib-search kt-find">${SEARCH}<input type="search" data-kt="kq" placeholder="Search injectors" value="${esc(st.kq)}" aria-label="Search injectors" /></label>
        <div class="pp-chips" role="radiogroup" aria-label="Show">${KT_FILTERS.map(([k, l]) => {
          const n = !k ? people.length : count((x) => (k === "low" ? x.flags.low : k === "exp" ? x.flags.exp : x.flags.notToday));
          return `<label class="pp-chip${k && k !== "today" ? " is-warn" : ""}"><input type="radio" name="kf" value="${k}" data-kt="kf"${st.kf === k ? " checked" : ""} />
            <span>${esc(l)}<em>${n}</em></span></label>`;
        }).join("")}</div>
      </div>
      <div class="kt-grid" data-role="ktgrid"></div>`;
    drawKitGrid();
  }

  function drawKitGrid() {
    const grid = body.querySelector('[data-role="ktgrid"]');
    if (!grid || !st.kitList) return;
    const q = st.kq.trim().toLowerCase();
    const list = st.kitList.filter((x) => ktOk(x) && (!q || x.name.toLowerCase().includes(q)));
    const today = dayKey();
    const tm = (d) => (d instanceof Date && !isNaN(d) ? d.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" }) : "");
    const initials = (s) => s.replace(/^dr\.?\s+/i, "").split(/\s+/).slice(0, 2).map((w) => w[0] || "").join("").toUpperCase() || "?";
    const dayText = (d) => {
      if (!d) return ["", "No Start of Day in the last 2 weeks"];
      if (d.dateKey !== today) return ["", `Last counted ${countDay(d.dateKey)}`];
      if (d.end) return ["ok", `Ended today ${tm(d.end.at)}`];
      if (d.start && d.start.notInjecting) return ["", "Not injecting today"];
      return ["ok", `Started today ${tm(d.start && d.start.at)}`];
    };
    const prod = (y) => {
      const u = y.p.doseUnit || "units";
      const pct = y.total > 0 ? Math.max(4, Math.min(100, Math.round((y.total / Math.max(1, y.p.dosePer)) * 100))) : 0;
      return `<div class="kt-prod">
        <div class="kt-ring is-${y.tone}" style="--p:${pct}" title="${esc(`${fmtN(y.total)} ${u} in the kit`)}">
          <div><b>${fmtN(y.total)}</b><span>${esc(u)}</span></div></div>
        <div class="kt-pinfo"><strong>${esc(y.p.name)}</strong>
          <small>${y.opened ? `Opened ${esc(y.p.stockUnit)}: <b>${fmtN(y.opened.open)} ${esc(u)}</b> left` : `No opened ${esc(y.p.stockUnit)}`}${
            y.sealed ? ` · <b>${esc(plural(y.sealed, y.p.stockUnit))}</b> unopened` : ""}</small>
          ${y.ks.length ? `<span class="kt-batches">${y.ks.map((k) => {
            const s = expiryState(k.expiry);
            return `<span class="kt-batch${s ? ` is-${s === "expired" ? "bad" : "warn"}` : ""}" title="${esc(
              `${k.sealed} unopened${k.open ? ` + ${fmtN(k.open)} ${u} opened` : ""}`)}">${esc(batchText(y.p, k.batch) || "No batch")}${
              k.expiry ? ` · ${s === "expired" ? "expired" : "exp"} ${esc(niceDate(k.expiry))}` : ""}</span>`;
          }).join("")}</span>` : '<span class="kt-none">Nothing in their kit</span>'}
        </div></div>`;
    };
    grid.innerHTML = list.length ? list.map((x) => {
      const [dTone, dText] = dayText(x.day);
      const tone = x.flags.expired ? "bad" : x.flags.low || x.flags.exp ? "warn" : "ok";
      return `<article class="kt-card is-${tone}">
        <header class="kt-card-h"><span class="kt-av" aria-hidden="true">${esc(initials(x.name))}</span>
          <div><strong>${esc(x.name)}</strong><small class="${dTone ? `is-${dTone}` : ""}">${esc(dText)}</small></div></header>
        <div class="kt-prods">${x.prods.map(prod).join("")}</div>
        <footer class="kt-card-f">
          <button type="button" class="lh-btn is-quiet" data-ktdays="${esc(x.uid)}">Kit days</button>
          ${canManage ? `<button type="button" class="lh-btn" data-ktset="${esc(x.uid)}">Set kit</button>` : ""}
        </footer>
      </article>`;
    }).join("") : `<div class="tm-empty kt-empty">${st.kitList.length ? "Nobody matches." : "No injectors yet. Tick Injector on their staff record."}</div>`;
  }

  // Injectors from the staff list, their kit records, and anyone who counted a kit in the last 30 days
  // mode "set": Set an injector's kit · "shelf": already in a kit, still on the Shelf
  async function openSetKit(uid = "", mode = "set") {
    const act = mode === "shelf" ? "kit-from-shelf" : "set-kit";
    const label = mode === "shelf" ? "Already in a kit, still on the Shelf" : "Set an injector's kit";
    const btn = body.querySelector(`[data-act="${act}"]`);
    if (btn) { btn.disabled = true; btn.textContent = "Loading…"; }
    try {
      const [kits, staffList, days] = await Promise.all([
        listKits(),
        fetchStaffList().catch(() => []),
        listKitDays(new Date(Date.now() - 30 * 864e5), new Date(Date.now() + 864e5)).catch(() => []),
      ]);
      const counted = days.filter((d) => (d.start && d.start.items.length) || (d.end && d.end.items.length));
      const people = new Map();
      const add = (id, name) => { if (id && !people.has(id)) people.set(id, { uid: String(id), name: String(name || "Unnamed") }); };
      staffList.forEach((s) => { if (s.injector === true || s.carriesKit === true) add(s.id || s.uid, s.name); });
      kits.forEach((k) => add(k.staffUid, k.staffName));
      counted.forEach((d) => add(d.staffUid, d.staffName));
      const injectors = [...people.values()].sort((a, b) => a.name.localeCompare(b.name, "en-AU"));
      if (mode === "shelf") await openKitFromShelfDialog({ staff, injectors, products: st.products, kits, uid, onSaved: load });
      else openSetKitDialog({ staff, injectors, products: st.products, kits, days: counted, uid, onSaved: load });
    } catch (err) {
      console.error("Kit window failed to open:", err);
      showToast(errText(err, "Couldn't load the kits. Try again."));
    } finally {
      if (btn && btn.isConnected) { btn.disabled = false; btn.textContent = label; }
    }
  }
  /* ---------- Stock ---------- */
  function renderStock() {
    const active = st.products.filter((p) => p.active);
    const exp = (state) => active.filter((p) => lotsOf(p.id).some((l) => expiryState(l.expiry) === state)).length;
    body.innerHTML = `
      <div class="inv-stats">
        <div class="inv-stat"><strong>${active.length}</strong><span>Products</span></div>
        <div class="inv-stat is-warn"><strong>${active.filter((p) => lowAt(p, "shelf") || lowAt(p, "jt")).length}</strong><span>Low stock</span></div>
        <div class="inv-stat is-warn"><strong>${exp("soon")}</strong><span>Expiring within 60 days</span></div>
        <div class="inv-stat is-bad"><strong>${exp("expired")}</strong><span>With expired stock</span></div>
      </div>
      <div class="inv-tools">
        <label class="ib-search inv-find">${SEARCH}<input type="search" data-f="q" placeholder="Search products, brands or suppliers" value="${esc(st.q)}" aria-label="Search" /></label>
        <select class="fb-select" data-f="cat" aria-label="Category"><option value="">All categories</option>${INV_CATEGORIES.map((c) =>
          `<option value="${c.key}"${st.cat === c.key ? " selected" : ""}>${esc(c.label)}</option>`).join("")}</select>
        ${seg("inv-view", [["all", "Both"], ["shelf", "Shelf"], ["jt", "JT storage"]], st.view).replace(/name="inv-view"/g, 'name="inv-view" data-f="view"')}
        <label class="fe-check"><input type="checkbox" data-f="flagged"${st.flagged ? " checked" : ""} /> Only low or expiring</label>
        <span class="inv-spacer"></span>
        ${canManage ? `<button type="button" class="ff-btn${st.quick ? " is-primary" : ""}" data-act="quick">${st.quick ? "Done updating" : "Update digital count"}</button>` : ""}
        ${canRequest && !st.quick ? '<a class="ff-btn" href="#/tasks/order/low">Request low stock</a>' : ""}
      </div>
      ${st.quick ? `<p class="inv-hint">Type what's there now. Empty boxes stay as they are. Enter moves to the next box. Batch &amp; expiry products are counted by batch.</p>` : ""}
      <div data-role="list"></div>
      ${st.quick ? `<div class="inv-quickbar" data-role="quickbar">
        <span data-role="qtext"></span>
        <span class="inv-spacer"></span>
        <button type="button" class="lh-btn is-quiet" data-act="quick-discard">Discard</button>
        <button type="button" class="lh-btn is-primary" data-act="quick-save">Save</button>
      </div>` : ""}`;
    renderStockList();
    syncQuickBar();
  }

  // Shelf count (the latest opening count) | Shelf digital | JT store
  function stockRow(p) {
    if (st.quick) return quickRow(p);
    const digital = (loc, label) => {
      const bx = boxText(p, p.stock[loc]);
      return `<span class="inv-q${lowAt(p, loc) ? " is-low" : ""}"><small>${label}</small><b>${p.stock[loc]}</b>${bx ? `<em>${esc(bx)}</em>` : ""}</span>`;
    };

    // Compared with digital at the moment it was counted, so sales since don't look like a mismatch
    const c = st.lastCounts.get(`${p.id}|shelf`);
    const inCount = (p.countFreq || "never") !== "never" && p.countWhere !== "jt";
    const diff = !!c && c.counted !== c.system;
    const tip = c
      ? `Counted ${c.counted} at the opening count on ${niceDate(c.dateKey)}${c.by ? ` by ${c.by}` : ""}. Digital said ${c.system} then.`
      : inCount ? "No opening count of the Shelf in the last 120 days." : "This product isn't in the opening count of the Shelf.";
    const counted = `<span class="inv-q is-count${c ? (diff ? " is-diff" : "") : " is-none"}" title="${esc(tip)}">
      <small>Shelf count</small><b>${c ? c.counted : "—"}</b>
      <em>${c ? `Last count ${esc(countDay(c.dateKey))}` : inCount ? "No count yet" : "Not counted"}</em>${
        canFix(p.id, "shelf") ? `<span class="inv-q-fix" role="button" data-fix="${esc(p.id)}" data-loc="shelf">Fix</span>` : ""}</span>`;

    return `
      <button type="button" class="inv-row has-qs" data-product="${esc(p.id)}">
        <span class="inv-name"><strong>${esc(p.name)}</strong>
          <small>${esc([p.brand, suppliersText(p), p.tracked ? "Batch & expiry" : "",
            isSharedProduct(p) || isMachineProduct(p) ? `${st.open.filter((x) => x.productId === p.id).length} ${
              isMachineProduct(p) ? "fitted" : "open"}` : ""].filter(Boolean).join(" · "))}</small></span>
        <span class="inv-flags">${flags(p).map(([t, l]) => `<span class="inv-flag is-${t}">${esc(l)}</span>`).join("")}</span>
        <span class="inv-qs">${st.view !== "jt" ? counted + digital("shelf", "Shelf digital") : ""}${
          st.view !== "shelf" ? digital("jt", "JT store") : ""}</span>
        <span class="inv-unit">${esc(unitPlural(p.stockUnit))}</span>
      </button>`;
  }

  function renderStockList() {
    const list = body.querySelector('[data-role="list"]');
    if (!list) return;
    if (!st.products.length) {
      list.innerHTML = `<div class="tm-empty"><strong>No products yet.</strong><br>${canManage
        ? 'Add your first product, then use <strong>Add stock</strong> to enter what you have.<div class="tm-empty-act"><button type="button" class="ff-btn is-primary" data-act="new-product">+ New product</button></div>'
        : "Ask an Admin to add the products."}</div>`;
      return;
    }
    const q = st.q.trim().toLowerCase();
    const rows = st.products.filter((p) => p.active
      && (!st.cat || p.category === st.cat)
      && (!q || `${p.name} ${p.brand} ${suppliersText(p)}`.toLowerCase().includes(q))
      && (!st.flagged || flags(p).length));
    if (!rows.length) { list.innerHTML = '<div class="tm-empty">No products match.</div>'; return; }
    list.innerHTML = INV_CATEGORIES.map((c) => {
      const items = rows.filter((p) => p.category === c.key);
      return items.length ? `<section class="inv-group"><h3>${esc(c.label)}<em>${items.length}</em></h3>
        <div class="inv-list">${items.map(stockRow).join("")}</div></section>` : "";
    }).join("");
  }

  /* ---------- Stock → Update digital count (Manage inventory) ---------- */
  function quickRow(p) {
    const locs = LOCATIONS.filter((l) => st.view === "all" || st.view === l.key);
    const cell = (loc) => {
      const k = `${p.id}|${loc}`;
      const v = st.qv.has(k) ? st.qv.get(k) : "";
      const set = v !== "" && Number(v) !== p.stock[loc];
      return `<label class="inv-qc${set ? " is-set" : ""}"><small>${loc === "shelf" ? "Shelf" : "JT"} · now ${p.stock[loc]}</small>
        <input class="fe-input inv-num" type="number" min="0" step="1" inputmode="numeric" data-qc="${esc(k)}"
          value="${esc(v)}" placeholder="${p.stock[loc]}" aria-label="${esc(`${p.name}: ${loc === "shelf" ? "Shelf" : "JT storage"}`)}" /></label>`;
    };
    return `
      <div class="inv-row inv-qrow">
        <span class="inv-name"><strong>${esc(p.name)}</strong><small>${esc(unitPlural(p.stockUnit))}</small></span>
        <span class="inv-flags">${flags(p).map(([t, l]) => `<span class="inv-flag is-${t}">${esc(l)}</span>`).join("")}</span>
        ${p.tracked
          ? `<button type="button" class="lh-btn" data-qbatch="${esc(p.id)}">Count by ${esc(batchName(p).toLowerCase())}…</button>`
          : locs.map((l) => cell(l.key)).join("")}
      </div>`;
  }

  // What's been typed that differs from digital (bad = not a whole number of 0 or more)
  function quickChanges() {
    return [...st.qv].map(([k, v]) => {
      const [pid, loc] = k.split("|");
      const p = st.products.find((x) => x.id === pid);
      const n = Number(v);
      return p ? { k, p, loc, n, bad: !Number.isInteger(n) || n < 0 } : null;
    }).filter((c) => c && (c.bad || c.n !== c.p.stock[c.loc]));
  }

  function syncQuickBar() {
    const bar = body.querySelector('[data-role="quickbar"]');
    if (!bar) return;
    const ch = quickChanges();
    const prods = new Set(ch.map((c) => c.p.id)).size;
    bar.querySelector('[data-role="qtext"]').textContent = ch.length
      ? `${plural(ch.length, "change")} across ${plural(prods, "product")}` : "No changes yet";
    bar.querySelector('[data-act="quick-save"]').disabled = !ch.length;
    bar.querySelector('[data-act="quick-discard"]').disabled = !st.qv.size;
  }

  async function toggleQuick() {
    if (st.quick && quickChanges().length) {
      const ok = await confirmDialog({
        title: "Discard what you've typed?",
        message: `${plural(quickChanges().length, "change")} haven't been saved.`,
        confirmLabel: "Discard", tone: "warning",
      });
      if (!ok) return;
    }
    st.quick = !st.quick;
    st.qv.clear();
    renderStock();
    if (st.quick) { const first = body.querySelector("[data-qc]"); if (first) first.focus(); }
  }

  async function saveQuick(btn) {
    const ch = quickChanges();
    const bad = ch.find((c) => c.bad);
    if (bad) {
      showToast(`${bad.p.name}: enter a whole number of 0 or more.`);
      const el = body.querySelector(`[data-qc="${CSS.escape(bad.k)}"]`);
      if (el) el.focus();
      return;
    }
    if (!ch.length) return;
    const byProduct = new Map();
    ch.forEach((c) => byProduct.set(c.p.id, [...(byProduct.get(c.p.id) || []), c]));
    const queue = [...byProduct.values()];
    const total = queue.length;
    let done = 0, places = 0;
    const failed = [];
    btn.disabled = true;
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
      while (queue.length) {
        const g = queue.shift();
        const p = g[0].p;
        try {
          places += await setStartingStock(p, g.map((c) => ({ loc: c.loc, qty: c.n })), staff,
            { type: "count", reason: "Stock count", note: "Quick count" });
          g.forEach((c) => st.qv.delete(c.k));
        } catch (ex) {
          console.error("Quick count failed:", p.name, ex);
          failed.push(p.name);
        }
        btn.textContent = `Saving ${++done} of ${total}…`;
      }
    }));
    showToast(failed.length
      ? `Saved ${total - failed.length}. Couldn't save: ${failed.slice(0, 3).join(", ")}${failed.length > 3 ? "…" : ""}. Their numbers are still there to try again.`
      : `Digital count updated: ${plural(places, "change")} across ${plural(total, "product")}`);
    await load();
  }

  /* ---------- Products (with tick boxes and bulk actions) ---------- */
  // "Counted daily · Shelf only", or "" when it isn't counted
  const ordinal = (n) => n + (n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th");
  const countText = (p) => {
    const f = p.countFreq || "never";
    if (f === "never") return "";
    const when = f === "daily" ? "Counted daily"
      : f === "weekly" ? `Counted ${WEEKDAYS[Number(p.countDay) || 0]}s`
      : `Counted monthly (${p.countDay === "last" ? "last day" : `the ${ordinal(Number(p.countDay) || 1)}`})`;
    const where = p.countWhere === "shelf" ? " · Shelf only" : p.countWhere === "jt" ? " · JT storage only" : "";
    return when + where;
  };
  
  // Products: the quick filter chips
  const P_QUICK = [
    ["", "All", (p) => p.active],
    ["nosup", "No supplier", (p) => p.active && !productSuppliers(p).length],
    ["nocount", "Not counted", (p) => p.active && (p.countFreq || "never") === "never"],
    ["tracked", "Batch & expiry", (p) => p.active && p.tracked],
    ["inactive", "Inactive", (p) => !p.active],
  ];
  const pQuick = () => (P_QUICK.find(([k]) => k === st.pquick) || P_QUICK[0])[2];
  const CAT_TONE = { retail: "rose", general: "slate", injectable: "violet", treatment: "teal" };
  const USAGE_TAG = { kit: "In kits", shared: "Shared once opened", machine: "Fitted to a machine" };
  const initials = (s) => String(s || "").replace(/[^A-Za-z0-9 ]/g, " ").trim().split(/\s+/).slice(0, 2)
    .map((w) => w[0] || "").join("").toUpperCase() || "?";
  // A menu button (More ▾, Supplier ▾…): its items are shown under it, or above it in the bulk bar
  const ppMenu = (label, items, cls = "ff-btn", pos = "") => `<span class="pp-menu">
    <button type="button" class="${cls}" data-ppmenu aria-expanded="false">${label} ▾</button>
    <span class="pp-pop${pos}" role="menu" hidden>${items.map(([attr, l]) =>
      `<button type="button" role="menuitem" ${attr}>${esc(l)}</button>`).join("")}</span></span>`;

  function productRows() {
    const q = st.pq.trim().toLowerCase();
    const quick = pQuick();
    return st.products.filter((p) => quick(p)
      && (!st.pcat || p.category === st.pcat)
      && (!st.psup || (st.psup === "none" ? !productSuppliers(p).length : suppliesProduct(p, st.psup)))
      && (!q || `${p.name} ${p.brand} ${p.supplierCode} ${suppliersText(p)}`.toLowerCase().includes(q)));
  }

  function renderProducts() {
    const inQuick = st.products.filter(pQuick());
    const chip = (name, v, label, n, tone = "") => `<label class="pp-chip${tone}">
      <input type="radio" name="${name}" value="${esc(v)}" data-f="${name}"${v === st[name] ? " checked" : ""} />
      <span>${esc(label)}<em>${n}</em></span></label>`;
    body.innerHTML = `
      <div class="pp-top">
        <label class="ib-search pp-find">${SEARCH}<input type="search" data-f="pq" placeholder="Search products, codes or suppliers" value="${esc(st.pq)}" aria-label="Search products" /></label>
        <select class="fb-select pp-sup" data-f="psup" aria-label="Supplier">
          <option value="">Any supplier</option>
          <option value="none"${st.psup === "none" ? " selected" : ""}>No supplier yet</option>
          ${st.suppliers.map((s) => `<option value="${esc(s.id)}"${st.psup === s.id ? " selected" : ""}>${esc(s.name)}</option>`).join("")}
        </select>
        <span class="inv-spacer"></span>
        ${canManage ? `${ppMenu("More", [
            ...(st.bases.size ? [['data-act="base-all"', "Check against base counts"]] : []),
            ['data-act="invoice-links"', "Invoice links"],
            ['data-act="export-products"', "Export CSV"],
          ], "ff-btn", " is-right")}
          <button type="button" class="ff-btn is-primary" data-act="import-products">Import products</button>` : ""}
      </div>
      <div class="pp-filters">
        <div class="pp-chips" role="radiogroup" aria-label="Category">
          ${chip("pcat", "", "All categories", inQuick.length)}
          ${INV_CATEGORIES.map((c) => chip("pcat", c.key, c.label, inQuick.filter((p) => p.category === c.key).length)).join("")}
        </div>
        <div class="pp-chips" role="radiogroup" aria-label="Show">
          ${P_QUICK.map(([k, l, fn]) => chip("pquick", k, l, st.products.filter(fn).length,
            k === "nosup" || k === "nocount" ? " is-warn" : "")).join("")}
        </div>
      </div>
      ${canManage ? `<div class="pp-bulk" data-role="bulk" hidden>
        <strong data-role="selcount"></strong><span class="pp-bulk-sep" aria-hidden="true"></span>
        ${ppMenu("Supplier", [['data-bulk="main"', "Set main supplier"], ['data-bulk="alt"', "Add other suppliers"],
          ['data-bulk="remove"', "Remove a supplier"]], "pp-bb", " is-up")}
        <button type="button" class="pp-bb" data-bulk="category">Category</button>
        <button type="button" class="pp-bb" data-bulk="count">Opening count</button>
        ${ppMenu("Stock", [['data-bulk="start"', "Set starting stock"], ['data-bulk="rebuild"', "Base count & rebuild"]], "pp-bb", " is-up")}
        ${ppMenu("Active", [['data-bulk="active"', "Make active"], ['data-bulk="inactive"', "Make inactive"]], "pp-bb", " is-up")}
        <button type="button" class="pp-bb is-clear" data-bulk="clear" aria-label="Clear selection" title="Clear selection">×</button>
      </div>` : ""}
      <div class="pp-plist" data-role="plist"></div>`;
    drawProductList();
  }

  function drawProductList() {
    const box = body.querySelector('[data-role="plist"]');
    if (!box) return;
    const rows = productRows();
    // Only products that are still shown stay ticked
    const shown = new Set(rows.map((p) => p.id));
    [...st.sel].forEach((id) => { if (!shown.has(id)) st.sel.delete(id); });

    const countShort = (p) => countText(p).replace(/^Counted /, "").replace(/^./, (c) => c.toUpperCase());
    const hrow = `<div class="pp-row pp-hrow" aria-hidden="true">${canManage ? "<span></span>" : ""}<span></span>
      <span>Product</span><span>Supplier</span><span>Opening count</span><span>Price</span>${canManage ? "<span></span>" : ""}</div>`;
    const line = (p) => {
      const sups = productSuppliers(p);
      const main = sups.length ? (supplierOf(sups[0].supplierId) || {}).name || "Unknown supplier" : "";
      const b = st.bases.get(p.id);
      const tags = [
        USAGE_TAG[p.usage] && ["info", USAGE_TAG[p.usage]],
        p.tracked && ["teal", "Batch & expiry"],
        b && ["", `Base count ${niceDate(b.dateKey)}`],
        p.supplierCode && ["", `Code ${p.supplierCode}`],
        !p.active && ["off", "Inactive"],
      ].filter(Boolean);
      const cnt = countShort(p);
      const open = canManage ? `data-edit-product="${esc(p.id)}" title="Edit ${esc(p.name)}"` : `data-product="${esc(p.id)}"`;
      const price = [p.cost !== null && `${money(p.cost)} <em>/ ${esc(p.orderUnit)}</em>`, p.price !== null && `Retail ${money(p.price)}`].filter(Boolean);
      return `<div class="pp-row${p.active ? "" : " is-off"}">
        ${canManage ? `<label class="pp-pick"><input type="checkbox" data-pick="${esc(p.id)}" aria-label="Select ${esc(p.name)}" /></label>` : ""}
        ${p.photos && p.photos.length
          ? `<img class="pp-av pp-av-img" src="${esc(p.photos[0].thumb)}" alt="" loading="lazy" />`
          : `<span class="pp-av is-${CAT_TONE[p.category] || "slate"}" aria-hidden="true">${esc(initials(p.name))}</span>`}
        <div class="pp-main">
          <button type="button" class="pp-name" ${open}>${esc(p.name)}</button>
          <span class="pp-sub">${esc([p.brand, packText(p)].filter(Boolean).join(" · "))}</span>
          ${tags.length ? `<span class="pp-tags">${tags.map(([t, l]) => `<span class="pp-tag${t ? ` is-${t}` : ""}">${esc(l)}</span>`).join("")}</span>` : ""}
        </div>
        <div class="pp-col"><small>Supplier</small>${main
          ? `<span>${esc(main)}${sups.length > 1 ? ` <em class="pp-more">+${sups.length - 1}</em>` : ""}</span>`
          : '<span class="pp-warn">No supplier yet</span>'}</div>
        <div class="pp-col"><small>Opening count</small>${cnt
          ? `<span class="pp-pill is-on">${esc(cnt)}</span>` : '<span class="pp-pill">Not counted</span>'}</div>
        <div class="pp-col pp-price"><small>Price</small>${price.length ? `<span>${price.join("<br>")}</span>` : '<span class="pp-none">—</span>'}</div>
        ${canManage ? `<button type="button" class="ib-tool pp-edit" data-edit-product="${esc(p.id)}" aria-label="Edit ${esc(p.name)}" title="Edit">${PENCIL}</button>` : ""}
      </div>`;
    };

    box.innerHTML = rows.length
      ? `${canManage ? `<label class="fe-check pp-all"><input type="checkbox" data-pickall /> Select all ${rows.length} shown</label>`
          : `<p class="pp-all muted">${esc(plural(rows.length, "product"))}</p>`}
        ${INV_CATEGORIES.map((c) => {
          const items = rows.filter((p) => p.category === c.key);
          if (!items.length) return "";
          const folded = st.pfold.has(c.key);
          return `<section class="pp-group${folded ? " is-folded" : ""}">
            <div class="pp-gh">
              ${canManage ? `<input type="checkbox" class="pp-gpick" data-pickcat="${c.key}" aria-label="Select all ${esc(c.label)}" />` : ""}
              <button type="button" class="pp-gt" data-pfold="${c.key}" aria-expanded="${!folded}">
                <span class="pp-dot is-${CAT_TONE[c.key]}" aria-hidden="true"></span>${esc(c.label)}<em>${items.length}</em>
                <span class="pp-chev" aria-hidden="true"></span></button>
            </div>
            ${folded ? "" : `<div class="pp-list${canManage ? "" : " is-view"}">${hrow}${items.map(line).join("")}</div>`}
          </section>`;
        }).join("")}`
      : `<div class="tm-empty">${st.products.length
          ? 'No products match.<div class="tm-empty-act"><button type="button" class="ff-btn" data-act="pp-clear">Clear filters</button></div>'
          : "No products yet."}</div>`;
    syncPick();
  }

  // Ticks, the category and "all" boxes (including half-ticked), and the action bar
  function syncPick() {
    const rows = productRows();
    body.querySelectorAll("[data-pick]").forEach((cb) => {
      cb.checked = st.sel.has(cb.dataset.pick);
      cb.closest(".pp-row").classList.toggle("is-picked", cb.checked);
    });
    const setBox = (cb, ids) => {
      const n = ids.filter((id) => st.sel.has(id)).length;
      cb.checked = n > 0 && n === ids.length;
      cb.indeterminate = n > 0 && n < ids.length;
    };
    body.querySelectorAll("[data-pickcat]").forEach((cb) =>
      setBox(cb, rows.filter((p) => p.category === cb.dataset.pickcat).map((p) => p.id)));
    const all = body.querySelector("[data-pickall]");
    if (all) setBox(all, rows.map((p) => p.id));
    const bar = body.querySelector('[data-role="bulk"]');
    if (bar) {
      bar.hidden = !st.sel.size;
      bar.querySelector('[data-role="selcount"]').textContent = `${st.sel.size} selected`;
    }
  }

  // Saves each changed product (4 at a time). change(p) returns the fields to change, or null to skip.
  async function runBulk(list, change, onProgress = () => {}) {
    const todo = list.map((p) => [p, change(p)]).filter(([, c]) => c);
    if (!todo.length) { showToast("Nothing to change: they're already set that way."); return; }
    let done = 0;
    const failed = [];
    const queue = todo.slice();
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
      while (queue.length) {
        const [p, c] = queue.shift();
        const { id, stock, updatedAt, ...base } = p;
        try { await saveProduct(id, { ...base, ...c }, staff); }
        catch (err) { console.error("Bulk save failed:", p.name, err); failed.push(p.name); }
        onProgress(++done, todo.length);
      }
    }));
    showToast(failed.length
      ? `Updated ${todo.length - failed.length}. Couldn't save: ${failed.slice(0, 3).join(", ")}${failed.length > 3 ? "…" : ""}`
      : `Updated ${todo.length} product${todo.length === 1 ? "" : "s"}`);
    st.sel.clear();
    await load();
  }

  async function bulkAction(kind) {
    if (kind === "clear") { st.sel.clear(); syncPick(); return; }
    const list = st.products.filter((p) => st.sel.has(p.id));
    if (!list.length) return;
    const many = `${list.length} product${list.length === 1 ? "" : "s"}`;

    if (kind === "active" || kind === "inactive") {
      const on = kind === "active";
      const ok = await confirmDialog({
        title: `${on ? "Make active" : "Make inactive"}: ${many}?`,
        message: on ? "They'll show in stock and ordering again." : "They'll be hidden from stock and ordering. Their stock and history are kept.",
        confirmLabel: on ? "Make active" : "Make inactive", tone: on ? undefined : "warning",
      });
      if (ok) await runBulk(list, (p) => (p.active === on ? null : { active: on }));
      return;
    }

    if (kind === "count") { bulkCount(list, many); return; }
    if (kind === "start") { bulkStart(list, many); return; }
    if (kind === "rebuild") { rebuildDialog(list, many); return; }
    if (kind !== "category" && !st.suppliers.length) { showToast("Add a supplier first, in the Suppliers tab."); return; }
    const choices = kind === "remove"
      ? st.suppliers.filter((s) => list.some((p) => suppliesProduct(p, s.id)))
      : st.suppliers.filter((s) => s.active);
    if (kind === "remove" && !choices.length) { showToast("None of the selected products have a supplier yet."); return; }
    const multi = kind === "alt"; // tick several suppliers at once

    // What each action changes on one product (null = nothing to do). For "alt", v is a list of supplier ids.
    const changeFor = (p, v, keep) => {
      if (kind === "category") return p.category === v ? null : { category: v };
      const alts = (p.altSuppliers || []).map((a) => ({ ...a }));
      if (kind === "alt") {
        const add = v.filter((id) => !suppliesProduct(p, id));
        return add.length ? { altSuppliers: [...alts, ...add.map((id) => ({ supplierId: id }))] } : null;
      }
      if (kind === "main") {
        if (p.supplierId === v) return null;
        const was = alts.find((a) => a.supplierId === v);
        const packChanges = !!(was && (was.orderUnit || was.packSize));
        const old = p.supplierId && keep ? [{
          supplierId: p.supplierId, supplierCode: p.supplierCode, cost: p.cost,
          orderUnit: packChanges ? p.orderUnit : "", packSize: packChanges ? p.packSize : null,
        }] : [];
        return {
          supplierId: v,
          supplierCode: was ? was.supplierCode || "" : (p.supplierId ? "" : p.supplierCode),
          cost: was && was.cost !== null && was.cost !== undefined ? was.cost : p.cost,
          ...(packChanges ? { orderUnit: was.orderUnit || p.orderUnit, packSize: was.packSize || p.packSize } : {}),
          altSuppliers: [...old, ...alts.filter((a) => a.supplierId !== v)],
        };
      }
      // remove
      if (!suppliesProduct(p, v)) return null;
      if (p.supplierId !== v) return { altSuppliers: alts.filter((a) => a.supplierId !== v) };
      const [next, ...others] = alts;
      if (!next) return { supplierId: "", supplierCode: "" };
      const pc = !!(next.orderUnit || next.packSize);
      return {
        supplierId: next.supplierId, supplierCode: next.supplierCode || "",
        cost: next.cost !== null && next.cost !== undefined ? next.cost : p.cost,
        ...(pc ? { orderUnit: next.orderUnit || p.orderUnit, packSize: next.packSize || p.packSize } : {}),
        altSuppliers: others,
      };
    };

    const titles = { main: "Set the main supplier", alt: "Add other suppliers", remove: "Remove a supplier", category: "Change category" };
    const help = {
      main: "The usual supplier for these products. The cost stays as it is, unless this supplier's own price is already on file.",
      alt: "Tick every supplier these products can also be ordered from. Add their codes and prices later in each product.",
      remove: "Taken off these products. Where it's the main supplier, the first other supplier becomes the main one.",
      category: "Moves the products to this category.",
    };
    const already = (sid) => list.filter((p) => suppliesProduct(p, sid)).length;
    const picker = kind === "category"
      ? `<label class="lh-field"><span class="lh-label">Category</span><select class="fb-select" name="v">${INV_CATEGORIES.map((c) =>
          `<option value="${c.key}">${esc(c.label)}</option>`).join("")}</select></label>`
      : multi
        ? `<div class="lh-field"><span class="lh-label">Suppliers</span>
            <input type="search" class="fe-input inv-supfind" data-role="supfind" placeholder="Search suppliers" aria-label="Search suppliers" autocomplete="off" />
            <div class="inv-supticks">${choices.map((s) => {
              const n = already(s.id);
              return `<label class="fe-check" data-find="${esc(s.name.toLowerCase())}"><input type="checkbox" name="v" value="${esc(s.id)}" /> ${esc(s.name)}${
                n ? ` <small class="muted">(already on ${n === list.length ? "all" : n})</small>` : ""}</label>`;
            }).join("")}<p class="tb-none" data-role="nomatch" hidden>No suppliers match.</p></div></div>`
        : `<label class="lh-field"><span class="lh-label">Supplier</span><select class="fb-select" name="v">${choices.map((s) =>
            `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("")}</select></label>`;

    const dlg = openDialog("inv-dlg", `
      <form class="lh-form" novalidate>
        <div class="lh-dialog-head"><h3>${titles[kind]}: ${esc(many)}</h3><p>${help[kind]}</p></div>
        ${picker}
        ${kind === "main" ? '<label class="fe-check"><input type="checkbox" name="keep" checked /> Keep their current main supplier as an other supplier</label>' : ""}
        <p class="inv-hint" data-role="preview"></p>
        <p class="lh-error" role="alert" hidden></p>
        <div class="lh-actions">
          <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
          <button type="submit" class="lh-btn is-primary">Apply</button>
        </div>
      </form>`);
    const form = dlg.querySelector("form");
    const pv = dlg.querySelector('[data-role="preview"]');
    const err = dlg.querySelector(".lh-error");
    // Search suppliers: ticked ones always stay in view
    const find = dlg.querySelector('[data-role="supfind"]');
    if (find) {
      find.addEventListener("input", () => {
        const q = find.value.trim().toLowerCase();
        let any = false;
        dlg.querySelectorAll(".inv-supticks [data-find]").forEach((row) => {
          const ok = !q || row.dataset.find.includes(q) || row.querySelector("input").checked;
          row.hidden = !ok;
          if (ok) any = true;
        });
        dlg.querySelector('[data-role="nomatch"]').hidden = any;
      });
      find.addEventListener("keydown", (e) => { if (e.key === "Enter") e.preventDefault(); });
      find.focus();
    }
    const value = () => (multi
      ? [...form.querySelectorAll('[name="v"]:checked')].map((x) => x.value)
      : form.elements.v.value);
    const keepOn = () => !form.elements.keep || form.elements.keep.checked;
    const preview = () => {
      const v = value();
      if (multi && !v.length) { pv.textContent = "Tick one or more suppliers."; return; }
      const n = list.filter((p) => changeFor(p, v, keepOn())).length;
      const ticked = multi ? `${v.length} ticked · ` : "";
      pv.textContent = ticked + (!n ? "Nothing to change: they already have these suppliers."
        : n === list.length ? `All ${n} will change.` : `${n} will change · ${list.length - n} already set that way.`);
    };
    preview();
    form.addEventListener("change", preview);
    let busy = false;
    dlg.addEventListener("cancel", (e) => { if (busy) e.preventDefault(); });
    dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => { if (!busy) dlg.close(); });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const v = value();
      const keep = keepOn();
      if (multi && !v.length) { err.textContent = "Tick at least one supplier."; err.hidden = false; return; }
      if (!list.some((p) => changeFor(p, v, keep))) { dlg.close(); return; }
      err.hidden = true;
      busy = true;
      const btn = form.querySelector('[type="submit"]');
      btn.disabled = true;
      await runBulk(list, (p) => changeFor(p, v, keep), (d, t) => { btn.textContent = `Saving ${d} of ${t}…`; });
      busy = false;
      dlg.close();
    });
  }

  // Bulk: how often the selected products are counted at the opening count, and where
  function bulkCount(list, many) {
    const dlg = openDialog("inv-dlg", `
      <form class="lh-form" novalidate>
        <div class="lh-dialog-head"><h3>Opening count: ${esc(many)}</h3>
          <p>How often these are counted in Task Manager → Opening count, and where. Products due today show in today's count straight away.</p></div>
        <div class="inv-two">
          <label class="lh-field"><span class="lh-label">Count</span>
            <select class="fb-select" name="freq">${[["daily", "Every day"], ["weekly", "Once a week"], ["monthly", "Once a month"], ["never", "Not counted"]]
              .map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></label>
          <label class="lh-field" data-role="dayrow"><span class="lh-label">On</span>
            <select class="fb-select" name="day"></select></label>
          <label class="lh-field inv-span" data-role="whererow"><span class="lh-label">Count in</span>
            <select class="fb-select" name="where">
              <option value="">Keep each product's setting</option>
              <option value="both">Shelf and JT storage</option>
              <option value="shelf">Shelf only</option>
              <option value="jt">JT storage only</option>
            </select></label>
        </div>
        <p class="inv-hint" data-role="preview"></p>
        <p class="lh-error" role="alert" hidden></p>
        <div class="lh-actions">
          <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
          <button type="submit" class="lh-btn is-primary">Apply</button>
        </div>
      </form>`);
    const form = dlg.querySelector("form");
    const f = form.elements;
    const pv = dlg.querySelector('[data-role="preview"]');
    let dayFor = "";

    // The day list follows the frequency (weekly: Monday…Sunday, monthly: 1st…28th or the last day)
    const syncDay = () => {
      const freq = f.freq.value;
      dlg.querySelector('[data-role="dayrow"]').hidden = freq !== "weekly" && freq !== "monthly";
      dlg.querySelector('[data-role="whererow"]').hidden = freq === "never";
      if (dayFor === freq) return;
      const opts = freq === "weekly" ? [1, 2, 3, 4, 5, 6, 0].map((d) => [String(d), WEEKDAYS[d]])
        : freq === "monthly" ? [...Array.from({ length: 28 }, (_, i) => [String(i + 1), `The ${ordinal(i + 1)}`]), ["last", "The last day of the month"]] : [];
      f.day.innerHTML = opts.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join("");
      dayFor = freq;
    };

    const want = (p) => {
      const freq = f.freq.value;
      const hasDay = freq === "weekly" || freq === "monthly";
      return {
        countFreq: freq,
        countDay: hasDay ? f.day.value : null,
        countWhere: freq === "never" ? (p.countWhere || "both") : (f.where.value || p.countWhere || "both"),
      };
    };
    const changeFor = (p) => {
      const w = want(p);
      const same = (p.countFreq || "never") === w.countFreq
        && (w.countDay === null || String(p.countDay) === String(w.countDay))
        && (p.countWhere || "both") === w.countWhere;
      return same ? null : w;
    };
    const preview = () => {
      syncDay();
      const n = list.filter((p) => changeFor(p)).length;
      const freq = f.freq.value;
      const sample = { countFreq: freq, countDay: f.day.value, countWhere: f.where.value || "both" };
      const what = freq === "never" ? "They won't be counted." : `${countText(sample)}${f.where.value ? "" : " (where: as each product is set)"}.`;
      pv.textContent = `${what} ${!n ? "Nothing to change: they're already set that way."
        : n === list.length ? `All ${n} will change.` : `${n} will change · ${list.length - n} already set that way.`}`;
    };
    preview();
    form.addEventListener("change", preview);

    let busy = false;
    dlg.addEventListener("cancel", (e) => { if (busy) e.preventDefault(); });
    dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => { if (!busy) dlg.close(); });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!list.some((p) => changeFor(p))) { dlg.close(); return; }
      busy = true;
      const btn = form.querySelector('[type="submit"]');
      btn.disabled = true;
      await runBulk(list, changeFor, (d, t) => { btn.textContent = `Saving ${d} of ${t}…`; });
      busy = false;
      dlg.close();
    });
  }

  // Bulk: type in what's physically there now, as each product's starting point. An empty box = leave it as it is.
  function bulkStart(list, many) {
    const fields = []; // { p, loc, batch, expiry, have }
    const box = (f, label) => {
      const i = fields.push(f) - 1;
      return `<input class="fe-input inv-num" type="number" min="0" step="1" inputmode="numeric" data-sp="${i}"
        placeholder="${f.have}" aria-label="${esc(`${f.p.name}: ${label}`)}" />`;
    };
    const card = (p) => {
      const head = `<div class="inv-sp-name"><strong>${esc(p.name)}</strong><small>${esc(unitPlural(p.stockUnit))}</small></div>`;
      if (!p.tracked) {
        return `<div class="inv-sp">${head}<div class="inv-sp-locs">${LOCATIONS.map((l) => `
          <label class="inv-sp-loc"><span>${esc(l.label)}<small>Digital ${p.stock[l.key]}</small></span>
            ${box({ p, loc: l.key, batch: "", expiry: "", have: p.stock[l.key] }, l.label)}</label>`).join("")}</div></div>`;
      }
      const lots = lotsOf(p.id);
      const bn = batchName(p).toLowerCase();
      return `<div class="inv-sp">${head}${lots.length
        ? `<div class="inv-sp-locs">${lots.map((l) => `
            <label class="inv-sp-loc"><span>${esc(locLabel(l.loc))} · ${esc(batchText(p, l.batch))}<small>Exp ${esc(niceDate(l.expiry))} · digital ${l.qty}</small></span>
              ${box({ p, loc: l.loc, batch: l.batch, expiry: l.expiry, have: l.qty }, `${locLabel(l.loc)} ${batchText(p, l.batch)}`)}</label>`).join("")}</div>
          <small class="fe-note">Another ${esc(bn)} that isn't listed? Add it with Add stock in the product's window.</small>`
        : `<p class="tb-none">No stock recorded yet. Use Add stock in the product's window to enter each ${esc(bn)} with its expiry.</p>`}</div>`;
    };

    const dlg = openDialog("inv-dlg inv-spdlg", `
      <form class="lh-form" novalidate>
        <div class="lh-dialog-head"><h3>Set starting stock: ${esc(many)}</h3>
          <p>Type what's physically there now. Digital is set to that number, and each change is logged in Activity as “Starting stock set”.
            Leave a box empty to keep it as it is.</p></div>
        <div class="inv-sp-list">${list.map(card).join("")}</div>
        <p class="inv-hint" data-role="preview"></p>
        <p class="lh-error" role="alert" hidden></p>
        <div class="lh-actions">
          <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
          <button type="submit" class="lh-btn is-primary">Set starting stock</button>
        </div>
      </form>`);
    const form = dlg.querySelector("form");
    const pv = dlg.querySelector('[data-role="preview"]');
    const err = dlg.querySelector(".lh-error");
    const inputs = () => [...form.querySelectorAll("[data-sp]")];

    // What's been typed: null for an empty box
    const read = () => inputs().map((el) => {
      const raw = el.value.trim();
      if (raw === "") return null;
      const n = Number(raw);
      return { ...fields[Number(el.dataset.sp)], qty: n, bad: !Number.isInteger(n) || n < 0 };
    }).filter(Boolean);

    const preview = () => {
      inputs().forEach((el) => {
        const f = fields[Number(el.dataset.sp)];
        const v = el.value.trim();
        el.closest(".inv-sp-loc").classList.toggle("is-set", v !== "" && Number(v) !== f.have);
      });
      const typed = read();
      const ch = typed.filter((t) => !t.bad && t.qty !== t.have);
      const prods = new Set(ch.map((t) => t.p.id)).size;
      pv.textContent = !typed.length ? "Type the numbers you counted. Empty boxes stay as they are."
        : !ch.length ? "Everything typed already matches digital: nothing will change."
        : `${plural(ch.length, "change")} across ${plural(prods, "product")}.`;
    };
    preview();
    form.addEventListener("input", preview);

    // Enter moves to the next box instead of saving
    form.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || !e.target.matches("[data-sp]")) return;
      e.preventDefault();
      const all = inputs();
      const next = all[all.indexOf(e.target) + 1];
      if (next) { next.focus(); next.select(); } else form.querySelector('[type="submit"]').focus();
    });

    let busy = false;
    dlg.addEventListener("cancel", (e) => { if (busy) e.preventDefault(); });
    dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => { if (!busy) dlg.close(); });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      err.hidden = true;
      const typed = read();
      const bad = typed.find((t) => t.bad);
      if (bad) { err.textContent = `${bad.p.name}: enter a whole number of 0 or more.`; err.hidden = false; return; }
      const ch = typed.filter((t) => t.qty !== t.have);
      if (!ch.length) { err.textContent = "Nothing to change. Type a number that's different from digital."; err.hidden = false; return; }

      const byProduct = new Map();
      ch.forEach((t) => byProduct.set(t.p.id, [...(byProduct.get(t.p.id) || []), t]));
      const queue = [...byProduct.values()];
      const total = queue.length;
      let done = 0, places = 0;
      const failed = [];
      busy = true;
      const btn = form.querySelector('[type="submit"]');
      btn.disabled = true;
      await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
        while (queue.length) {
          const g = queue.shift();
          const p = g[0].p;
          try { places += await setStartingStock(p, g.map(({ loc, batch, expiry, qty }) => ({ loc, batch, expiry, qty })), staff); }
          catch (ex) { console.error("Starting stock failed:", p.name, ex); failed.push(p.name); }
          btn.textContent = `Saving ${++done} of ${total}…`;
        }
      }));
      busy = false;
      if (failed.length) {
        err.textContent = `Couldn't save: ${failed.slice(0, 3).join(", ")}${failed.length > 3 ? "…" : ""}. The others were saved. Try those again.`;
        err.hidden = false;
        btn.disabled = false;
        btn.textContent = "Set starting stock";
        await load();
        return;
      }
      dlg.close();
      showToast(`Starting stock set: ${plural(places, "change")} across ${plural(total, "product")}`);
      st.sel.clear();
      await load();
    });

    const first = form.querySelector("[data-sp]");
    if (first) first.focus();
  }

  // Rebuild from a count: what was there on a day, plus everything since = what should be there now
  // Base counts and rebuilding. Type what was there on a day: save it as the base count, or work out what should be there now.
  // fromBases: start from each product's saved base count instead.
  function rebuildDialog(list, many, { fromBases = false } = {}) {
    const today = dayKey();
    const bases = st.bases || new Map();
    const shared = [...new Set(list.map((p) => (bases.get(p.id) || {}).dateKey).filter(Boolean))];
    let fromKey = shared.length === 1 ? shared[0] : `${today.slice(0, 4)}-01-01`;
    const typed = new Map();          // "productId|loc" → what's typed
    const auto = new Set();           // boxes filled in for the chosen date (cleared when the date changes)
    let plan = null, busy = false, prefilled = "", lastPast = true;
    const dlg = openDialog("inv-dlg inv-spdlg inv-rbdlg", '<div class="lh-form" data-role="rb"></div>');
    const box = dlg.querySelector('[data-role="rb"]');
    dlg.addEventListener("cancel", (e) => { if (busy) e.preventDefault(); });
    const sgn = (v) => (v > 0 ? `+${fmtN(v)}` : v < 0 ? `−${fmtN(-v)}` : "0");
    const fetchRows = async (from) => {
      const res = await callApi({ action: "inventory", op: "invoiceLines", from, to: today });
      if (res.problem) throw new Error(res.problem);
      return res.rows || [];
    };

    // Empty boxes are filled from a base count saved for that day, then from an opening count that day
    async function prefill() {
      let fromBase = 0, fromCount = 0;
      list.forEach((p) => {
        const b = bases.get(p.id);
        if (!b || b.dateKey !== fromKey) return;
        LOCATIONS.forEach((l) => {
          const k = `${p.id}|${l.key}`;
          if (b[l.key] !== null && !typed.get(k)) { typed.set(k, String(b[l.key])); auto.add(k); fromBase++; }
        });
      });
      try {
        const counts = (await listCountsOn(fromKey)).filter((c) => c.kind === "opening")
          .sort((a, b) => (a.at ? a.at.getTime() : 0) - (b.at ? b.at.getTime() : 0));
        const byRef = new Map();
        counts.forEach((c) => c.lines.forEach((l) => { if (l.loc !== "kit") byRef.set(l.ref, l); }));   // the latest count of each spot
        const sum = new Map();
        byRef.forEach((l) => { const k = `${l.productId}|${l.loc}`; sum.set(k, (sum.get(k) || 0) + (Number(l.counted) || 0)); });
        list.forEach((p) => LOCATIONS.forEach((l) => {
          const k = `${p.id}|${l.key}`;
          if (sum.has(k) && !typed.get(k)) { typed.set(k, String(sum.get(k))); auto.add(k); fromCount++; }
        }));
      } catch (err) { console.warn("Opening count not read:", err); }
      const bits = [fromBase && `${plural(fromBase, "box")} from the saved base count`,
        fromCount && `${plural(fromCount, "box")} from the opening count on ${niceDate(fromKey)}`].filter(Boolean);
      prefilled = bits.length ? `Filled in ${bits.join(" and ")}. Check them.` : "";
      if (!plan) drawAsk();
    }

    function drawAsk(errMsg = "") {
      box.innerHTML = `
        <div class="lh-dialog-head"><h3>Base count: ${esc(many)}</h3>
          <p>Type what was physically there on a day you know, like a stocktake or the start of the year. Save it as each product's
            <strong>base count</strong> (stock doesn't change), or work out what should be there now: the base count, plus deliveries,
            Timely invoices, treatments, write-offs and returns since.</p></div>
        <label class="lh-field"><span class="lh-label">Counted on</span>
          <input type="date" name="from" value="${fromKey}" max="${today}" />
          <small class="fe-note"><strong>${esc(niceDate(fromKey))}</strong> (at the start of that day)</small></label>
        ${prefilled ? `<p class="inv-hint">${esc(prefilled)}</p>` : ""}
        <div class="inv-sp-list">${list.map((p) => {
          const b = bases.get(p.id);
          return `<div class="inv-sp">
          <div class="inv-sp-name"><strong>${esc(p.name)}</strong><small>${esc(unitPlural(p.stockUnit))}${p.tracked ? " · batch &amp; expiry" : ""}${
            b ? ` · base count ${esc(niceDate(b.dateKey))}` : ""}</small></div>
          <div class="inv-sp-locs">${LOCATIONS.map((l) => `<label class="inv-sp-loc"><span>${esc(l.label)}<small>on that day</small></span>
            <input class="fe-input inv-num" type="number" min="0" step="1" inputmode="numeric" placeholder="—"
              data-rb="${esc(p.id)}|${l.key}" value="${esc(typed.get(`${p.id}|${l.key}`) || "")}" /></label>`).join("")}</div></div>`;
        }).join("")}</div>
        <label class="fe-check"><input type="checkbox" name="past" checked /> Add deliveries recorded as “received before the portal”</label>
        <small class="fe-note">Leave a box empty to leave that place out. Enter moves to the next box.</small>
        <p class="lh-error" role="alert"${errMsg ? "" : " hidden"}>${esc(errMsg)}</p>
        <div class="lh-actions">
          <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
          <button type="button" class="lh-btn" data-act="savebase">Save as base count only</button>
          <button type="button" class="lh-btn is-primary" data-act="work">Work out what should be there now</button>
        </div>`;
    }

    function drawPlan(cfg) {
      const head = `<thead><tr><th>Where</th><th>Counted</th><th>Delivered</th><th>Sold</th><th>Used</th><th>Written off</th>
        <th>Other</th><th>Should be now</th><th>Digital now</th><th>Change</th></tr></thead>`;
      const card = (r, i) => {
        const any = Object.values(r.locs).some((x) => x.change);
        return `<section class="inv-rb">
          <div class="inv-rb-top">
            <label class="fe-check inv-rb-pick"><input type="checkbox" data-pick-rb="${i}"${any && !r.p.tracked ? " checked" : ""}${r.p.tracked ? " disabled" : ""} />
              <strong>${esc(r.p.name)}</strong> <small class="muted">· counted ${esc(niceDate(r.fromKey))}</small>${
              !any ? ' <span class="inv-flag is-info">Already right</span>' : ""}</label>
            <button type="button" class="lh-btn is-quiet" data-ledger="${i}">Day by day</button>
          </div>
          <table class="inv-table inv-rb-table">${head}<tbody>${Object.entries(r.locs).map(([loc, x]) => `<tr>
            <td>${esc(locLabel(loc))}</td><td>${x.start}</td><td>${sgn(x.received + x.pastIn)}${x.pastIn ? `<small> (${x.pastIn} before the portal)</small>` : ""}</td>
            <td>${sgn(x.sold + x.unapplied)}${x.unapplied ? `<small> (${-x.unapplied} not taken off yet)</small>` : ""}</td>
            <td>${sgn(x.used)}</td><td>${sgn(x.wasted)}</td><td>${sgn(x.other)}</td>
            <td><strong>${x.expected}</strong>${x.raw < 0 ? ' <small class="rp-neg">(came to less than 0)</small>' : ""}</td>
            <td>${x.now}</td><td><span class="inv-rb-chg is-${x.change < 0 ? "neg" : x.change > 0 ? "pos" : "zero"}">${sgn(x.change)}</span></td></tr>`).join("")}
          </tbody></table>
          ${r.p.tracked ? `<small class="fe-note">Batch &amp; expiry product: open it and use <strong>Count</strong> to set each batch to these totals.</small>` : ""}
          ${whyHtml(r)}
        </section>`;
      };
      const off = plan.rows.filter((r) => Object.values(r.locs).some((x) => x.change)).length;
      box.innerHTML = `
        <div class="lh-dialog-head"><h3>What should be there now</h3>
          <p>${plan.fromBases ? "From each product's base count" : `From what was counted on ${esc(niceDate(plan.fromKey))}`}, plus everything since.
            ${off ? `<strong>${plural(off, "product")}</strong> ${off === 1 ? "is" : "are"} off.` : "Everything matches. 👍"}
            Tick the ones to set digital to “Should be now”.</p></div>
        ${unlinkedHtml()}
        <div class="inv-rb-list">${plan.rows.map(card).join("") || '<p class="tb-none">Nothing to check.</p>'}</div>
        ${!cfg.startDate ? `<label class="fe-check"><input type="checkbox" name="setStart" checked />
          From now on, take invoice sales off stock automatically (sets the invoice start date to ${esc(niceDate(plan.fromKey))})</label>` : ""}
        <small class="fe-note">Do it when nothing's being sold or used, as stock that moves while you're looking at this isn't included.
          Invoice sales counted here are marked as already taken off, so an upload never takes them off twice.</small>
        <p class="lh-error" role="alert" hidden></p>
        <div class="lh-actions">
          ${plan.fromBases ? '<button type="button" class="lh-btn is-quiet" data-act="cancel">Close</button>'
            : '<button type="button" class="lh-btn is-quiet" data-act="back">← Change the counts</button>'}
          <button type="button" class="lh-btn is-primary" data-act="apply">Set digital</button>
        </div>`;
    }
        // Why digital isn't "should be": the parts always add up to the difference
    function whyHtml(r) {
      return Object.entries(r.locs).filter(([, x]) => x.change).map(([loc, x]) => {
        const parts = [];
        const d0 = x.digitalStart - x.start;
        if (d0) parts.push(`Digital was <b>${fmtN(x.digitalStart)}</b> at the start of ${esc(niceDate(r.fromKey))}, but ${fmtN(x.start)} were counted <b>(${sgn(d0)})</b>`);
        if (x.fix) parts.push(`<b>${sgn(x.fix)}</b> from corrections to digital since then: ${esc(x.fixes.slice(-4).map((f) =>
          `${f.label} ${sgn(f.n)} on ${niceDate(f.day)}${f.by ? ` by ${f.by}` : ""}${f.reason ? ` (${f.reason})` : ""}`).join("; "))}${x.fixes.length > 4 ? "…" : ""}`);
        if (x.early) parts.push(`<b>${sgn(x.early)}</b> entered since then for something that happened before that day`);
        if (x.unapplied) parts.push(`<b>${sgn(-x.unapplied)}</b>: ${plural(-x.unapplied, "invoice sale")} not taken off digital yet`);
        if (x.kept) parts.push(`<b>${sgn(-x.kept)}</b>: invoice sales counted by an earlier rebuild`);
        if (x.pastIn) parts.push(`<b>${sgn(-x.pastIn)}</b>: delivered before the portal, never added to digital`);
        if (x.raw < 0) parts.push(`Should be came to ${fmtN(x.raw)}, so it's shown as 0`);
        return `<div class="inv-rb-why"><strong>Why digital (${fmtN(x.now)}) isn't ${fmtN(x.expected)} in ${esc(locLabel(loc))}:</strong>
          <ul>${parts.map((t) => `<li>${t}</li>`).join("")}</ul></div>`;
      }).join("");
    }

        // Invoice names that aren't linked: the ones that look like these products first, each with a Link button
    function unlinkedHtml() {
      if (!plan.unlinked.length) return "";
      const mine = new Set(list.map((p) => p.id));
      plan.sugg = suggestInvoiceLinks(plan.unlinked, st.products);
      const near = plan.sugg.map((u, i) => ({ ...u, i }))
        .filter((u) => (u.product && mine.has(u.product.id)) || u.candidates.some((c) => mine.has(c.id)));
      const rest = plan.sugg.filter((u) => !near.some((x) => x.name === u.name));
      const pick = (u) => (u.product
        ? `<strong>${esc(u.product.name)}</strong>`
        : `<select class="fb-select" data-linkpick="${u.i}">${u.candidates.map((c) =>
            `<option value="${esc(c.id)}"${mine.has(c.id) ? " selected" : ""}>${esc(c.name)}</option>`).join("")}</select>`);
      return `<div class="inv-hint is-warn">
        ${near.length ? `<strong>${plural(near.length, "invoice name")} look${near.length === 1 ? "s" : ""} like ${list.length === 1 ? "this product" : "these products"}
          but ${near.length === 1 ? "isn't" : "aren't"} linked</strong>, so ${near.length === 1 ? "its" : "their"} sales aren't counted:
          <div class="inv-rb-links">${near.map((u) => `<div class="inv-rb-link">
            <span>“${esc(u.name)}” <small>(${plural(u.n, "sale")})</small> → ${pick(u)}</span>
            <button type="button" class="lh-btn" data-link="${u.i}">Link</button></div>`).join("")}</div>
          ${near.length > 1 ? '<button type="button" class="lh-btn is-primary" data-act="link-all">Link all of these</button>' : ""}` : ""}
        ${rest.length ? `<details class="inv-rb-more"${near.length ? "" : " open"}><summary>${plural(rest.length, "other invoice name")} not linked</summary>
          <p>${esc(rest.slice(0, 30).map((u) => `${u.name} (${u.n})${u.product ? ` → ${u.product.name}?` : ""}`).join(", "))}${rest.length > 30 ? "…" : ""}.
          Link them in <strong>Products → Invoice links</strong> if they're stock products.</p></details>` : ""}
        <small>Linking also means future invoice uploads take that product off the Shelf.</small></div>`;
    }

    async function linkNames(pairs, btn) {
      if (!pairs.length) return;
      busy = true;
      if (btn) { btn.disabled = true; btn.textContent = "Linking…"; }
      try {
        const cur = await getInvoiceSettings();
        const keys = new Set(pairs.map((x) => invoiceNameKey(x.name)));
        await saveInvoiceSettings({
          startDate: cur.startDate,
          links: [...cur.links.filter((l) => !keys.has(invoiceNameKey(l.name))), ...pairs],
        }, staff);
        showToast(`Linked ${plural(pairs.length, "invoice name")}. Checking again…`);
      } catch (ex) {
        console.error("Link failed:", ex);
        showToast(errText(ex, "Couldn't save the link. Try again."));
        busy = false;
        if (btn) { btn.disabled = false; btn.textContent = "Link"; }
        return;
      }
      busy = false;
      if (plan.fromBases) workBases(); else work(null);
    }

    const linkPair = (i) => {
      const u = plan.sugg && plan.sugg[i];
      if (!u) return null;
      const sel = box.querySelector(`[data-linkpick="${i}"]`);
      const productId = sel ? sel.value : u.product ? u.product.id : "";
      return productId ? { name: u.name, productId } : null;
    };

    function readCounted() {
      const counted = new Map();
      for (const p of list) {
        const c = { shelf: null, jt: null };
        for (const l of LOCATIONS) {
          const v = (typed.get(`${p.id}|${l.key}`) || "").trim();
          if (v === "") continue;
          const n = Number(v);
          if (!Number.isInteger(n) || n < 0) throw new Error(`${p.name}: enter a whole number of 0 or more.`);
          c[l.key] = n;
        }
        if (c.shelf !== null || c.jt !== null) counted.set(p.id, c);
      }
      if (!counted.size) throw new Error("Type what was there on that day for at least one product.");
      return counted;
    }

    async function saveBases(btn) {
      let counted;
      try { counted = readCounted(); } catch (ex) { drawAsk(ex.message); return; }
      busy = true;
      btn.disabled = true;
      const queue = list.filter((p) => counted.has(p.id));
      const total = queue.length;
      let done = 0;
      const failed = [];
      await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
        while (queue.length) {
          const p = queue.shift();
          try { await saveBaseCount(p, { dateKey: fromKey, ...counted.get(p.id) }, staff); }
          catch (ex) { console.error("Base count failed:", p.name, ex); failed.push(p.name); }
          btn.textContent = `Saving ${++done} of ${total}…`;
        }
      }));
      busy = false;
      if (failed.length) { drawAsk(`Couldn't save: ${failed.slice(0, 3).join(", ")}${failed.length > 3 ? "…" : ""}. Try again.`); return; }
      dlg.close();
      showToast(`Base count saved for ${plural(total, "product")} (${niceDate(fromKey)}). Stock wasn't changed.`);
      await load();
    }

    async function work(btn) {
      let counted;
      try { counted = readCounted(); } catch (ex) { drawAsk(ex.message); return; }
      const pastEl = box.querySelector('[name="past"]');
      const past = pastEl ? pastEl.checked : lastPast;
      lastPast = past;
      busy = true;
      if (btn) { btn.disabled = true; btn.textContent = "Adding it all up…"; }
      else box.querySelector(".inv-rb-list").innerHTML = '<div class="skeleton" style="height:160px;border-radius:12px"></div>';
      try {
        const [p2, cfg] = await Promise.all([
          fetchRows(fromKey).then((rows) => rebuildPlan({ fromKey, products: list, allProducts: st.products, counted, pos: st.pos, invoiceRows: rows, includePast: past })),
          getInvoiceSettings(),
        ]);
        plan = p2;
        drawPlan(cfg);
      } catch (ex) {
        console.error("Rebuild failed:", ex);
        drawAsk(errText(ex, "Couldn't work it out. Try again."));
      } finally { busy = false; }
    }

    async function workBases() {
      box.innerHTML = `<div class="lh-dialog-head"><h3>Checking against base counts…</h3>
        <p>Adding up everything since each product's base count.</p></div><div class="skeleton" style="height:220px;border-radius:12px"></div>`;
      busy = true;
      try {
        const [p2, cfg] = await Promise.all([
          planFromBases({ products: list, allProducts: st.products, pos: st.pos, bases, fetchInvoiceRows: fetchRows }),
          getInvoiceSettings(),
        ]);
        plan = { ...p2, fromBases: true };
        drawPlan(cfg);
      } catch (ex) {
        console.error("Base check failed:", ex);
        box.innerHTML = `<div class="tm-empty is-error">${esc(errText(ex, "Couldn't check them. Try again."))}</div>
          <div class="lh-actions"><button type="button" class="lh-btn" data-act="cancel">Close</button></div>`;
      } finally { busy = false; }
    }

    async function apply(btn) {
      const picked = [...box.querySelectorAll("[data-pick-rb]:checked")].map((cb) => plan.rows[Number(cb.dataset.pickRb)]);
      const err = box.querySelector(".lh-error");
      const setStart = box.querySelector('[name="setStart"]');
      if (!picked.length && !(setStart && setStart.checked)) { err.textContent = "Tick at least one product."; err.hidden = false; return; }
      busy = true;
      btn.disabled = true;
      let done = 0, places = 0, marked = 0;
      const failed = [];
      const queue = picked.slice();
      await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
        while (queue.length) {
          const r = queue.shift();
          try {
            const x = await applyRebuild(r, staff, r.fromKey);
            places += x.changed;
            marked += x.marked;
            // A rebuild from a typed count: that count becomes the product's base count
            if (!plan.fromBases) {
              await saveBaseCount(r.p, { dateKey: r.fromKey, shelf: r.locs.shelf ? r.locs.shelf.start : null,
                jt: r.locs.jt ? r.locs.jt.start : null, note: "Used to rebuild digital" }, staff);
            }
          } catch (ex) { console.error("Rebuild apply failed:", r.p.name, ex); failed.push(r.p.name); }
          btn.textContent = `Saving ${++done} of ${picked.length}…`;
        }
      }));
      if (setStart && setStart.checked) {
        try {
          const cur = await getInvoiceSettings();
          if (!cur.startDate) await saveInvoiceSettings({ startDate: plan.fromKey, links: cur.links }, staff);
        } catch (ex) { console.error("Invoice start date not saved:", ex); failed.push("the invoice start date"); }
      }
      busy = false;
      dlg.close();
      showToast(failed.length
        ? `Saved, except: ${failed.slice(0, 3).join(", ")}${failed.length > 3 ? "…" : ""}. Try those again.`
        : `Digital set: ${plural(places, "change")} across ${plural(picked.length, "product")}${marked ? `, ${plural(marked, "invoice sale")} marked as counted` : ""}.`);
      st.sel.clear();
      await load();
    }

    box.addEventListener("input", (e) => {
      if (e.target.dataset.rb) { typed.set(e.target.dataset.rb, e.target.value); auto.delete(e.target.dataset.rb); }
      if (e.target.name === "from" && /^\d{4}-\d{2}-\d{2}$/.test(e.target.value) && e.target.value <= today) {
        fromKey = e.target.value;
        auto.forEach((k) => typed.delete(k));   // numbers you typed yourself stay
        auto.clear();
        prefill();
      }
    });
    box.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || !e.target.dataset.rb) return;
      e.preventDefault();
      const all = [...box.querySelectorAll("[data-rb]")];
      const next = all[all.indexOf(e.target) + 1];
      if (next) { next.focus(); next.select(); }
    });
    box.addEventListener("click", (e) => {
      const lk = e.target.closest("[data-link]");
      if (lk && plan && !busy) { const pr = linkPair(Number(lk.dataset.link)); if (pr) linkNames([pr], lk); return; }
      if (e.target.closest('[data-act="link-all"]') && plan && !busy) {
        const btns = [...box.querySelectorAll("[data-link]")];
        linkNames(btns.map((b) => linkPair(Number(b.dataset.link))).filter(Boolean), e.target.closest('[data-act="link-all"]'));
        return;
      }
      const lg = e.target.closest("[data-ledger]");
      if (lg && plan) {
        const r = plan.rows[Number(lg.dataset.ledger)];
        if (r) ledgerDialog(r.p, { fromKey: r.fromKey, start: {
          shelf: r.locs.shelf ? r.locs.shelf.start : null, jt: r.locs.jt ? r.locs.jt.start : null } });
        return;
      }
      const a = e.target.closest("[data-act]");
      if (!a || busy) return;
      if (a.dataset.act === "cancel") dlg.close();
      else if (a.dataset.act === "savebase") saveBases(a);
      else if (a.dataset.act === "work") work(a);
      else if (a.dataset.act === "back") { plan = null; drawAsk(); }
      else if (a.dataset.act === "apply") apply(a);
    });

    if (fromBases) workBases();
    else { drawAsk(); prefill(); }
  }

  // Day by day: one product from a starting point to today. Where did it stop matching?
  // start: { shelf, jt } typed or from a rebuild (otherwise the base count, or digital that day)
  function ledgerDialog(p, { fromKey: fk = "", start = null } = {}) {
    const today = dayKey();
    const base = st.bases.get(p.id) || null;
    const s = {
      fromKey: fk || (base ? base.dateKey : dayKey(new Date(Date.now() - 30 * 864e5))),
      source: start ? "given" : base ? "base" : "digital",
      loc: p.stock.jt > 0 && !p.stock.shelf ? "jt" : "shelf",
      quiet: false, open: new Set(), data: null, busy: false, err: "",
    };
    let givenKey = s.fromKey;
    const rowsCache = new Map();
    const dlg = openDialog("inv-dlg inv-lgdlg", '<div class="lh-form" data-role="lg"></div>');
    const box = dlg.querySelector('[data-role="lg"]');
    const sgn = (v) => (v > 0 ? `+${fmtN(v)}` : v < 0 ? `−${fmtN(-v)}` : "");
    const dayLabel = (k) => { const [y, m, d] = k.split("-").map(Number);
      return new Date(y, m - 1, d).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" }); };
    const timeOf = (d) => (d ? d.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" }) : "");

    const startFor = () => (s.source === "given" ? start
      : s.source === "base" && base && base.dateKey === s.fromKey ? { shelf: base.shelf, jt: base.jt } : null);

    async function run() {
      s.busy = true; s.err = ""; draw();
      try {
        if (!rowsCache.has(s.fromKey)) {
          const res = await callApi({ action: "inventory", op: "invoiceLines", from: s.fromKey, to: today });
          if (res.problem) throw new Error(res.problem);
          rowsCache.set(s.fromKey, res.rows || []);
        }
        s.data = await productLedger({ product: p, fromKey: s.fromKey, start: startFor(), invoiceRows: rowsCache.get(s.fromKey),
          allProducts: st.products, pos: st.pos });
      } catch (ex) {
        console.error("Day by day failed:", ex);
        s.err = errText(ex, "Couldn't work it out. Try again.");
        s.data = null;
      }
      s.busy = false;
      draw();
    }

    function eventsHtml(x, loc) {
      const L = x.locs[loc];
      const list = x.events.filter((e) => e.lines.some((l) => l.loc === loc));
      const items = list.map((e) => {
        const n = e.lines.filter((l) => l.loc === loc).reduce((a, l) => a + l.delta, 0);
        return { at: e.at, html: `<li class="is-${e.kind}"><span class="inv-lg-t">${esc(timeOf(e.at)) || "—"}</span>
          <span><strong>${esc(e.label)}</strong> <b class="inv-lg-n ${n < 0 ? "is-neg" : "is-pos"}">${sgn(n) || "0"}</b>${
            e.kind === "fix" ? ' <span class="inv-flag">Digital corrected</span>' : ""}${
            e.kind === "unsold" ? ` <span class="inv-flag is-warn">${e.offStock ? "Never came off digital" : "Not taken off stock yet"}</span>` : ""}${
            e.undone ? ' <span class="inv-flag">Undone</span>' : ""}${
            e.entered ? ` <span class="inv-flag is-info">Entered ${esc(niceDate(e.entered))}</span>` : ""}
            <small>${esc([e.note, e.by].filter(Boolean).join(" · "))}</small></span></li>` };
      });
      const c = L.count;
      if (c) {
        const i = items.findIndex((it) => !it.at || it.at > c.at);
        items.splice(i < 0 ? items.length : i, 0, { html: `<li class="is-count"><span class="inv-lg-t">${esc(timeOf(c.at))}</span>
          <span><strong>Opening count${c.by ? ` by ${esc(c.by)}` : ""}: ${c.counted}</strong>
          <small>Should have been ${fmtN(c.expected)} at that moment · digital said ${c.system}${
            c.diff ? ` · <b class="${c.diff < 0 ? "rp-neg" : ""}">${sgn(c.diff)}</b>` : " · matched"}</small></span></li>` });
      }
      return items.length ? `<ul class="inv-lg-ev">${items.map((it) => it.html).join("")}</ul>` : '<p class="tb-none">Nothing happened this day.</p>';
    }

    function draw() {
      const loc = s.loc;
      const baseOk = base && base.dateKey === s.fromKey;
      const srcItems = [
        ...(s.source === "given" && s.fromKey === givenKey ? [["given", "A count"]] : []),
        ...(baseOk ? [["base", "Base count"]] : []),
        ["digital", "Digital that day"],
      ];
      const head = `
        <div class="inv-pd-head"><div><h3>Day by day: ${esc(p.name)}</h3>
          <p class="muted">What should have been there each day, next to digital and the opening counts. Click a day to see what happened.</p></div>
          <button type="button" class="ib-tool" data-act="close" aria-label="Close" title="Close">×</button></div>
        <div class="inv-tools inv-lg-tools">
          <label class="lh-field"><span class="lh-label">From</span><input type="date" name="from" value="${s.fromKey}" max="${today}" />
            <small class="fe-note">${esc(niceDate(s.fromKey))}</small></label>
          <div class="lh-field"><span class="lh-label">Start from</span>${seg("lg-src", srcItems, s.source)}</div>
          <div class="lh-field"><span class="lh-label">Where</span>${seg("lg-loc", LOCATIONS.map((l) => [l.key, l.label]), loc)}</div>
          <label class="fe-check"><input type="checkbox" name="quiet"${s.quiet ? " checked" : ""} /> Show quiet days</label>
        </div>
        ${base && !baseOk ? `<p class="inv-hint">This product's base count is on ${esc(niceDate(base.dateKey))}.
          <button type="button" class="rc-link" data-act="use-base">Start from it</button></p>` : ""}`;

      if (s.busy) { box.innerHTML = `${head}<div class="skeleton" style="height:300px;border-radius:12px"></div>`; return; }
      if (s.err || !s.data) { box.innerHTML = `${head}<div class="tm-empty is-error">${esc(s.err || "Nothing to show.")}</div>`; return; }

      const d = s.data;
      const tot = (k) => d.days.reduce((a, x) => a + x.locs[loc][k], 0);
      const last = d.days[d.days.length - 1].locs[loc];
      const unsoldN = -tot("unsold");
      const diffs = d.days.filter((x) => x.locs[loc].count && x.locs[loc].count.diff);
      const counted = d.days.filter((x) => x.locs[loc].count).length;
      const gap = last.digital - last.end;
      const first = diffs[0] || null;
      const fc = first ? first.locs[loc].count : null;

      // Delivered, Moved and Sold always show (so "nothing came in" is plain to see); the rest only when used
      const has = (k) => d.days.some((x) => x.locs[loc][k]);
      const cols = [["received", "Delivered"], ["moved", "Moved"], ["sold", "Sold"], ["used", "Used"], ["wasted", "Written off"], ["other", "Other"]]
        .filter(([k]) => ["received", "moved", "sold"].includes(k) || has(k));
      const span = 6 + cols.length;

      // Where the difference changed: each opening count whose difference isn't the same as the count before it
      const jumps = [];
      let prevC = null;
      d.days.forEach((x) => {
        const c = x.locs[loc].count;
        if (!c) return;
        const was = prevC ? prevC.c.diff : 0;
        if (c.diff !== was) jumps.push({ from: prevC, to: { key: x.key, c }, change: c.diff - was });
        prevC = { key: x.key, c };
      });
      const jumpAt = new Map(jumps.map((j) => [j.to.key, j.change]));
      // What was recorded between the two counts (split the same way as Should be: timed entries by their time, the rest after)
      const between = (j) => d.days.filter((x) => (!j.from || x.key >= j.from.key) && x.key <= j.to.key).flatMap((x) => x.events.filter((e) => {
        if (!e.lines.some((l) => l.loc === loc)) return false;
        if (j.from && x.key === j.from.key && e.timed && e.at < j.from.c.at) return false;
        if (x.key === j.to.key && !(e.timed && e.at < j.to.c.at)) return false;
        return true;
      }));
      const KIND = { received: "delivered", moved: "moved", sold: "sold", unsold: "sold (never off digital)", used: "used",
        wasted: "written off", other: "other", fix: "digital corrected" };
      const focusHtml = !jumps.length ? "" : `<div class="inv-lg-focus"><h4>Where the difference changed <small>(biggest first)</small></h4><ol>${
        jumps.map((j, i) => ({ j, i })).sort((a, b) => Math.abs(b.j.change) - Math.abs(a.j.change)).slice(0, 6).map(({ j, i }) => {
          const sums = {};
          between(j).forEach((e) => {
            sums[e.kind] = (sums[e.kind] || 0) + e.lines.filter((l) => l.loc === loc).reduce((a, l) => a + l.delta, 0);
          });
          const rec = Object.entries(sums).filter(([, n]) => n).map(([k, n]) => `${KIND[k] || k} ${sgn(n)}`).join(", ") || "nothing";
          const back = i > 0 && jumps[i - 1].change === -j.change;
          const hint = back ? `This cancels the ${sgn(jumps[i - 1].change)} before it, so one of those two counts was probably wrong.`
            : j.change > 0 ? "More was there than recorded. Look for a delivery not received in the portal, stock moved from JT storage without recording it, a return put back, or an earlier count that was too low."
            : "Less was there than recorded. Look for a sale or treatment not recorded (or recorded on another product), stock taken into a kit or moved without recording it, or an earlier count that was too high.";
          const leads = j.change > 0 ? [
            ...d.dockets.filter((k) => !k.date || k.date <= j.to.key).map((k) => `Docket${k.supplier ? ` from ${k.supplier}` : ""}${
              k.date ? ` dated ${niceDate(k.date)}` : ""}: ${k.qty}${k.unit ? ` ${k.unit}` : ""}, not received yet`),
            ...d.waiting.map((po) => `${po.number} is still waiting for ${po.left}`),
          ].slice(0, 3) : [];
          return `<li class="is-${j.change > 0 ? "up" : "down"}"><b>${sgn(j.change)}</b>
            <div><strong>${j.from ? `Between ${esc(dayLabel(j.from.key))} and ${esc(dayLabel(j.to.key))}` : `Before ${esc(dayLabel(j.to.key))}`}</strong>
              <small>Counted ${j.from ? `${j.from.c.counted} → ` : ""}${j.to.c.counted} · recorded in between: ${esc(rec)}</small>
              <small>${esc(hint)}</small>
              ${leads.map((t) => `<small class="inv-lg-lead">${esc(t)}</small>`).join("")}
              <button type="button" class="rc-link" data-jump="${j.to.key}" data-from="${j.from ? j.from.key : ""}">Show these days</button></div></li>`;
        }).join("")}</ol></div>`;
      const cell = (L, k) => (k === "sold"
        ? `${sgn(L.sold + L.unsold)}${L.unsold ? '<small title="Not taken off stock yet">*</small>' : ""}` : sgn(L[k]));

      // Quiet days are folded away (the first and last day always show)
      let skipped = 0;
      const rows = [];
      const flush = () => { if (skipped) rows.push(`<tr class="inv-lg-gap"><td colspan="${span}">${plural(skipped, "quiet day")}</td></tr>`); skipped = 0; };
      d.days.forEach((x, i) => {
        const L = x.locs[loc];
        if (!s.quiet && L.quiet && i && i !== d.days.length - 1) { skipped++; return; }
        flush();
        const c = L.count;
        const isOpen = s.open.has(x.key);
        rows.push(`<tr class="inv-lg-row${c && c.diff ? " is-diff" : ""}${jumpAt.has(x.key) ? " is-jump" : ""}${isOpen ? " is-open" : ""}" data-day="${x.key}">
          <td>${esc(dayLabel(x.key))}</td><td>${fmtN(L.start)}</td>
          ${cols.map(([k]) => `<td>${cell(L, k)}</td>`).join("")}
          <td><strong${L.end < 0 ? ' class="rp-neg" title="Less than 0: more went out than was recorded coming in"' : ""}>${fmtN(L.end)}</strong></td>
          <td class="${L.digital !== L.end ? "is-off" : ""}">${fmtN(L.digital)}${L.fix ? ` <small>(${sgn(L.fix)} fixed)</small>` : ""}</td>
          <td>${c ? c.counted : ""}</td>
          <td>${c ? `<span class="inv-rb-chg is-${c.diff < 0 ? "neg" : c.diff > 0 ? "pos" : "zero"}">${c.diff ? sgn(c.diff) : "✓"}</span>` : ""}${
            jumpAt.has(x.key) ? `<small class="inv-lg-chg">${sgn(jumpAt.get(x.key))} here</small>` : ""}</td></tr>
          ${isOpen ? `<tr class="inv-lg-detail"><td colspan="${span}">${eventsHtml(x, loc)}</td></tr>` : ""}`);
      });
      flush();

      const pill = (label, v, cls = "") => `<span class="inv-lg-pill ${cls}"><b>${esc(String(v))}</b> ${esc(label)}</span>`;
      box.innerHTML = `${head}
        <div class="inv-lg-sum">
          ${pill(d.source[loc] === "counted" ? "counted at the start" : "digital at the start", fmtN(d.startAt[loc]))}
          ${pill("delivered", sgn(tot("received")) || "0")}
          ${tot("moved") ? pill("moved (JT storage ⇄ Shelf)", sgn(tot("moved"))) : ""}
          ${pill(unsoldN ? `sold (${unsoldN} never off digital)` : "sold", sgn(tot("sold") + tot("unsold")) || "0")}
          ${tot("used") ? pill("used", sgn(tot("used"))) : ""}
          ${tot("wasted") ? pill("written off", sgn(tot("wasted"))) : ""}
          ${tot("other") ? pill("other", sgn(tot("other"))) : ""}
          <span class="inv-lg-eq">=</span>
          ${pill("should be now", fmtN(last.end), "is-strong")}
          ${pill("digital now", fmtN(last.digital), gap ? "is-warn" : "is-strong")}
        </div>
        <p class="inv-hint${diffs.length ? " is-warn" : ""}">${first
          ? `<strong>${plural(diffs.length, "opening count")} didn't match</strong> what should have been there. The first was
             ${esc(dayLabel(first.key))}: counted ${fc.counted}, should have been ${fmtN(fc.expected)} (${sgn(fc.diff)}).
             <button type="button" class="rc-link" data-jump="${first.key}">Show it</button>
             ${s.source === "digital" && d.source[loc] === "digital"
               ? ` · If digital was wrong from the start, <button type="button" class="rc-link" data-act="from-count" data-day="${first.key}">start from this count instead</button>.` : ""}`
          : counted ? "Every opening count in this period matched what should have been there. 👍" : "No opening counts in this period."}
          ${gap ? ` Digital is ${sgn(gap)} against what should be there now.` : ""}</p>
        ${focusHtml}
        <div class="inv-lg-scroll"><table class="inv-table inv-lg-table">
          <thead><tr><th>Day</th><th>Start</th>${cols.map(([, l]) => `<th>${esc(l)}</th>`).join("")}
            <th>Should be</th><th>Digital</th><th>Counted</th><th>Difference</th></tr></thead>
          <tbody>${rows.join("")}</tbody>
          <tfoot><tr><td>Total</td><td>${fmtN(d.startAt[loc])}</td>${cols.map(([k]) =>
            `<td>${(k === "sold" ? sgn(tot("sold") + tot("unsold")) : sgn(tot(k))) || "0"}</td>`).join("")}
            <td>${fmtN(last.end)}</td><td>${fmtN(last.digital)}</td><td></td><td></td></tr></tfoot></table></div>
        <small class="fe-note">Start is the start of the day. Delivered is stock received; Moved is stock moved between JT storage and the Shelf.
          Difference compares the opening count with what should have been there when it was counted.
          Corrections (counts, starting stock, investigations) change Digital but not Should be.${unsoldN
            ? " * includes sales that never came off digital (the Shelf showed none, or they were cleared without changing stock)." : ""}</small>`;
    }
    box.addEventListener("click", (e) => {
      if (e.target.closest('[data-act="close"]')) { dlg.close(); return; }
      if (s.busy) return;
      if (e.target.closest('[data-act="use-base"]')) { s.fromKey = base.dateKey; s.source = "base"; run(); return; }
      const fcBtn = e.target.closest('[data-act="from-count"]');
      if (fcBtn && s.data) {
        // That morning's count, less anything that moved before it, is what was there at the start of that day
        const x = s.data.days.find((dd) => dd.key === fcBtn.dataset.day);
        const c = x && x.locs[s.loc].count;
        if (!c) return;
        start = { shelf: null, jt: null, [s.loc]: Math.max(0, c.counted - (c.before || 0)) };
        s.fromKey = x.key;
        givenKey = x.key;
        s.source = "given";
        s.open.clear();
        run();
        return;
      }
      const j = e.target.closest("[data-jump]");
      if (j) {
        s.open.add(j.dataset.jump);
        if (j.dataset.from) s.open.add(j.dataset.from);
        draw();
        const row = box.querySelector(`[data-day="${j.dataset.jump}"]`);
        if (row) row.scrollIntoView({ behavior: "smooth", block: "center" });
        return;
      }
      const r = e.target.closest("tr[data-day]");
      if (r) { const k = r.dataset.day; if (s.open.has(k)) s.open.delete(k); else s.open.add(k); draw(); }
    });
    box.addEventListener("change", (e) => {
      const t = e.target;
      if (t.name === "from" && /^\d{4}-\d{2}-\d{2}$/.test(t.value) && t.value <= today) {
        s.fromKey = t.value;
        s.source = s.source === "given" && s.fromKey === givenKey ? "given" : base && base.dateKey === s.fromKey ? "base" : "digital";
        s.open.clear();
        run();
      } else if (t.name === "lg-src") { s.source = t.value; run(); }
      else if (t.name === "lg-loc") { s.loc = t.value; s.open.clear(); draw(); }
      else if (t.name === "quiet") { s.quiet = t.checked; draw(); }
    });
    run();
  }
  /* ---------- Places: rooms, machines and other spots stock is kept (all part of the Shelf) ---------- */
  const plGroup = (x) => (x.kind === "room" ? "room" : x.kind === "machine" ? `m:${x.room}` : "other");
  const syncPlBar = () => {
    const bar = body.querySelector('[data-role="plbar"]');
    if (bar) bar.hidden = JSON.stringify(st.placesDraft) === JSON.stringify(st.places);
  };
  function renderPlaces() {
    if (!st.placesDraft) st.placesDraft = st.places.map((x) => ({ ...x }));
    const list = st.placesDraft;
    const edit = canManage;
    const held = new Map();   // place id → { products, units }
    st.lots.forEach((l) => {
      if (l.loc !== "shelf" || !l.place) return;
      const h = held.get(l.place) || { products: new Set(), units: 0 };
      h.products.add(l.productId);
      h.units += l.qty;
      held.set(l.place, h);
    });
    const rooms = list.filter((x) => x.kind === "room");
    const chk = (x, k, label) => `<label class="fe-check pl-opt"><input type="checkbox" data-plf="${k}"${x[k] ? " checked" : ""}${
      edit ? "" : " disabled"} /> ${label}</label>`;
    const row = (x) => {
      const i = list.indexOf(x);
      const h = held.get(x.id);
      const what = h ? `${plural(h.products.size, "product")} · ${plural(h.units, "item")} here` : "Nothing kept here yet";
      return `<div class="pl-row is-${x.kind}${x.active ? "" : " is-off"}" data-pl="${i}">
        <svg class="pl-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PL_SVG[x.kind]}</svg>
        <div class="pl-main">${edit ? `<input class="fe-input pl-name" data-plf="name" maxlength="60" value="${esc(x.name)}" aria-label="Name" />`
          : `<strong>${esc(x.name)}</strong>`}<small>${esc(`${PLACE_KINDS[x.kind]} · ${what}`)}</small></div>
        ${x.kind === "machine" ? `<label class="pl-opt"><span>In</span>${edit
          ? `<select class="fb-select" data-plf="room"><option value="">Choose a room…</option>${rooms.map((r) =>
              `<option value="${esc(r.id)}"${r.id === x.room ? " selected" : ""}>${esc(r.name)}</option>`).join("")}</select>`
          : `<strong>${esc(x.room ? placeName(list, x.room) : "No room yet")}</strong>`}</label>` : ""}
        ${chk(x, "count", "Counted")}
        ${x.kind === "retail" ? chk(x, "sales", "Sales come from here") : ""}
        ${chk(x, "active", "In use")}
        ${edit ? `<span class="pl-mv"><button type="button" class="ib-tool" data-plmv="-1" aria-label="Move up" title="Move up">▲</button>
          <button type="button" class="ib-tool" data-plmv="1" aria-label="Move down" title="Move down">▼</button></span>` : ""}
      </div>`;
    };
    const loose = list.filter((m) => m.kind === "machine" && !rooms.some((r) => r.id === m.room));
    const others = list.filter((x) => x.kind === "facility" || x.kind === "retail");
    body.innerHTML = `
      <div class="pl-intro">
        <div><h3>Places</h3><p class="muted">The rooms, machines and other spots stock is kept in around the clinic. Everything in a
          place is still part of the Shelf total. <strong>Counted</strong> puts a place in the opening count. <strong>Sales come from here</strong>
          lets Timely sales take stock from that display before the Main shelf.</p></div>
        ${edit ? `<div class="pl-add"><button type="button" class="lh-btn" data-pladd="room">+ Room</button>
          <button type="button" class="lh-btn" data-pladd="machine">+ Machine</button>
          <button type="button" class="lh-btn" data-pladd="facility">+ Other place</button></div>` : ""}
      </div>
      <section class="pl-group"><h4>Treatment rooms <em>${rooms.length}</em></h4>
        ${rooms.map((r) => `<div class="pl-room">${row(r)}${list.filter((m) => m.kind === "machine" && m.room === r.id).map(row).join("")}</div>`).join("")
          || '<p class="tb-none">No rooms yet.</p>'}</section>
      ${loose.length ? `<section class="pl-group"><h4>Machines without a room <em>${loose.length}</em></h4>
        <p class="inv-hint">Choose the room each machine is in. It moves under that room, and its consumables are counted with it.</p>
        ${loose.map(row).join("")}</section>` : ""}
      <section class="pl-group"><h4>Other places <em>${others.length}</em></h4>
        ${others.map(row).join("") || '<p class="tb-none">None yet.</p>'}</section>
      ${edit ? `<div class="inv-quickbar pl-bar" data-role="plbar" hidden><span>Changes not saved yet</span><span class="inv-spacer"></span>
        <button type="button" class="lh-btn is-quiet" data-act="pl-discard">Discard</button>
        <button type="button" class="lh-btn is-primary" data-act="pl-save">Save places</button></div>` : ""}`;
    syncPlBar();
  }
  function addPlace(kind) {
    const list = st.placesDraft;
    const name = kind === "room" ? `Room ${list.filter((x) => x.kind === "room").length + 1}` : kind === "machine" ? "New machine" : "New place";
    list.push({ id: newPlaceId(name, list), name, kind, room: "", active: true, count: kind !== "facility", sales: false });
    renderPlaces();
    const el = body.querySelector(`[data-pl="${list.length - 1}"] [data-plf="name"]`);
    if (el) { el.focus(); el.select(); }
  }
  // ▲ ▼ swap with the next place in the same group (rooms, one room's machines, or the other places)
  function movePlace(i, dir) {
    const list = st.placesDraft;
    const g = plGroup(list[i]);
    let j = i + dir;
    while (j >= 0 && j < list.length && plGroup(list[j]) !== g) j += dir;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    renderPlaces();
  }
  async function savePlacesNow(btn) {
    const list = st.placesDraft;
    const held = new Set(st.lots.filter((l) => l.loc === "shelf" && l.place && l.qty > 0).map((l) => l.place));
    const busy = list.find((x) => !x.active && held.has(x.id));
    if (busy) { showToast(`${busy.name} still has stock. Move it to another place first, then switch it off.`); return; }
    const blind = list.filter((x) => x.active && !x.count && held.has(x.id));
    if (blind.length && !(await confirmDialog({
      title: "Holding stock, but not counted",
      message: `${blind.map((x) => x.name).join(", ")} won't be in the opening count, so the stock kept there isn't checked.`,
      confirmLabel: "Save anyway", tone: "warning",
    }))) return;
    btn.disabled = true;
    btn.textContent = "Saving…";
    try {
      await savePlaces(list, staff);
      st.places = list.map((x) => ({ ...x }));
      st.placesDraft = null;
      PLACE_NAMES = new Map(st.places.map((x) => [x.id, x.name]));
      showToast("Places saved");
      renderPlaces();
    } catch (err) {
      console.error("Save places failed:", err);
      showToast(errText(err, "Couldn't save. Try again."));
      btn.disabled = false;
      btn.textContent = "Save places";
    }
  }

  /* ---------- Room top-ups: what Reception moves from the Main shelf into each room or machine ---------- */
  const topups = () => topUpPlan({ products: st.products, lots: st.lots, places: st.places, levels: st.levels, flags: st.flags });
  // Room top-ups and Machines: an icon in the tab's outline style
  const tuIcon = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  function renderTopups() {
    const groups = topups();
    const mGroups = machines();
    const anyLevels = Object.keys(st.levels).length > 0;
    const itemsN = groups.reduce((a, g) => a + g.items.length, 0);
    const flaggedN = groups.reduce((a, g) => a + g.items.filter((x) => x.flag).length, 0);
    const mAlerts = mGroups.reduce((a, g) => a + g.items.filter(machineAlert).length, 0);
    const stat = (n, label, tone) => `<div class="tu-stat${n ? ` is-${tone}` : ""}"><b>${n}</b><span>${esc(label)}</span></div>`;

    // − n + : nudges the number without typing
    const step = (attr, value, label, off) => `<span class="tu-step">
      <button type="button" data-tustep="-1" aria-label="${esc(`One less: ${label}`)}"${off}>−</button>
      <input class="fe-input inv-num" type="number" min="0" step="1" inputmode="numeric" ${attr} value="${value || ""}" placeholder="0"${off} aria-label="${esc(label)}" />
      <button type="button" data-tustep="1" aria-label="${esc(`One more: ${label}`)}"${off}>+</button></span>`;
    // Boxed products (e.g. 50 vials in a box): suggested in whole boxes, the way it's handed over
    const tuQty = (g, x, u) => {
      const per = Math.max(1, parseInt(x.p.packSize, 10) || 1);
      const off = x.main ? "" : " disabled";
      if (per < 2) return `<div class="tu-q">${step("data-tuqty", x.qty, `How many ${u} moved to ${g.place.name}`, off)}<span>${esc(u)}</span></div>`;
      const ou = unitPlural(x.p.orderUnit || "box");
      const b = Math.min(Math.ceil(x.need / per), Math.floor(x.main / per));
      const l = b ? 0 : Math.min(x.need, x.main);
      return `<div class="tu-q">${step("data-tub", b, `Full ${ou} moved to ${g.place.name}`, off)}<span>${esc(ou)} +</span>
        <input class="fe-input inv-num tu-loose" type="number" min="0" step="1" inputmode="numeric" data-tul value="${l || ""}" placeholder="0"${off}
          aria-label="${esc(`Loose ${u} moved to ${g.place.name}`)}" /><span>${esc(u)}</span></div>`;
    };
    const row = (g, x) => {
      const u = unitPlural(x.p.stockUnit);
      const lv = x.level;
      const pct = lv ? Math.min(100, Math.round((x.have / lv.par) * 100)) : 0;
      const at = lv ? Math.min(100, Math.round((lv.min / lv.par) * 100)) : 0;
      const bx = boxText(x.p, x.main);
      return `<div class="tu-item${x.main ? "" : " is-none"}" data-tup="${esc(x.p.id)}" data-tupl="${esc(g.place.id)}">
        <div class="tu-item-top">
          <div class="tu-item-name"><strong>${esc(x.p.name)}</strong>
            <small>${esc([x.main ? `${MAIN_SHELF}: ${x.main}${bx ? ` (${bx})` : ""}` : "",
              lv ? `top up at ${lv.min} or below` : "No level set"].filter(Boolean).join(" · "))}</small></div>
          <div class="tu-hv"><b>${x.have}</b><small>${lv ? `of ${lv.par}` : "there now"}</small></div>
        </div>
        ${lv ? `<div class="tu-gauge" title="${esc(`${x.have} there · keeps ${lv.par} · top up at ${lv.min} or below`)}"><i style="width:${pct}%"></i><b style="left:${at}%"></b></div>` : ""}
        ${x.flag || !x.main ? `<div class="tu-flags">
          ${x.flag ? `<span class="inv-flag is-warn" title="${esc(`Last on ${when(x.flag.at)}`)}">Found empty on ${esc(plural(x.flag.times, "treatment record"))}</span>` : ""}
          ${x.main ? "" : `<span class="inv-flag is-bad">None on the Main shelf</span>${canRequest
            ? ` <a class="rc-link" href="#/tasks/order/${encodeURIComponent(x.p.id)}">Order more</a>` : ""}`}</div>` : ""}
        <div class="tu-act">${tuQty(g, x, u)}
          <button type="button" class="lh-btn is-primary tu-move" data-tumove${x.main ? "" : " disabled"}>Moved</button></div>
      </div>`;
    };
    const card = (g) => {
      const pl = g.place;
      const ready = g.items.filter((x) => x.main).length;
      return `<section class="tu-room">
        <header class="tu-room-h"><span class="tu-ic is-${pl.kind}">${tuIcon(PL_SVG[pl.kind] || PL_SVG.room)}</span>
          <div><strong>${esc(pl.name)}</strong><small>${esc([pl.kind === "machine" && pl.room ? placeName(st.places, pl.room) : "",
            `${plural(g.items.length, "product")} to top up`].filter(Boolean).join(" · "))}</small></div>
          ${ready > 1 ? `<button type="button" class="lh-btn" data-tuall="${esc(pl.id)}">All moved</button>` : ""}</header>
        <div class="tu-items">${g.items.map((x) => row(g, x)).join("")}</div>
      </section>`;
    };
    const empty = anyLevels
      ? `<div class="tu-empty is-good"><span class="tu-empty-ic">${tuIcon('<path d="M20 6 9 17l-5-5"/>')}</span>
          <div><strong>Every room has what it needs</strong>
          <small>A room shows here once it's at or below its top-up level, or a treatment record finds it empty.</small></div></div>`
      : `<div class="tu-empty"><span class="tu-empty-ic">${tuIcon(TAB_ICONS.topups)}</span>
          <div><strong>No top-up levels set yet</strong>
          <small>${canManage ? "Set how much each room keeps, and this becomes Reception's list for filling them back up."
            : "Ask an Admin to set how much each room keeps."}</small>
          ${canManage ? `<ol class="tu-steps"><li>Open a product in <strong>Stock</strong></li>
            <li>Press <strong>Top-up levels</strong> under Where it is</li>
            <li>Set <strong>Keep</strong> and <strong>Top up at</strong> for each room</li></ol>` : ""}</div></div>`;

    body.innerHTML = `
      <div class="tu-hero"><h3>Room top-ups</h3>
        <p class="muted">Take it from the Main shelf, oldest expiry first (a whole box comes from one sealed box), put it in the room,
          then press <strong>Moved</strong>. It's logged as a room move, and the Shelf total doesn't change.</p></div>
      <div class="tu-stats">
        ${stat(groups.length, groups.length === 1 ? "Room to top up" : "Rooms to top up", "warn")}
        ${stat(itemsN, itemsN === 1 ? "Product to move" : "Products to move", "warn")}
        ${stat(flaggedN, "Found empty on records", "bad")}
        ${stat(mAlerts, mAlerts === 1 ? "Machine needs attention" : "Machines need attention", "bad")}
      </div>
      ${groups.length ? `<div class="tu-grid">${groups.map(card).join("")}</div>` : empty}
      ${machinesHtml()}
      ${anyLevels || groups.length ? `<p class="tu-note">A room found empty on a treatment record shows here until it's topped up.
        Levels are set on each product: Stock → the product → Top-up levels.</p>` : ""}`;
  }
    // One row: what was typed comes off the Main shelf and goes into the room
  async function moveTopUp(rowEl) {
    const p = st.products.find((x) => x.id === rowEl.dataset.tup);
    const pl = st.places.find((x) => x.id === rowEl.dataset.tupl);
    if (!p || !pl) return false;
    const qi = rowEl.querySelector("[data-tuqty]");
    const per = Math.max(1, parseInt(p.packSize, 10) || 1);
    const boxes = qi ? 0 : parseInt(rowEl.querySelector("[data-tub]").value, 10) || 0;
    const n = qi ? parseInt(qi.value, 10)
      : boxes * per + (parseInt(rowEl.querySelector("[data-tul]").value, 10) || 0);
    if (!(n >= 1)) throw new Error(`${p.name}: enter how many were moved.`);
    await topUpPlace(p, pl.id, n, staff, pl.name, { boxes });
    return true;
  }
  async function topUpRow(rowEl, btn) {
    btn.disabled = true;
    btn.textContent = "Saving…";
    try {
      if (await moveTopUp(rowEl)) { showToast("Moved. It's logged in Activity."); await load(); return; }
    } catch (err) {
      console.error("Top-up failed:", err);
      showToast(errText(err, "Couldn't save. Try again."));
    }
    if (btn.isConnected) { btn.disabled = false; btn.textContent = "Moved"; }
  }
  async function topUpAll(placeId, btn) {
    const rows = [...body.querySelectorAll(`[data-tupl="${CSS.escape(placeId)}"]`)]
      .filter((r) => !r.querySelector("[data-tumove]").disabled);
    btn.disabled = true;
    btn.textContent = "Saving…";
    let done = 0;
    const failed = [];
    for (const r of rows) {
      try { if (await moveTopUp(r)) done++; }
      catch (err) { console.error("Top-up failed:", err); failed.push(errText(err, "Couldn't save")); }
    }
    showToast(failed.length ? `Moved ${done}. Not saved: ${failed.slice(0, 2).join(" · ")}` : `${plural(done, "product")} moved.`);
    await load();
  }

  /* ---------- Machines: what's fitted, how much is left, and whether the next one is ready ---------- */
  const machines = () => machinePlan({ products: st.products, lots: st.lots, places: st.places, open: st.open });
  const canFit = canMove || can("consult.record");
  function machinesHtml() {
    const groups = machines();
    if (!groups.length) return "";
    const num = (n) => Number(n || 0).toLocaleString("en-AU", { maximumFractionDigits: 1 });
    // How much is left, as a ring
    const ring = (pct, tone) => {
      const r = 23, c = 2 * Math.PI * r;
      return `<svg class="mc-ring is-${tone}" viewBox="0 0 56 56" aria-hidden="true"><circle cx="28" cy="28" r="${r}" class="mc-ring-bg"/>
        <circle cx="28" cy="28" r="${r}" class="mc-ring-fg" stroke-dasharray="${(c * pct / 100).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 28 28)"/></svg>
        <span class="mc-pct">${pct}%</span>`;
    };
    const row = (pl, x) => {
      const p = x.p;
      const size = x.fitted.reduce((a, f) => a + (Number(f.c.size) || p.dosePer), 0);
      const pct = size ? Math.max(0, Math.min(100, Math.round((x.left / size) * 100))) : 0;
      const [tone, flag] = !x.fitted.length ? ["bad", "Nothing fitted"] : x.out ? ["bad", "Used up"] : x.low ? ["warn", "Running low"] : ["ok", "OK"];
      const [sTone, spare] = x.spareHere ? ["ok", `${plural(x.spareHere, p.stockUnit)} spare in ${pl.name}`]
        : x.spareMain ? ["warn", `No spare in ${pl.name} · ${x.spareMain} on the ${MAIN_SHELF}`] : ["bad", "No spare anywhere"];
      const acts = [
        (!x.fitted.length || x.out) && x.spareHere + x.spareMain && canFit
          ? `<button type="button" class="lh-btn is-primary" data-mcfit="${esc(p.id)}">Fit a new one</button>` : "",
        x.low && !x.spareHere && x.spareMain && canPlaceMove
          ? `<button type="button" class="lh-btn" data-mcmove="${esc(p.id)}" data-mcpl="${esc(pl.id)}">Move 1 spare in</button>` : "",
        !(x.spareHere + x.spareMain) && canRequest
          ? `<a class="lh-btn" href="#/tasks/order/${encodeURIComponent(p.id)}">Order more</a>` : "",
      ].join("");
      return `<div class="mc-item">
        <span class="mc-dial${x.fitted.length ? "" : " is-empty"}" title="${esc(x.fitted.length ? `${pct}% left` : "Nothing fitted")}">${x.fitted.length ? ring(pct, tone) : ""}</span>
        <div class="mc-info"><strong>${esc(p.name)}</strong>
          <span class="mc-left">${x.fitted.length
            ? `<b>${num(x.left)}</b> ${esc(p.doseUnit)} left${x.treatments !== null ? ` · about ${esc(plural(x.treatments, "treatment"))}` : ""}`
            : `No ${esc(p.stockUnit)} fitted`}</span>
          <span class="mc-chips"><span class="mc-pill is-${tone}">${esc(flag)}</span><span class="mc-pill is-${sTone} is-soft">${esc(spare)}</span></span></div>
        ${acts ? `<div class="mc-btns">${acts}</div>` : ""}
      </div>`;
    };
    return `<div class="tu-sec"><h3>Machines</h3>
        <p class="muted">What's fitted to each machine and how much is left. Running low shows at about two treatments' worth,
          or the product's own setting (Products → Edit → Warn when this many are left).</p></div>
      <div class="tu-grid">${groups.map((g) => `<section class="tu-room">
        <header class="tu-room-h"><span class="tu-ic is-machine">${tuIcon(PL_SVG.machine)}</span>
          <div><strong>${esc(g.place.name)}</strong><small>${esc(g.place.room ? placeName(st.places, g.place.room) : "No room set")}</small></div></header>
        <div class="tu-items">${g.items.map((x) => row(g.place, x)).join("")}</div></section>`).join("")}</div>`;
  }
    // Fit the next one to its machine: the machine's own spares first, then the Main shelf
  async function fitMachine(p) {
    const mName = placeName(st.places, p.machine);
    const lots = lotsOf(p.id).filter((l) => l.loc === "shelf" && (!l.place || l.place === p.machine))
      .map((l) => ({ ...l, where: l.place ? mName : MAIN_SHELF }))
      .sort((a, b) => Number(b.place === p.machine) - Number(a.place === p.machine) || fefo(a, b));
    if (!lots.length) { showToast(`There's no spare ${p.stockUnit} in ${mName} or on the ${MAIN_SHELF}. Order more.`); return false; }
    const openLeft = st.open.filter((c) => c.productId === p.id && c.kind === "machine")
      .reduce((a, c) => a + Math.max(0, (c.size || p.dosePer) - c.used), 0);
    const lot = await chooseVialDialog(p, lots, { where: `${mName} or the ${MAIN_SHELF}`, openLeft, verb: "Fit" });
    if (!lot) return false;
    try {
      await openContainer(p, lot, staff);
      showToast(`New ${p.stockUnit} fitted to ${mName}: ${fmtN(p.dosePer)} ${p.doseUnit}. It's logged in Activity.`);
      return true;
    } catch (err) {
      console.error("Fit failed:", err);
      showToast(errText(err, "Couldn't save. Try again."));
      return false;
    }
  }
  async function moveSpare(btn) {
    const p = st.products.find((x) => x.id === btn.dataset.mcmove);
    const pl = st.places.find((x) => x.id === btn.dataset.mcpl);
    if (!p || !pl) return;
    btn.disabled = true;
    btn.textContent = "Moving…";
    try {
      await topUpPlace(p, pl.id, 1, staff, pl.name);
      showToast(`1 ${p.stockUnit} moved to ${pl.name}. It's logged in Activity.`);
      await load();
    } catch (err) {
      console.error("Spare not moved:", err);
      showToast(errText(err, "Couldn't save. Try again."));
      if (btn.isConnected) { btn.disabled = false; btn.textContent = "Move 1 spare in"; }
    }
  }

  /* ---------- Room usage: everything recorded with Record usage, by room and day ---------- */
  const RU_RANGES = [["1", "Today"], ["7", "Last 7 days"], ["30", "Last 30 days"]];
  const ruTime = (d) => (d ? d.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" }) : "");
  const ruDay = (k) => {
    if (k === dayKey()) return "Today";
    if (k === dayKey(new Date(Date.now() - 864e5))) return "Yesterday";
    const [y, m, d] = k.split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString("en-AU", { weekday: "long", day: "numeric", month: "short" });
  };
  const ruPlace = (m) => m.placeName || placeName(st.places, m.place);

  async function renderRoomUse() {
    body.innerHTML = '<div class="skeleton" style="height:320px;border-radius:14px"></div>';
    const from = new Date();
    from.setHours(0, 0, 0, 0);
    from.setDate(from.getDate() - (st.ru.range - 1));
    const to = new Date(Date.now() + 60000);
    try {
      const [moves, usage] = await Promise.all([
        listMovesBetween(from, to, ["room-use", "undo"]),
        listUsageBetween(from, to).catch((err) => { console.warn("Treatment records not loaded:", err); return null; }),
      ]);
      const undone = new Set(moves.filter((m) => m.type === "undo").map((m) => String(m.undoOf || "")));
      st.ru.data = { usage, list: moves.filter((m) => m.type === "room-use" && m.at).map((m) => ({ ...m, undone: undone.has(m.id) })) };
      if (root.isConnected && tab === "roomuse") drawRoomUse();
    } catch (err) {
      console.error("Room usage failed:", err);
      if (root.isConnected) body.innerHTML = `<div class="tm-empty is-error">${esc(errText(err, "Couldn't load room usage. Try again."))}</div>`;
    }
  }

  // Possible double (only entries that came off stock): the same product is on a treatment record that day and staff
  // weren't asked about it, or it was recorded in the same room within 2 hours. → Map(move id → why)
  function ruDoubles({ list, usage }) {
    const out = new Map();
    const live = list.filter((m) => !m.undone && m.deducted !== false);
    if (usage) {
      const used = new Map();   // "day|productId" → { n, places }
      usage.forEach((u) => {
        const day = /^\d{4}-\d{2}-\d{2}$/.test(u.recordDate || "") ? u.recordDate : u.at ? dayKey(u.at) : "";
        (u.lines || []).forEach((l) => {
          if (!(Number(l.total) > 0)) return;
          const k = `${day}|${l.productId}`;
          const x = used.get(k) || { n: 0, places: new Set() };
          x.n++;
          if (l.wantPlace) x.places.add(l.wantPlace);
          (l.rows || []).forEach((r) => { if (r.place) x.places.add(r.place); });
          used.set(k, x);
        });
      });
      live.forEach((m) => {
        if (Number(m.treated) > 0) return;   // staff were asked, and said it's extra
        const x = used.get(`${dayKey(m.at)}|${m.productId}`);
        if (x) out.set(m.id, `Also on ${plural(x.n, "treatment record")} that day${x.places.has(m.place) ? " in this room" : ""}`);
      });
    }
    live.forEach((m) => {
      if (out.has(m.id)) return;
      const twin = live.find((o) => o.id !== m.id && o.productId === m.productId && o.place === m.place
        && Math.abs(o.at - m.at) < 2 * 3600e3);
      if (twin) out.set(m.id, `Also recorded at ${ruTime(twin.at)}${twin.by ? ` by ${twin.by}` : ""}`);
    });
    return out;
  }

  function drawRoomUse() {
    const d = st.ru.data;
    if (!d) return;
    const dbl = ruDoubles(d);
    const live = d.list.filter((m) => !m.undone);
    const ids = [...new Set(d.list.map((m) => m.place))];
    const rooms = [
      ...orderedPlaces(st.places.filter((x) => ids.includes(x.id))).map((x) => [x.id, x.name]),
      ...ids.filter((id) => !st.places.some((x) => x.id === id)).map((id) => [id, ruPlace(d.list.find((m) => m.place === id))]),
    ];
    const people = [...new Set(d.list.map((m) => m.by).filter(Boolean))].sort((a, b) => a.localeCompare(b, "en-AU"));
    const rows = d.list.filter((m) => (!st.ru.place || m.place === st.ru.place) && (!st.ru.who || m.by === st.ru.who)
      && (!st.ru.dbl || dbl.has(m.id)));
    const taken = live.filter((m) => m.deducted !== false)
      .reduce((a, m) => a + Math.max(0, (Number(m.qty) || 0) - (Number(m.short) || 0)), 0);
    const stat = (n, label, tone = "") => `<div class="tu-stat${n && tone ? ` is-${tone}` : ""}"><b>${n}</b><span>${esc(label)}</span></div>`;

    // By day, then each save (same place and person, within 3 minutes) as one card
    const days = [];
    rows.forEach((m) => {
      const k = dayKey(m.at);
      let day = days[days.length - 1];
      if (!day || day.key !== k) { day = { key: k, cards: [] }; days.push(day); }
      const c = day.cards[day.cards.length - 1];
      const prev = c && c.moves[c.moves.length - 1];
      if (prev && prev.place === m.place && prev.byUid === m.byUid && Math.abs(prev.at - m.at) < 3 * 60e3) c.moves.push(m);
      else day.cards.push({ moves: [m] });
    });

    const line = (m) => {
      const why = !m.undone && dbl.get(m.id);
      const tags = [
        m.undone && ["", "Undone"],
        why && ["bad", "Possible double"],
        m.deducted === false && ["info", "Logged only: same as a treatment record"],
        m.deducted !== false && Number(m.treated) > 0 && ["info", "Extra: on top of the treatment record"],
        Number(m.fromMain) > 0 && ["warn", `${m.fromMain} from the ${MAIN_SHELF}`],
        Number(m.short) > 0 && ["warn", `${m.short} weren't in stock`],
      ].filter(Boolean);
      return `<li class="ru-line${m.undone ? " is-undone" : why ? " is-dbl" : ""}">
        <span class="ru-qty">${esc(plural(m.qty, m.unit))}</span>
        <span class="ru-main"><strong>${esc(m.productName || "")}</strong>
          ${tags.length ? `<span class="ru-tags">${tags.map(([t, l]) => `<span class="inv-flag${t ? ` is-${t}` : ""}">${esc(l)}</span>`).join("")}</span>` : ""}
          ${why ? `<small class="ru-why">${esc(why)}</small>` : ""}</span>
        ${canManage && !m.undone ? `<button type="button" class="lh-btn is-quiet" data-ruundo="${esc(m.id)}">Undo</button>` : ""}
      </li>`;
    };
    const card = (c) => {
      const m = c.moves[0];
      const pl = st.places.find((x) => x.id === m.place);
      const kind = pl ? pl.kind : "room";
      const photo = c.moves.map((x) => x.photo).find((p) => p && p.url);
      return `<article class="ru-card">
        <header class="ru-card-h">
          <span class="tu-ic is-${kind}">${tuIcon(PL_SVG[kind] || PL_SVG.room)}</span>
          <div class="ru-card-t"><strong>${esc(ruPlace(m))}</strong>
            <small>${esc([ruTime(m.at), m.by].filter(Boolean).join(" · "))}</small></div>
          ${photo ? `<a class="ru-photo" href="${esc(photo.url)}" target="_blank" rel="noopener" title="Open the photo">
            <img src="${esc(photo.url)}" alt="Photo taken" loading="lazy" /></a>` : ""}
        </header>
        <ul class="ru-lines">${c.moves.map(line).join("")}</ul>
      </article>`;
    };

    body.innerHTML = `
      <div class="tu-hero"><h3>Room usage</h3>
        <p class="muted">Everything recorded with <strong>Scanner → Record usage</strong>, newest first. <strong>Possible double</strong>
          means the same product is also on a treatment record that day, or was recorded in the same room within 2 hours.
          ${canManage ? "Undo puts it back where it came from." : ""}</p></div>
      <div class="tu-stats">
        ${stat(live.length, live.length === 1 ? "Entry" : "Entries")}
        ${stat(taken, "Items taken off stock")}
        ${stat(live.filter((m) => m.deducted === false).length, "Logged only")}
        ${stat(dbl.size, dbl.size === 1 ? "Possible double" : "Possible doubles", "bad")}
      </div>
      <div class="inv-tools">
        ${seg("ru-range", RU_RANGES, String(st.ru.range)).replace(/name="ru-range"/g, 'name="ru-range" data-ru="range"')}
        <select class="fb-select" data-ru="place" aria-label="Room or machine"><option value="">All rooms and machines</option>${
          rooms.map(([id, n]) => `<option value="${esc(id)}"${st.ru.place === id ? " selected" : ""}>${esc(n)}</option>`).join("")}</select>
        <select class="fb-select" data-ru="who" aria-label="Recorded by"><option value="">Everyone</option>${
          people.map((n) => `<option value="${esc(n)}"${st.ru.who === n ? " selected" : ""}>${esc(n)}</option>`).join("")}</select>
        <label class="fe-check"><input type="checkbox" data-ru="dbl"${st.ru.dbl ? " checked" : ""} /> Possible doubles only</label>
      </div>
      ${d.usage ? "" : '<p class="inv-hint is-warn">Treatment records couldn\'t be loaded, so only entries recorded twice in a room are checked for doubles.</p>'}
      ${days.length ? days.map((x) => `<section class="ru-day"><h4>${esc(ruDay(x.key))}
          <em>${x.cards.reduce((a, c) => a + c.moves.length, 0)}</em></h4>
          <div class="ru-cards">${x.cards.map(card).join("")}</div></section>`).join("")
        : `<div class="tm-empty">${d.list.length ? "Nothing matches." : "Nothing recorded with Record usage in this period."}</div>`}`;
  }

  // Manage inventory: undo one entry. Stock goes back where it came from (logged only: just marked Undone).
  function roomUndo(m) {
    const dlg = openDialog("inv-dlg", `
      <form class="lh-form" novalidate>
        <div class="lh-dialog-head"><h3>Undo this room usage?</h3>
          <p>${esc(plural(m.qty, m.unit))} · ${esc(m.productName || "")} in ${esc(ruPlace(m))} · ${esc(when(m.at))}${m.by ? ` by ${esc(m.by)}` : ""}.</p>
          <p>${m.deducted === false ? "It was only logged, so stock doesn't change. It's marked Undone."
            : "It goes back where it came from (the room, or the Main shelf), and it's marked Undone."}</p></div>
        <label class="lh-field"><span class="lh-label">Why</span>
          <input name="why" maxlength="300" placeholder="e.g. Recorded twice" /></label>
        <p class="lh-error" role="alert" hidden></p>
        <div class="lh-actions">
          <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
          <button type="submit" class="lh-btn is-primary">Undo room usage</button>
        </div>
      </form>`);
    const form = dlg.querySelector("form");
    const err = dlg.querySelector(".lh-error");
    dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => dlg.close());
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      err.hidden = true;
      const btn = form.querySelector('[type="submit"]');
      btn.disabled = true;
      try {
        await undoMove(m, form.elements.why.value, staff);
        dlg.close();
        showToast(m.deducted === false ? "Room usage undone." : "Room usage undone. It's back where it came from.");
        load();
      } catch (ex) {
        console.error("Room usage undo failed:", ex);
        err.textContent = errText(ex, "Couldn't undo it. Try again.");
        err.hidden = false;
        btn.disabled = false;
      }
    });
    form.elements.why.focus();
  }

  /* ---------- Suppliers ---------- */
  function renderSuppliers() {
    if (!st.suppliers.length) {
      body.innerHTML = `<div class="tm-empty"><strong>No suppliers yet.</strong>${canManage
        ? '<div class="tm-empty-act"><button type="button" class="ff-btn is-primary" data-act="new-supplier">+ New supplier</button></div>' : ""}</div>`;
      return;
    }
    body.innerHTML = `<div class="inv-sups">${st.suppliers.map((s) => {
      const n = st.products.filter((p) => p.active && suppliesProduct(p, s.id)).length;
      return `
        <article class="inv-sup${s.active ? "" : " is-off"}">
          <div class="inv-sup-head"><strong>${esc(s.name)}</strong>${s.active ? "" : '<em class="inv-off">Inactive</em>'}
            <span class="inv-flag is-info">${n} product${n === 1 ? "" : "s"}</span></div>
          <dl>
            ${s.contactName ? `<dt>Contact</dt><dd>${esc(s.contactName)}</dd>` : ""}
            ${s.email ? `<dt>Order email</dt><dd><a href="mailto:${esc(s.email)}">${esc(s.email)}</a>${s.ccEmail ? ` <small>cc ${esc(s.ccEmail)}</small>` : ""}</dd>` : ""}
            ${s.phone ? `<dt>Phone</dt><dd><a href="tel:${esc(s.phone.replace(/\s+/g, ""))}">${esc(s.phone)}</a></dd>` : ""}
            ${s.accountNo ? `<dt>Account</dt><dd>${esc(s.accountNo)}</dd>` : ""}
            ${s.website ? `<dt>Website</dt><dd><a href="${esc(s.website)}" target="_blank" rel="noopener">${esc(s.website.replace(/^https?:\/\//, ""))}</a></dd>` : ""}
            ${s.orderNotes ? `<dt>Ordering notes</dt><dd>${esc(s.orderNotes)}</dd>` : ""}
          </dl>
          ${canManage ? `<button type="button" class="lh-btn" data-edit-supplier="${esc(s.id)}">Edit</button>` : ""}
        </article>`;
    }).join("")}</div>`;
  }

  /* ---------- Activity ---------- */
  async function renderActivity() {
    body.innerHTML = '<div class="skeleton" style="height:240px;border-radius:14px"></div>';
    try {
      const moves = await listMoves({ max: 200 });
      if (root.isConnected) body.innerHTML = movesHtml(moves, true, labelOf);
    } catch (err) {
      console.error("Inventory activity failed:", err);
      if (root.isConnected) body.innerHTML = `<div class="tm-empty is-error">${esc(errText(err, "Couldn't load the activity."))}</div>`;
    }
  }

  /* ---------- Product editor ---------- */
  // prefill: starting values for a new product (e.g. from an order request). onSaved(id): instead of reloading.
  function editProduct(p, { prefill = null, note = "", onSaved = null } = {}) {
    const isNew = !p;
    const x = p || { category: st.cat || "general", stockUnit: "", orderUnit: "", packSize: 1, reorder: {}, active: true, tracked: false,
      ...(prefill || {}) };
    const hasStock = !!p && (p.stock.shelf + p.stock.jt) > 0;
    const val = (v) => esc(v === null || v === undefined ? "" : v);
    // One "other supplier" row: supplier, their code, their price, and (optional) a different pack
    const altRow = (a = {}) => `
      <div class="inv-alt" data-alt>
        <select class="fb-select" data-a="supplierId" aria-label="Supplier"><option value="">Choose a supplier…</option>${
          st.suppliers.filter((x) => x.active || x.id === a.supplierId).map((x) =>
            `<option value="${esc(x.id)}"${x.id === a.supplierId ? " selected" : ""}>${esc(x.name)}</option>`).join("")}</select>
        <input data-a="supplierCode" maxlength="60" placeholder="Their code" value="${val(a.supplierCode)}" aria-label="Their product code" />
        <input data-a="cost" type="number" min="0" step="0.01" placeholder="Their price $" value="${val(a.cost)}" aria-label="Their price" />
        <input data-a="orderUnit" maxlength="30" placeholder="Bought as (same)" value="${val(a.orderUnit)}" aria-label="Bought as" />
        <input data-a="packSize" type="number" min="1" step="1" placeholder="How many (same)" value="${val(a.packSize)}" aria-label="How many in each" />
        <button type="button" class="ib-tool is-danger" data-act="alt-remove" aria-label="Remove this supplier" title="Remove">×</button>
      </div>`;
    // Layout helpers: numbered steps, and folded optional sections with a summary of what's set inside
    const icon = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
    const head = (n, title, sub) => `<div class="pe-sec-h"><span class="pe-num">${n}</span><div><h4>${title}</h4><p>${sub}</p></div></div>`;
    const fold = (key, title, sub, inner) => `<details class="pe-fold">
      <summary><span class="pe-fold-t"><strong>${title}</strong><small>${sub}</small></span><span class="pe-fold-sum" data-sum="${key}"></span></summary>
      <div class="pe-fold-b">${inner}</div></details>`;
    const opt = '<em class="pe-opt">optional</em>';
    const usageNow = ["kit", "shared", "machine"].includes(x.usage) ? x.usage : "storage";
    const USAGE = [
      ["storage", "One per patient", "Taken off the Shelf for each treatment", "Belotero, needles, Xylocaine",
        '<path d="m18 2 4 4"/><path d="m17 7 3-3"/><path d="M19 9 8.7 19.3a1 1 0 0 1-1.4 0l-2.6-2.6a1 1 0 0 1 0-1.4L15 5"/><path d="m9 11 4 4"/><path d="m5 19-3 3"/>'],
      ["shared", "Shared once opened", "Opened, then used across patients", "Numbing cream",
        '<path d="M8 3h8l-1 4H9z"/><path d="M9 7h6l1 13a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1z"/>'],
      ["kit", "In injectors' kits", "Carried by the clinician, used by the unit", "Xeomin", TAB_ICONS.kits],
      ["machine", "Fitted to a machine", "Used by the line or shot", "Ulthera transducer", PL_SVG.machine],
    ];
    const dlg = openDialog("inv-dlg pe-dlg", `
      <form class="pe-form" novalidate>
        <header class="pe-head">
          <h3>${isNew ? "New product" : `Edit ${esc(x.name)}`}</h3>
          <p>${note ? esc(note) : "Fill in the four steps. Everything folded underneath is optional and can be set later."}</p>
        </header>
        <div class="pe-preview"><span class="pe-preview-ic">${icon('<path d="M20 6 9 17l-5-5"/>')}</span><p data-role="pack"></p></div>

        <div class="pe-body">
          <section class="pe-sec">
            ${head(1, "The basics", "What it is and who it comes from.")}
            <div class="pe-grid">
              <label class="lh-field pe-span"><span class="lh-label">Product name</span>
                <input name="name" maxlength="150" placeholder="e.g. Xeomin 100 units" value="${val(x.name)}" /></label>
              <div class="lh-field pe-span"><span class="lh-label">Category</span>${seg("category", INV_CATEGORIES.map((c) => [c.key, c.label]), x.category)}</div>
              <label class="lh-field"><span class="lh-label">Brand ${opt}</span><input name="brand" maxlength="80" value="${val(x.brand)}" /></label>
              <label class="lh-field"><span class="lh-label">Main supplier</span><select class="fb-select" name="supplierId">
                <option value="">No supplier yet</option>${st.suppliers.map((s) =>
                  `<option value="${esc(s.id)}"${x.supplierId === s.id ? " selected" : ""}>${esc(s.name)}</option>`).join("")}</select></label>
            </div>
            ${canManage ? `<div class="lh-field"><span class="lh-label">Photos <em class="pe-opt">optional · up to ${PRODUCT_PHOTO_MAX}</em></span>
              <div class="pe-photos" data-role="photos"></div>
              <small class="fe-note">The front of the box, and one item on its own. The Scanner will use them to recognise it.</small></div>` : ""}
            <label class="pe-toggle"><input type="checkbox" name="active"${x.active !== false ? " checked" : ""} /><span class="pe-tog" aria-hidden="true"></span>
              <span><strong>Active</strong><small>Shown in stock and ordering. Switch off to hide it; its stock and history are kept.</small></span></label>
          </section>

          <section class="pe-sec">
            ${head(2, "How it's packed", "What staff take off the shelf, and how the supplier sends it.")}
            <div class="pe-grid">
              <label class="lh-field"><span class="lh-label">Given to staff as</span>
                <input name="stockUnit" maxlength="30" placeholder="e.g. vial, syringe, needle" value="${val(x.stockUnit)}" />
                <small class="fe-note">One of what someone takes. Xeomin: vial · Belotero: syringe</small></label>
              <div class="lh-field inv-dose"><span class="lh-label" data-role="doselbl">Amount in each</span>
                <div class="inv-dose-row">
                  <input name="dosePer" type="number" min="0" step="any" placeholder="e.g. 100" value="${val(x.dosePer)}" aria-label="Amount" />
                  <input name="doseUnit" maxlength="20" placeholder="units / mL" value="${val(x.doseUnit)}" aria-label="Measured in" />
                </div>
                <small class="fe-note">What's given to patients. Leave empty for needles, gauze…</small></div>
              <label class="lh-field"><span class="lh-label">Bought from the supplier as</span>
                <input name="orderUnit" maxlength="30" placeholder="Same, or e.g. box" value="${val(x.orderUnit)}" />
                <small class="fe-note">Usually the same. Type box or pack if it comes boxed.</small></label>
              <label class="lh-field" data-role="packrow"><span class="lh-label" data-role="packlbl">How many in each box</span>
                <input name="packSize" type="number" min="1" step="1" value="${val(x.packSize)}" /></label>
            </div>
          </section>

          <section class="pe-sec">
            ${head(3, "How it's used", "This decides what a treatment record takes off stock.")}
            <div class="pe-usage" role="radiogroup" aria-label="How it's used">${USAGE.map(([v, t, s, eg, ic]) => `
              <label class="pe-use"><input type="radio" name="usage" value="${v}"${v === usageNow ? " checked" : ""} />
                <span class="pe-use-ic">${icon(ic)}</span>
                <span class="pe-use-t"><strong>${t}</strong><small>${s}</small><em>e.g. ${eg}</em></span></label>`).join("")}</div>
            <p class="pe-note" data-role="usagenote"></p>
            <div class="pe-grid">
              <label class="lh-field" data-role="perrow"><span class="lh-label" data-role="perlbl">Typical amount per use (optional)</span>
                <div class="fe-num"><input name="perUse" type="number" min="0" step="any" placeholder="e.g. 2" value="${val(x.perUse)}" /><span data-role="perunit">mL</span></div>
                <small class="fe-note" data-role="pernote">Filled in on treatment records, and used to spot a container that runs out early.</small></label>
              <label class="lh-field" data-role="shrow"><span class="lh-label">Discard after opening ${opt}</span>
                <div class="fe-num"><input name="openDays" type="number" min="1" step="1" placeholder="No limit" value="${val(x.openDays)}" /><span>days</span></div>
                <small class="fe-note">From the packaging's "use within" symbol. Never later than the expiry date.</small></label>
              <label class="lh-field" data-role="mcrow"><span class="lh-label">Fitted to</span>
                <select class="fb-select" name="machine"><option value="">Choose the machine…</option>${
                  orderedPlaces(st.places.filter((pl) => pl.kind === "machine" && (pl.active || pl.id === x.machine))).map((pl) =>
                    `<option value="${esc(pl.id)}"${pl.id === x.machine ? " selected" : ""}>${esc(pl.room
                      ? `${pl.name} (${placeName(st.places, pl.room)})` : pl.name)}</option>`).join("")}</select>
                <small class="fe-note">Machines are set up in Inventory → Places.</small></label>
              <label class="lh-field" data-role="mcrow"><span class="lh-label">Warn when this many are left ${opt}</span>
                <div class="fe-num"><input name="warnLeft" type="number" min="0" step="1" placeholder="2 treatments' worth" value="${val(x.warnLeft)}" />
                  <span data-role="warnunit">lines</span></div>
                <small class="fe-note">Shows Running low on treatment records, Stock and Room top-ups.</small></label>
              <label class="lh-field" data-role="kitrow"><span class="lh-label">OK if a kit count is short by up to</span>
                <div class="fe-num"><input name="kitOkShort" type="number" min="0" step="any" placeholder="0" value="${val(x.kitOkShort)}" />
                  <span data-role="kitunit">units</span></div>
                <small class="fe-note">e.g. 5 for what's lost drawing up. Kit days shows it as within range instead of missing.</small></label>
              <label class="lh-field" data-role="kitrow"><span class="lh-label">OK if a kit count is over by up to</span>
                <div class="fe-num"><input name="kitOkOver" type="number" min="0" step="any" placeholder="0" value="${val(x.kitOkOver)}" />
                  <span data-role="kitunit">units</span></div>
                <small class="fe-note">Leave at 0 if a kit should never have more than the records say.</small></label>
            </div>
          </section>

          <section class="pe-sec">
            ${head(4, "Batch &amp; expiry", "For anything with a lot number and use-by date on the box.")}
            <label class="pe-toggle"><input type="checkbox" name="tracked"${x.tracked ? " checked" : ""}${hasStock ? " disabled" : ""} /><span class="pe-tog" aria-hidden="true"></span>
              <span><strong>Track batch / lot and expiry</strong><small>Expiry warnings, and the oldest expiry is used first. E.g. Xeomin, Belotero.</small></span></label>
            ${hasStock ? `<div class="inv-trk">
              <small class="fe-note" data-role="trknote"></small>
              <button type="button" class="lh-btn" data-act="trk"></button></div>` : ""}
            <label class="lh-field pe-half" data-role="blrow"><span class="lh-label">What the packaging calls it</span>
              <input name="batchLabel" maxlength="20" list="inv-batch-names" placeholder="Batch" value="${val(x.batchLabel && x.batchLabel !== "Batch" ? x.batchLabel : "")}" />
              <datalist id="inv-batch-names"><option value="Batch"></option><option value="Lot"></option><option value="LOT"></option><option value="Batch / Lot"></option></datalist>
              <small class="fe-note">Shown as e.g. "Lot 12345". Leave empty for "Batch".</small></label>
          </section>

          <p class="pe-more-h">Optional · set now or later</p>
          ${fold("price", "Price, codes &amp; other suppliers", "Cost, retail price, product codes", `
            <div class="pe-grid">
              <label class="lh-field"><span class="lh-label" data-role="costlbl">Cost per box, $ (optional)</span><input name="cost" type="number" min="0" step="0.01" value="${val(x.cost)}" /></label>
              <label class="lh-field"><span class="lh-label">Retail price, $ ${opt}</span><input name="price" type="number" min="0" step="0.01" value="${val(x.price)}" /></label>
              <label class="lh-field"><span class="lh-label">Main supplier's product code ${opt}</span><input name="supplierCode" maxlength="60" value="${val(x.supplierCode)}" /></label>
              <div class="lh-field pe-span"><span class="lh-label">Other suppliers ${opt}</span>
                <div class="inv-alts" data-role="alts">${(x.altSuppliers || []).map(altRow).join("")}</div>
                <button type="button" class="hx-add" data-act="alt-add">+ Add another supplier</button>
                <small class="fe-note">The ordering team can choose any of these. Leave price and pack blank if they're the same as the main supplier.</small></div>
            </div>`)}
          ${fold("count", "Counting &amp; reorder alerts", "Opening count, low-stock alerts, count differences", `
            <div class="pe-grid">
              <label class="lh-field"><span class="lh-label">Opening count</span>
                <select class="fb-select" name="countFreq">
                  ${[["never", "Not counted"], ["daily", "Every day"], ["weekly", "Once a week"], ["monthly", "Once a month"]].map(([v, l]) =>
                    `<option value="${v}"${(x.countFreq || "never") === v ? " selected" : ""}>${l}</option>`).join("")}
                </select>
                <small class="fe-note">When Reception counts it in Task Manager → Opening count.</small></label>
              <label class="lh-field" data-role="countdayrow"><span class="lh-label">On</span>
                <select class="fb-select" name="countDay"></select></label>
              <label class="lh-field" data-role="countwhererow"><span class="lh-label">Count in</span>
                <select class="fb-select" name="countWhere">
                  ${[["both", "Shelf and JT storage"], ["shelf", "Shelf only"], ["jt", "JT storage only"]].map(([v, l]) =>
                    `<option value="${v}"${(x.countWhere || "both") === v ? " selected" : ""}>${l}</option>`).join("")}
                </select></label>
              <label class="lh-field"><span class="lh-label">Reorder when the Shelf is at or below</span>
                <input name="reShelf" type="number" min="0" step="1" placeholder="No alert" value="${val(x.reorder.shelf)}" /></label>
              <label class="lh-field"><span class="lh-label">Reorder when JT storage is at or below</span>
                <input name="reJt" type="number" min="0" step="1" placeholder="No alert" value="${val(x.reorder.jt)}" /></label>
              <label class="lh-field"><span class="lh-label">When a count doesn't match digital</span>
                <select class="fb-select" name="investigate">
                  ${[["", "Default for the category"], ["always", "Always investigate (recount + admin review)"],
                    ["over", "Investigate when it's worth more than…"], ["never", "Never: straight to Count differences"]].map(([v, l]) =>
                    `<option value="${v}"${(x.investigate || "") === v ? " selected" : ""}>${l}</option>`).join("")}
                </select>
                <small class="fe-note">Defaults: Injectables always · General consumables never · others when over $20.</small></label>
              <label class="lh-field" data-role="invoverrow"><span class="lh-label">Worth more than, $</span>
                <input name="investigateOver" type="number" min="0" step="1" placeholder="20" value="${val(x.investigateOver)}" /></label>
            </div>`)}
          ${fold("where", "Where it's kept", "The room it lives in, and its spot on the shelf", `
            <div class="pe-grid">
              ${st.places.length ? `<label class="lh-field"><span class="lh-label">Usually kept in</span>
                <select class="fb-select" name="homePlace"><option value="">${esc(MAIN_SHELF)}</option>${
                  orderedPlaces(st.places.filter((pl) => pl.active || pl.id === x.homePlace)).map((pl) =>
                    `<option value="${esc(pl.id)}"${pl.id === x.homePlace ? " selected" : ""}>${esc(pl.name)}</option>`).join("")}</select>
                <small class="fe-note">Deliveries are put away here, and Move to a place suggests it.</small></label>` : ""}
              <label class="lh-field"><span class="lh-label">Spot on the Shelf ${opt}</span>
                <input name="shelfPos" maxlength="30" placeholder="e.g. A2 or Fridge, top" value="${val(x.shelfPos)}" />
                <small class="fe-note">The opening count can list products in this order.</small></label>
              <label class="lh-field"><span class="lh-label">Spot in JT storage ${opt}</span>
                <input name="jtPos" maxlength="30" placeholder="e.g. Cabinet 2" value="${val(x.jtPos)}" /></label>
            </div>`)}
          ${fold("more", "Barcode &amp; notes", "Anything else worth knowing", `
            <div class="pe-grid">
              <label class="lh-field"><span class="lh-label">Barcode ${opt}</span><input name="barcode" maxlength="60" value="${val(x.barcode)}" /></label>
              <label class="lh-field pe-span"><span class="lh-label">Notes ${opt}</span><textarea name="notes" rows="3" maxlength="1000">${esc(x.notes || "")}</textarea></label>
            </div>`)}
        </div>

        <footer class="pe-foot">
          <p class="lh-error" role="alert" hidden></p>
          <span class="inv-spacer"></span>
          <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
          <button type="submit" class="lh-btn is-primary">${isNew ? "Add product" : "Save"}</button>
        </footer>
      </form>`, { editWording: tab === "products" });
    const form = dlg.querySelector("form");
    const err = dlg.querySelector(".lh-error");

    // Keeps the labels and the summary line in plain words as things are typed
    const packHint = () => {
      const f = form.elements;
      const unit = f.stockUnit.value.trim() || "item";
      const ou = f.orderUnit.value.trim() || unit;
      const same = ou.toLowerCase() === unit.toLowerCase();
      // Bought the same way it's given out (e.g. vial and vial): no pack size needed
      dlg.querySelector('[data-role="packrow"]').style.display = same ? "none" : "";
      if (same) f.packSize.value = 1;
      const n = Math.max(1, parseInt(f.packSize.value, 10) || 1);
      const dp = Number(f.dosePer.value);
      const du = f.doseUnit.value.trim() || "units";
      const kit = f.usage.value === "kit";
      const sh = f.usage.value === "shared";
      const mc = f.usage.value === "machine";
      dlg.querySelectorAll('[data-role="shrow"]').forEach((el) => { el.style.display = sh ? "" : "none"; });
      dlg.querySelectorAll('[data-role="perrow"]').forEach((el) => { el.style.display = sh || mc ? "" : "none"; });
      dlg.querySelectorAll('[data-role="mcrow"]').forEach((el) => { el.style.display = mc ? "" : "none"; });
      dlg.querySelectorAll('[data-role="kitrow"]').forEach((el) => { el.style.display = kit ? "" : "none"; });
      dlg.querySelectorAll('[data-role="kitunit"]').forEach((el) => { el.textContent = f.doseUnit.value.trim() || "units"; });
      dlg.querySelector('[data-role="blrow"]').style.display = f.tracked.checked ? "" : "none";
      dlg.querySelector('[data-role="perunit"]').textContent = f.doseUnit.value.trim() || (mc ? "lines" : "mL");
      dlg.querySelector('[data-role="warnunit"]').textContent = f.doseUnit.value.trim() || "lines";
      dlg.querySelector('[data-role="perlbl"]').textContent = mc ? "Typical amount per treatment (optional)" : "Typical amount per use (optional)";
      dlg.querySelector('[data-role="pernote"]').textContent = mc
        ? "Used to show about how many treatments are left, and when it's running low."
        : "Filled in on treatment records, and used to spot a container that runs out early.";
      dlg.querySelector('[data-role="usagenote"]').textContent = mc
        ? `Fitting one to its machine takes 1 ${unit} off stock (the machine's spares first, then the Main shelf). Each treatment record takes its ${
            f.doseUnit.value.trim() || "lines"} off the one fitted, and the next one is fitted when it runs out. Stock counts only include the spares.`
        : sh
        ? `Opening one takes 1 ${unit} off stock. Each treatment record logs a use against the opened ${unit} (staff choose which, if more than one is open) until someone marks it finished. Stock counts only include sealed ones.`
        : kit ? "The clinician takes the vial into their own kit and uses it across patients until it's empty."
        : "The dose given is recorded and any leftover is logged as discarded.";
      dlg.querySelector('[data-role="packlbl"]').textContent = `How many ${unitPlural(unit)} in each ${ou}`;
      dlg.querySelector('[data-role="doselbl"]').textContent = mc ? `Lines or shots in each ${unit}`
        : `Amount in each ${unit} (optional)`;
      dlg.querySelector('[data-role="costlbl"]').textContent = `Cost per ${ou}, $ (optional)`;
      const each = dp > 0 ? ` (${+dp.toFixed(2)} ${du})` : "";
      const per = Number(f.perUse.value);
      const uses = (sh || mc) && dp > 0 && per > 0 ? ` (about ${Math.max(1, Math.round(dp / per))} ${mc ? "treatments" : "uses"})` : "";
      dlg.querySelector('[data-role="pack"]').textContent =
        (mc ? `1 ${unit}${each} is fitted to the machine and used treatment by treatment until it runs out${uses}. `
          : sh ? `Staff open 1 ${unit}${each} and share it across patients until it's empty${uses}. `
          : `Staff take 1 ${unit}${each} off the Shelf${kit ? " into their own kit, and use it across patients until it's empty" : ""}. `) +
        (same ? `Each ${ou} received adds 1 ${unit} to stock.` : `Each ${ou} received adds ${plural(n, unit)} to stock.`) +
        ((kit || mc) && !(dp > 0) ? ` Fill in the amount in each ${unit} (e.g. ${mc ? "2500 lines" : "100 units"}).` : "");
    };
    
    packHint();
    form.addEventListener("input", packHint);
    form.addEventListener("change", packHint);
    // Opening count: the day picker follows the frequency
    const ord = (n) => n + (n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th");
    let dayFor = "";
    const syncCount = () => {
      const f = form.elements;
      const freq = f.countFreq.value;
      dlg.querySelector('[data-role="countdayrow"]').style.display = freq === "weekly" || freq === "monthly" ? "" : "none";
      dlg.querySelector('[data-role="countwhererow"]').style.display = freq === "never" ? "none" : "";
      if (dayFor === freq) return;
      const keep = f.countDay.value || (x.countFreq === freq && x.countDay !== null && x.countDay !== undefined ? String(x.countDay) : "");
      const opts = freq === "weekly" ? [1, 2, 3, 4, 5, 6, 0].map((d) => [String(d), WEEKDAYS[d]])
        : freq === "monthly" ? [...Array.from({ length: 28 }, (_, i) => [String(i + 1), `The ${ord(i + 1)}`]), ["last", "The last day of the month"]] : [];
      f.countDay.innerHTML = opts.map(([v, l]) => `<option value="${v}">${l}</option>`).join("");
      if (opts.some(([v]) => v === keep)) f.countDay.value = keep;
      dayFor = freq;
    };
    syncCount();
    form.elements.countFreq.addEventListener("change", syncCount);
    const syncInv = () => { dlg.querySelector('[data-role="invoverrow"]').style.display = form.elements.investigate.value === "over" ? "" : "none"; };
    syncInv();
    form.elements.investigate.addEventListener("change", syncInv);
    // Folded sections: one line saying what's set inside, so nothing needs opening to check it
    const syncSums = () => {
      const f = form.elements;
      const set = (k, t) => { const el = dlg.querySelector(`[data-sum="${k}"]`); if (el) el.textContent = t; };
      const ou = f.orderUnit.value.trim() || f.stockUnit.value.trim() || "item";
      const alts = form.querySelectorAll("[data-alt]").length;
      set("price", [f.cost.value && `${money(Number(f.cost.value))} per ${ou}`, f.price.value && `retail ${money(Number(f.price.value))}`,
        f.supplierCode.value.trim() && `code ${f.supplierCode.value.trim()}`, alts && plural(alts, "other supplier")]
        .filter(Boolean).join(" · ") || "Not set yet");
      const cf = f.countFreq.value;
      set("count", [cf === "never" ? "Not counted" : countText({ countFreq: cf, countDay: f.countDay.value, countWhere: f.countWhere.value }),
        (f.reShelf.value || f.reJt.value) && "reorder alert on"].filter(Boolean).join(" · "));
      set("where", [f.homePlace ? f.homePlace.options[f.homePlace.selectedIndex].text : "", f.shelfPos.value.trim(),
        f.jtPos.value.trim() && `JT: ${f.jtPos.value.trim()}`].filter(Boolean).join(" · ") || MAIN_SHELF);
      set("more", [f.barcode.value.trim() && "Barcode", f.notes.value.trim() && "Notes"].filter(Boolean).join(" · ") || "Nothing added");
    };
    syncSums();
    form.addEventListener("input", syncSums);
    form.addEventListener("change", syncSums);

    // Photos: a product already saved gets them straight away; a new product's are uploaded once it's added
    const PHOTO_IC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>';
    let photos = p ? (p.photos || []).slice() : [];
    const pending = [];   // a new product: [{ file, url }]
    let photoBusy = 0, photosChanged = false, savedOk = false;
    const drawPhotos = () => {
      const box = dlg.querySelector('[data-role="photos"]');
      if (!box) return;
      const room = PRODUCT_PHOTO_MAX - photos.length - pending.length - photoBusy;
      box.innerHTML = [
        ...photos.map((ph, i) => `<figure class="pe-ph">
          <a href="${esc(ph.url)}" target="_blank" rel="noopener"><img src="${esc(ph.thumb)}" alt="Photo ${i + 1}" loading="lazy" /></a>
          ${i === 0 ? '<em class="pe-ph-tag">Main</em>' : `<button type="button" class="pe-ph-main" data-phmain="${i}">Make main</button>`}
          <button type="button" class="pe-ph-x" data-phdel="${i}" aria-label="Remove this photo" title="Remove">×</button></figure>`),
        ...pending.map((x, i) => `<figure class="pe-ph"><img src="${x.url}" alt="New photo ${i + 1}" />
          <em class="pe-ph-tag is-new">Added when saved</em>
          <button type="button" class="pe-ph-x" data-phpend="${i}" aria-label="Remove this photo" title="Remove">×</button></figure>`),
        ...Array.from({ length: photoBusy }, () => '<figure class="pe-ph is-busy"><span class="pe-ph-spin" aria-label="Uploading"></span></figure>'),
        room > 0 ? `<label class="pe-ph-add">${PHOTO_IC}<span>Add photo</span>
          <input type="file" accept="image/*" data-phfile${room > 1 ? " multiple" : ""} hidden /></label>` : "",
      ].join("");
    };
    drawPhotos();
    form.addEventListener("change", async (e) => {
      if (!e.target.matches || !e.target.matches("[data-phfile]")) return;
      const files = [...(e.target.files || [])].slice(0, PRODUCT_PHOTO_MAX - photos.length - pending.length - photoBusy);
      e.target.value = "";
      if (!files.length) return;
      if (!p) { files.forEach((file) => pending.push({ file, url: URL.createObjectURL(file) })); drawPhotos(); return; }
      photoBusy += files.length;
      drawPhotos();
      for (const file of files) {
        try { photos.push(await addProductPhoto(p.id, file, staff)); photosChanged = true; }
        catch (ex) { console.error("Photo not added:", ex); showToast(errText(ex, "Couldn't add the photo. Try again.")); }
        photoBusy--;
        drawPhotos();
      }
    });
    dlg.addEventListener("click", async (e) => {
      const pd = e.target.closest("[data-phpend]");
      if (pd) {
        const [x] = pending.splice(Number(pd.dataset.phpend), 1);
        if (x) URL.revokeObjectURL(x.url);
        drawPhotos();
        return;
      }
      const del = e.target.closest("[data-phdel]");
      if (del) {
        const ph = photos[Number(del.dataset.phdel)];
        if (!ph) return;
        const ok = await confirmDialog({ title: "Remove this photo?", message: "It's deleted from the product.", confirmLabel: "Remove", tone: "warning" });
        if (!ok) return;
        try {
          await removeProductPhoto(p.id, ph.path, staff);
          photos = photos.filter((x) => x.path !== ph.path);
          photosChanged = true;
          drawPhotos();
        } catch (ex) { console.error("Photo not removed:", ex); showToast(errText(ex, "Couldn't remove it. Try again.")); }
        return;
      }
      const mm = e.target.closest("[data-phmain]");
      if (mm) {
        const ph = photos[Number(mm.dataset.phmain)];
        if (!ph) return;
        try {
          await moveProductPhoto(p.id, ph.path, staff);
          photos = [ph, ...photos.filter((x) => x.path !== ph.path)];
          photosChanged = true;
          drawPhotos();
        } catch (ex) { console.error("Main photo not changed:", ex); showToast(errText(ex, "Couldn't change it. Try again.")); }
      }
    });
    dlg.addEventListener("close", () => {
      pending.forEach((x) => URL.revokeObjectURL(x.url));
      if (photosChanged && !savedOk) load();   // closed without saving: the list still shows the new photos
    });
    dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => dlg.close());

    // A product with stock: batch & expiry is switched with its own window, so the stock is converted properly
    const syncTrk = () => {
      const note = dlg.querySelector('[data-role="trknote"]');
      if (!note) return;
      note.textContent = x.tracked
        ? "It has stock. Turning this off adds its batches together into one amount on the Shelf and in JT storage."
        : "It has stock, so turning this on means entering the batch and expiry date of what's there now.";
      dlg.querySelector('[data-act="trk"]').textContent = x.tracked ? "Turn off…" : "Turn on…";
      form.elements.tracked.checked = !!x.tracked;
      packHint();
    };
    syncTrk();
    const trkBtn = dlg.querySelector('[data-act="trk"]');
    if (trkBtn) trkBtn.addEventListener("click", async () => {
      const on = !x.tracked;
      if (await trackingDialog(p, on, form.elements.batchLabel.value.trim())) {
        x.tracked = on;
        syncTrk();
        load();
      }
    });

    dlg.addEventListener("click", (e) => {
      if (e.target.closest('[data-act="alt-add"]')) {
        dlg.querySelector('[data-role="alts"]').insertAdjacentHTML("beforeend", altRow());
        const rows = dlg.querySelectorAll("[data-alt]");
        rows[rows.length - 1].querySelector("select").focus();
        syncSums();
        return;
      }
      const rm = e.target.closest('[data-act="alt-remove"]');
      if (rm) { rm.closest("[data-alt]").remove(); syncSums(); }
    });

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = form.elements;
      const btn = form.querySelector('[type="submit"]');
      btn.disabled = true;
      err.hidden = true;
      try {
        const savedId = await saveProduct(p ? p.id : "", {
          name: f.name.value, category: f.category.value, brand: f.brand.value, supplierId: f.supplierId.value,
          supplierCode: f.supplierCode.value,
          altSuppliers: [...form.querySelectorAll("[data-alt]")].map((r) => ({
            supplierId: r.querySelector('[data-a="supplierId"]').value,
            supplierCode: r.querySelector('[data-a="supplierCode"]').value,
            cost: r.querySelector('[data-a="cost"]').value,
            orderUnit: r.querySelector('[data-a="orderUnit"]').value,
            packSize: r.querySelector('[data-a="packSize"]').value,
          })).filter((a) => a.supplierId),
          stockUnit: f.stockUnit.value,
          orderUnit: f.orderUnit.value.trim() || f.stockUnit.value,
          packSize: f.packSize.value, cost: f.cost.value, price: f.price.value, barcode: f.barcode.value,
          dosePer: f.dosePer.value, doseUnit: f.doseUnit.value,
          usage: f.usage.value,
          perUse: f.perUse.value, openDays: f.openDays.value,
          machine: f.machine ? f.machine.value : "", warnLeft: f.warnLeft ? f.warnLeft.value : "",
          kitOkShort: f.kitOkShort ? f.kitOkShort.value : "", kitOkOver: f.kitOkOver ? f.kitOkOver.value : "",
          batchLabel: f.batchLabel.value,
          countFreq: f.countFreq.value, countDay: f.countDay.value, countWhere: f.countWhere.value,
          shelfPos: f.shelfPos.value, jtPos: f.jtPos.value,
          homePlace: f.homePlace ? f.homePlace.value : (x.homePlace || ""),
          investigate: f.investigate.value, investigateOver: f.investigateOver.value,
          reorder: { shelf: f.reShelf.value, jt: f.reJt.value },
          tracked: hasStock ? x.tracked : f.tracked.checked, active: f.active.checked, notes: f.notes.value,
        }, staff);
        let photoFails = 0;
        for (const x of pending) {
          btn.textContent = "Adding photos…";
          try { await addProductPhoto(savedId, x.file, staff); }
          catch (ex) { console.error("Photo not added:", ex); photoFails++; }
        }
        savedOk = true;
        dlg.close();
        showToast(`${isNew ? "Product added" : "Product saved"}${photoFails
          ? `. ${plural(photoFails, "photo")} couldn't be added: open it and add ${photoFails === 1 ? "it" : "them"} again.` : ""}`);
        if (onSaved) onSaved(savedId); else load();
      } catch (ex) {
        console.error("Save product failed:", ex);
        err.textContent = errText(ex, "Couldn't save. Try again.");
        err.hidden = false;
        btn.disabled = false;
      }
    });
    form.elements.name.focus();
  }

  /* ---------- Batch & expiry on / off for a product that has stock ---------- */
  async function trackingDialog(p, on, labelTyped = "") {
    if (st.invs.some((v) => v.productId === p.id)) {
      showToast(`${p.name} has an open investigation. Close it first, then change this.`);
      return false;
    }
    if (!on) {
      const ok = await confirmDialog({
        title: `Stop tracking batch and expiry for ${p.name}?`,
        message: `Its batches are added together: Shelf ${p.stock.shelf}, JT storage ${p.stock.jt}. ` +
          "Their batch numbers and expiry dates are dropped, and expiry warnings stop. The totals don't change.",
        confirmLabel: "Turn it off", tone: "warning",
      });
      if (!ok) return false;
      try {
        await setTracking(p, false, [], staff);
        showToast("Batch and expiry turned off");
        return true;
      } catch (ex) {
        console.error("Tracking off failed:", ex);
        showToast(errText(ex, "Couldn't change it. Try again."));
        return false;
      }
    }

    const bl = labelTyped || batchName(p);
    const blLow = bl.toLowerCase();
    // Each spot that holds it: the Main shelf, each room or machine, and JT storage
    const inPlace = new Map();
    st.lots.forEach((l) => {
      if (l.productId === p.id && l.loc === "shelf" && l.place) inPlace.set(l.place, (inPlace.get(l.place) || 0) + l.qty);
    });
    const spots = [
      { key: "shelf", loc: "shelf", place: "", label: inPlace.size ? MAIN_SHELF : "Shelf", qty: mainQty(p) },
      ...[...inPlace].map(([id, n]) => ({ key: `@${id}`, loc: "shelf", place: id, label: placeName(st.places, id), qty: n })),
      { key: "jt", loc: "jt", place: "", label: "JT storage", qty: p.stock.jt },
    ].filter((s) => s.qty > 0);
    const spotOf = (k) => spots.find((s) => s.key === k);
    const row = (qty = "") => `
      <div class="inv-trk-row" data-trkrow>
        <input class="fe-input" data-k="batch" maxlength="40" placeholder="${esc(bl)} number" aria-label="${esc(bl)} number" autocomplete="off" />
        <input class="fe-input" data-k="expiry" type="date" aria-label="Expiry date" />
        <input class="fe-input inv-num" data-k="qty" type="number" min="1" step="1" inputmode="numeric" value="${qty}" aria-label="How many" />
        <button type="button" class="ib-tool is-danger" data-act="trk-rm" aria-label="Remove" title="Remove">×</button>
      </div>`;

    return new Promise((resolve) => {
      let saved = false;
      const dlg = openDialog("inv-dlg", `
        <form class="lh-form" novalidate>
          <div class="lh-dialog-head"><h3>Track ${esc(blLow)} and expiry: ${esc(p.name)}</h3>
            <p>Check the labels of what's there now and enter each ${esc(blLow)} with its expiry date. They need to add up to
              what's in stock, so the totals don't change.</p></div>
          ${spots.map((s) => `
            <section class="inv-trk-sec" data-loc="${esc(s.key)}">
              <h4>${esc(s.label)} <small data-role="sum"></small></h4>
              <div class="inv-trk-head"><span>${esc(bl)}</span><span>Expiry</span><span>How many</span><span></span></div>
              <div data-role="rows">${row(s.qty)}</div>
              <button type="button" class="hx-add" data-act="trk-add">+ Another ${esc(blLow)}</button>
            </section>`).join("")}
          <small class="fe-note">Only a month and year on the box? Use the last day of that month.</small>
          <p class="lh-error" role="alert" hidden></p>
          <div class="lh-actions">
            <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
            <button type="submit" class="lh-btn is-primary">Turn on batch &amp; expiry</button>
          </div>
        </form>`);
      const form = dlg.querySelector("form");
      const err = dlg.querySelector(".lh-error");

      const sync = () => dlg.querySelectorAll(".inv-trk-sec").forEach((sec) => {
        const spot = spotOf(sec.dataset.loc);
        const typed = [...sec.querySelectorAll('[data-k="qty"]')].reduce((a, el) => a + (parseInt(el.value, 10) || 0), 0);
        const sum = sec.querySelector('[data-role="sum"]');
        sum.textContent = `${typed} of ${plural(spot.qty, p.stockUnit)}`;
        sum.className = typed === spot.qty ? "is-ok" : "is-bad";
        const rows = sec.querySelectorAll("[data-trkrow]");
        rows.forEach((r) => { r.querySelector('[data-act="trk-rm"]').hidden = rows.length < 2; });
      });
      sync();
      form.addEventListener("input", sync);

      dlg.addEventListener("click", (e) => {
        if (e.target.closest('[data-act="cancel"]')) { dlg.close(); return; }
        const add = e.target.closest('[data-act="trk-add"]');
        if (add) {
          const sec = add.closest(".inv-trk-sec");
          sec.querySelector('[data-role="rows"]').insertAdjacentHTML("beforeend", row());
          const rows = sec.querySelectorAll("[data-trkrow]");
          rows[rows.length - 1].querySelector('[data-k="batch"]').focus();
          sync();
          return;
        }
        const rm = e.target.closest('[data-act="trk-rm"]');
        if (rm) { rm.closest("[data-trkrow]").remove(); sync(); }
      });

      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        err.hidden = true;
        const splits = [];
        try {
          dlg.querySelectorAll(".inv-trk-sec").forEach((sec) => {
            const spot = spotOf(sec.dataset.loc);
            let total = 0;
            sec.querySelectorAll("[data-trkrow]").forEach((r) => {
              const batch = r.querySelector('[data-k="batch"]').value.trim();
              const exp = r.querySelector('[data-k="expiry"]');
              const qty = parseInt(r.querySelector('[data-k="qty"]').value, 10);
              if (!batch && !exp.value && !qty) return;   // an empty extra row
              if (!batch) throw new Error(`Enter the ${blLow} number for each row.`);
              if (!exp.value) {
                throw new Error(exp.validity && exp.validity.badInput
                  ? "One of the expiry dates doesn't exist. Check the day (e.g. September has 30 days)."
                  : `Enter the expiry date for ${bl} ${batch}.`);
              }
              if (!(qty >= 1)) throw new Error(`Enter how many for ${bl} ${batch}.`);
              total += qty;
              splits.push({ loc: spot.loc, place: spot.place, batch, expiry: exp.value, qty });
            });
            if (total !== spot.qty) {
              throw new Error(`${spot.label}: ${total} entered, but there ${spot.qty === 1 ? "is" : "are"} ${plural(spot.qty, p.stockUnit)}. They need to add up.`);
            }
          });
        } catch (ex) {
          err.textContent = ex.message;
          err.hidden = false;
          return;
        }
        const btn = form.querySelector('[type="submit"]');
        btn.disabled = true;
        btn.textContent = "Saving…";
        try {
          await setTracking(p, true, splits, staff);
          saved = true;
          dlg.close();
          showToast(`${p.name} now tracks ${blLow} and expiry`);
        } catch (ex) {
          console.error("Tracking on failed:", ex);
          err.textContent = errText(ex, "Couldn't save. Try again.");
          err.hidden = false;
          btn.disabled = false;
          btn.textContent = "Turn on batch & expiry";
        }
      });
      dlg.addEventListener("close", () => resolve(saved));
      const first = dlg.querySelector('[data-k="batch"]');
      if (first) first.focus();
    });
  }

  // Correct one batch's number or expiry (the quantity stays the same)
  function editLotDialog(p, lot) {
    const bl = batchName(p);
    const other = lotsOf(p.id).find((l) => l.loc !== lot.loc && l.batch === lot.batch && l.expiry === lot.expiry);
    return new Promise((resolve) => {
      let saved = false;
      const d2 = openDialog("inv-dlg", `
        <form class="lh-form" novalidate>
          <div class="lh-dialog-head"><h3>Correct ${esc(bl.toLowerCase())}: ${esc(p.name)}</h3>
            <p>${esc(locLabel(lot.loc))} · ${esc(batchText(p, lot.batch) || "No number")} · Exp ${esc(niceDate(lot.expiry) || "none")} ·
              ${esc(plural(lot.qty, p.stockUnit))}. For a typo or a wrong date: how many stays the same.</p></div>
          <div class="inv-two">
            <label class="lh-field"><span class="lh-label">${esc(bl)} number</span>
              <input name="batch" maxlength="40" value="${esc(lot.batch)}" autocomplete="off" /></label>
            <label class="lh-field"><span class="lh-label">Expiry date</span>
              <input name="expiry" type="date" value="${esc(lot.expiry)}" /></label>
          </div>
          ${other ? `<label class="fe-check"><input type="checkbox" name="both" checked />
            Also correct the ${esc(plural(other.qty, p.stockUnit))} of the same ${esc(bl.toLowerCase())} in ${esc(locLabel(other.loc))}</label>` : ""}
          ${p.usage === "kit" ? `<small class="fe-note">Vials already taken into injectors' kits keep the details they had.</small>` : ""}
          <p class="lh-error" role="alert" hidden></p>
          <div class="lh-actions">
            <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
            <button type="submit" class="lh-btn is-primary">Save</button>
          </div>
        </form>`);
      const form = d2.querySelector("form");
      const err = d2.querySelector(".lh-error");
      d2.querySelector('[data-act="cancel"]').addEventListener("click", () => d2.close());
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        err.hidden = true;
        const f = form.elements;
        if (f.expiry.validity && f.expiry.validity.badInput) {
          err.textContent = "That expiry date doesn't exist. Check the day (e.g. September has 30 days).";
          err.hidden = false;
          return;
        }
        const btn = form.querySelector('[type="submit"]');
        btn.disabled = true;
        try {
          await correctLot(p, lot, { batch: f.batch.value, expiry: f.expiry.value, both: !!(f.both && f.both.checked) }, staff);
          saved = true;
          d2.close();
          showToast(`${bl} details corrected`);
        } catch (ex) {
          console.error("Correct batch failed:", ex);
          err.textContent = errText(ex, "Couldn't save. Try again.");
          err.hidden = false;
          btn.disabled = false;
        }
      });
      d2.addEventListener("close", () => resolve(saved));
      form.elements.batch.focus();
      form.elements.batch.select();
    });
  }

  /* ---------- Supplier editor ---------- */
  function editSupplier(s) {
    const isNew = !s;
    const x = s || { active: true };
    const val = (v) => esc(v || "");
    const noFill = 'autocomplete="off" data-lpignore="true" data-1p-ignore data-bwignore data-form-type="other"';
    const on = x.active !== false;
    const dlg = openDialog("inv-dlg sup-dlg", `
      <form class="sup-form" novalidate>
        <header class="sup-head">
          <div><h3>${isNew ? "New supplier" : `Edit ${esc(x.name)}`}</h3>
            <p>Purchase orders are emailed to the order email, with the CC copied in.</p></div>
          <label class="sup-active${on ? "" : " is-off"}"><input type="checkbox" name="active"${on ? " checked" : ""} />
            <span class="sup-switch" aria-hidden="true"></span><span data-role="activetxt">${on ? "Active" : "Inactive"}</span></label>
        </header>

        <div class="sup-body">
          <div class="sup-col">
            <section class="sup-sec"><h4>Company</h4>
              <label class="lh-field"><span class="lh-label">Company name</span>
                <input name="company" maxlength="120" ${noFill} value="${val(x.name)}" /></label>
              <div class="sup-two">
                <label class="lh-field"><span class="lh-label">Our account number</span>
                  <input name="accountNo" maxlength="60" ${noFill} placeholder="Optional" value="${val(x.accountNo)}" /></label>
                <label class="lh-field"><span class="lh-label">Website</span>
                  <input name="website" maxlength="300" ${noFill} placeholder="Optional" value="${val(x.website)}" /></label>
              </div>
              <label class="lh-field"><span class="lh-label">Address</span>
                <input name="address" maxlength="300" ${noFill} placeholder="Optional" value="${val(x.address)}" /></label>
            </section>

            <section class="sup-sec"><h4>Who to order from</h4>
              <div class="sup-two">
                <label class="lh-field"><span class="lh-label">Contact person</span>
                  <input name="contactName" maxlength="120" ${noFill} placeholder="e.g. Joshua Harry" value="${val(x.contactName)}" /></label>
                <label class="lh-field"><span class="lh-label">Phone</span>
                  <input name="phone" maxlength="40" ${noFill} placeholder="Optional" value="${val(x.phone)}" /></label>
              </div>
              <div class="sup-two">
                <label class="lh-field"><span class="lh-label">Order email</span>
                  <input name="email" type="email" maxlength="254" ${noFill} value="${val(x.email)}" /></label>
                <label class="lh-field"><span class="lh-label">CC on orders</span>
                  <input name="ccEmail" type="email" maxlength="254" ${noFill} placeholder="Optional" value="${val(x.ccEmail)}" /></label>
              </div>
            </section>

            <section class="sup-sec"><h4>Ordering notes <small>optional</small></h4>
              <label class="lh-field"><span class="lh-label">Notes for staff</span>
                <textarea name="orderNotes" rows="3" maxlength="1000"
                  placeholder="e.g. Orders before 2pm ship same day. Minimum order $200.">${esc(x.orderNotes || "")}</textarea></label>
              <small class="fe-note">Shown to staff on every purchase order for this supplier. Not sent to the supplier.</small>
            </section>
          </div>

          <div class="sup-col">
            <section class="sup-sec"><h4>Purchase order email <small>optional</small></h4>
              <p class="fe-note">Fills in the email when an order is sent to this supplier. Staff can still change it before sending.
                Put <strong>{Order table}</strong> on its own line to choose where the order goes, e.g. above a footer.
                Without it, the order goes after your message. Leave both empty to use the standard wording.</p>
              <label class="lh-field"><span class="lh-label">Subject</span>
                <input name="emailSubject" maxlength="200" data-tpl ${noFill} placeholder="Purchase order {PO number} from Dermedica" value="${val(x.emailSubject)}" /></label>
              <label class="lh-field"><span class="lh-label">Message</span>
                <textarea name="emailBody" rows="6" maxlength="5000" data-tpl
                  placeholder="Hi {Contact first name},&#10;&#10;Please find our order {PO number} below.&#10;&#10;{Order table}&#10;&#10;Thank you,&#10;{My name}">${esc(x.emailBody || "")}</textarea></label>
              <div class="inv-tags"><small class="muted">Insert:</small>${PO_EMAIL_TAGS.map(([t, help]) =>
                `<button type="button" class="ch-chip" data-tag="${esc(t)}" title="${esc(help)}">${esc(t)}</button>`).join("")}</div>
            </section>

            <section class="sup-sec"><h4>Preview <small data-role="pvnote"></small></h4>
              <div class="sup-pv-card">
                <div class="sup-pv-row"><span>To</span><strong data-role="pvto"></strong></div>
                <div class="sup-pv-row"><span>Subject</span><strong data-role="pvsub"></strong></div>
                <div class="sup-pv-body" data-role="pvbody"></div>
                <div class="sup-pv-order" data-role="pvorder" aria-hidden="true"><b data-role="pvnum"></b><i></i><i></i><i></i>
                  <small>The order's items, codes and quantities are added here</small></div>
              </div>
            </section>
          </div>
        </div>

        <footer class="sup-foot">
          <p class="lh-error" role="alert" hidden></p>
          <span class="inv-spacer"></span>
          <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
          <button type="submit" class="lh-btn is-primary">${isNew ? "Add supplier" : "Save"}</button>
        </footer>
      </form>`);
    const form = dlg.querySelector("form");
    const f = form.elements;
    const err = dlg.querySelector(".lh-error");
    const $d = (r) => dlg.querySelector(`[data-role="${r}"]`);
    dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => dlg.close());

    // Active switch: its wording follows it
    f.active.addEventListener("change", () => {
      $d("activetxt").textContent = f.active.checked ? "Active" : "Inactive";
      f.active.closest(".sup-active").classList.toggle("is-off", !f.active.checked);
    });

    // Live preview with sample details. {Order table} shows where the order goes; other unfilled tags (typos) are highlighted.
    const orderMock = (num) => `<div class="sup-pv-order is-inline" aria-hidden="true"><b>Purchase order ${esc(num)}</b>
      <i></i><i></i><i></i><small>The order's items, codes and quantities go here</small></div>`;
    const typo = /\{(?!\s*order\s+table\s*\})[^{}]+\}/gi;
    const paras = (t, num) => t.trim().split(/\n{2,}/).map((p) => {
      if (/^\{\s*order\s+table\s*\}$/i.test(p.trim())) return orderMock(num);
      return `<p>${esc(p).replace(/\n/g, "<br>").replace(typo, "<mark>$&</mark>")
        .replace(new RegExp(PO_ORDER_TAG_RE.source, "gi"), `</p>${orderMock(num)}<p>`)}</p>`;
    }).join("").replace(/<p>(\s|<br>)*<\/p>/g, "");
    const drawPreview = () => {
      const sup = { name: f.company.value.trim(), contactName: f.contactName.value.trim(), accountNo: f.accountNo.value.trim() };
      const po = { number: poNumberBase(sup.name || "Supplier"), orderDate: dayKey(), lines: [{}, {}, {}] };
      const tpl = { po, supplier: sup, staff };
      const subj = f.emailSubject.value.trim();
      const body = f.emailBody.value.trim();
      const first = sup.contactName.split(/\s+/)[0];
      $d("pvto").textContent = [f.email.value.trim() || "No order email yet", f.ccEmail.value.trim() && `cc ${f.ccEmail.value.trim()}`]
        .filter(Boolean).join(" · ");
      $d("pvsub").textContent = subj ? fillPoTemplate(subj, tpl) : `Purchase order ${po.number} - Dermedica`;
      $d("pvbody").innerHTML = body ? paras(fillPoTemplate(body, tpl), po.number)
        : `<p>Hi ${esc(first || "there")},</p><p>Please see our purchase order <strong>${esc(po.number)}</strong> below${
            sup.accountNo ? ` (account ${esc(sup.accountNo)})` : ""}.</p><p>Please reply to confirm the order, pricing and the expected delivery date.</p>
          <p>Kind regards,<br>${esc((staff && staff.name) || "The team")}<br>Dermedica</p>`;
      $d("pvnum").textContent = `Purchase order ${po.number}`;
      $d("pvnote").textContent = subj || body ? "with sample details" : "standard wording";
      $d("pvorder").hidden = !!body && PO_ORDER_TAG_RE.test(body);   // shown in place instead
    };
    drawPreview();
    form.addEventListener("input", drawPreview);

    // Insert buttons: put the placeholder where the cursor is, in the subject or message (whichever was used last)
    let tplField = f.emailBody;
    form.querySelectorAll("[data-tpl]").forEach((el) => el.addEventListener("focus", () => { tplField = el; }));
    dlg.addEventListener("click", (e) => {
      const b = e.target.closest("[data-tag]");
      if (!b) return;
      const el = tplField;
      const at = el.selectionStart ?? el.value.length;
      const end = el.selectionEnd ?? at;
      el.value = el.value.slice(0, at) + b.dataset.tag + el.value.slice(end);
      el.focus();
      el.setSelectionRange(at + b.dataset.tag.length, at + b.dataset.tag.length);
      drawPreview();
    });

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = form.querySelector('[type="submit"]');
      btn.disabled = true;
      err.hidden = true;
      try {
        await saveSupplier(s ? s.id : "", {
          name: f.company.value, contactName: f.contactName.value, phone: f.phone.value, email: f.email.value,
          ccEmail: f.ccEmail.value, accountNo: f.accountNo.value, website: f.website.value, address: f.address.value,
          orderNotes: f.orderNotes.value, active: f.active.checked,
          emailSubject: f.emailSubject.value, emailBody: f.emailBody.value,
        }, staff);
        dlg.close();
        showToast(isNew ? "Supplier added" : "Supplier saved");
        load();
      } catch (ex) {
        console.error("Save supplier failed:", ex);
        err.textContent = errText(ex, "Couldn't save. Try again.");
        err.hidden = false;
        btn.disabled = false;
      }
    });
    f.company.focus();
  }

  /* ---------- Stock actions: add, count, move, write off ---------- */
  function stockAction(p, mode) {
    const lots = lotsOf(p.id);
    // Untracked: each spot counted on its own (the Main shelf, each room or machine holding it, JT storage)
    const held = st.lots.filter((l) => l.productId === p.id && l.loc === "shelf" && l.place);
    const spots = [
      { loc: "shelf", place: "", label: held.length ? MAIN_SHELF : "Shelf", qty: mainQty(p) },
      ...held.map((l) => ({ loc: "shelf", place: l.place, label: lotWhere(l), qty: l.qty })),
      { loc: "jt", place: "", label: "JT storage", qty: p.stock.jt },
    ];
    const unit = p.stockUnit;
    const lotLabel = (l) => `${lotWhere(l)} · ${batchText(p, l.batch)} · Exp ${niceDate(l.expiry)} · ${plural(l.qty, unit)}`;
    // Boxed products (e.g. 50 vials in a box): counted as full boxes + loose, and the total is what's saved
    const per = Math.max(1, parseInt(p.packSize, 10) || 1);
    const boxed = per > 1;
    const ou = p.orderUnit || "box";
    const countCell = (attr, qty, label) => (!boxed
      ? `<input class="fe-input inv-num" type="number" min="0" step="1" ${attr} value="${qty}" aria-label="${esc(label)}" />`
      : `<span class="inv-bx" ${attr}>
          <input class="fe-input inv-num" type="number" min="0" step="1" data-bxb value="${Math.floor(qty / per)}" aria-label="${esc(`${label}: full ${unitPlural(ou)}`)}" />
          <small>${esc(unitPlural(ou))} +</small>
          <input class="fe-input inv-num" type="number" min="0" step="1" data-bxl value="${qty % per}" aria-label="${esc(`${label}: loose ${unitPlural(unit)}`)}" />
          <small>${esc(unitPlural(unit))}</small><em data-bxeq>= ${qty}</em></span>`);
    const readCount = (el) => {
      if (!el) return NaN;
      if (!boxed) return parseInt(el.value, 10);
      const b = el.querySelector("[data-bxb]").value, l = el.querySelector("[data-bxl]").value;
      return b === "" && l === "" ? NaN : (parseInt(b, 10) || 0) * per + (parseInt(l, 10) || 0);
    };
    const sysText = (n) => `${n}${boxed && boxText(p, n) ? ` <small class="muted">(${esc(boxText(p, n))})</small>` : ""}`;
    const qtyField = (label) => `<label class="lh-field"><span class="lh-label">${label}</span>
      <div class="fe-num"><input class="fe-input" name="qty" type="number" min="1" step="1" /><span>${esc(unitPlural(unit))}</span></div></label>`;
    let inner = "";
    let title = "";
    let sub = "";

    if (mode === "add") {
      title = "Add stock";
      sub = "For opening balances and stock found. Deliveries go through Receive delivery, so they're matched to their purchase order.";
      inner = `
        <div class="lh-field"><span class="lh-label">Where</span>${seg("loc", LOCATIONS.map((l) => [l.key, l.label]), "shelf")}</div>
        ${p.tracked ? `<div class="inv-two">
        <label class="lh-field"><span class="lh-label">${esc(batchName(p))} number</span><input name="batch" maxlength="40" autocomplete="off" /></label>
          <label class="lh-field"><span class="lh-label">Expiry date</span><input name="expiry" type="date" /></label></div>` : ""}
        <div class="inv-two">
          ${qtyField("How many")}
          <label class="lh-field"><span class="lh-label">Date added</span>
            <input type="date" name="date" value="${dayKey()}" max="${dayKey()}" /></label>
        </div>
        <p class="inv-hint" data-role="wodate" hidden></p>
        <label class="lh-field"><span class="lh-label">Reason</span><select class="fb-select" name="reason">${ADD_REASONS.map((r) => `<option>${r}</option>`).join("")}</select></label>`;
    } else if (mode === "count") {
      title = "Count stock";
      sub = "Enter what's physically there. Any difference is logged.";
      inner = p.tracked
            ? (lots.length ? `<table class="inv-table"><thead><tr><th>Storage</th><th>${esc(batchName(p))}</th><th>Expiry</th><th>System</th><th>Counted</th></tr></thead><tbody>${
            lots.map((l, i) => `<tr><td>${esc(lotWhere(l))}</td><td>${esc(l.batch)}</td><td>${esc(niceDate(l.expiry))}</td><td>${sysText(l.qty)}</td>
              <td>${countCell(`data-count="${i}"`, l.qty, `Counted: ${lotWhere(l)} ${l.batch}`)}</td></tr>`).join("")}</tbody></table>
            <small class="fe-note">A batch that isn't listed? Close this and use Add stock.</small>`
          : '<p class="tb-none">Nothing in stock yet. Use Add stock to enter what you have, with its batch and expiry.</p>')
        : `<table class="inv-table"><thead><tr><th>Where</th><th>System</th><th>Counted</th></tr></thead><tbody>${
            spots.map((s, i) => `<tr><td>${esc(s.label)}</td><td>${sysText(s.qty)}</td>
              <td>${countCell(`data-countspot="${i}"`, s.qty, `Counted: ${s.label}`)}</td></tr>`).join("")}</tbody></table>`;
    } else if (mode === "move") {
      title = "Move stock";
      sub = "Between the Shelf and JT storage. Both sides are logged together.";
      const from = p.stock.shelf > 0 || p.stock.jt <= 0 ? "shelf" : "jt";
      inner = `
        <div class="lh-field"><span class="lh-label">Direction</span>${seg("from", [["shelf", "Shelf → JT storage"], ["jt", "JT storage → Shelf"]], from)}</div>
        ${p.tracked ? `<label class="lh-field"><span class="lh-label">${esc(batchName(p))}</span><select class="fb-select" name="lot"></select></label>` : ""}
        ${qtyField("How many")}
        <p class="inv-hint" data-role="avail"></p>`;
    } else {
      title = "Write off stock";
      sub = "Removes stock that can't be used. The reason is logged. Used on a patient without a portal record? Use Used on a patient instead, so it counts as usage, not waste.";
      inner = `
        ${p.tracked
          ? (lots.length ? `<label class="lh-field"><span class="lh-label">${esc(batchName(p))}</span><select class="fb-select" name="lot">${lots.map((l, i) =>
              `<option value="${i}">${esc(lotLabel(l))}${expiryState(l.expiry) === "expired" ? " · EXPIRED" : ""}</option>`).join("")}</select></label>`
            : '<p class="tb-none">There is no stock to write off.</p>')
          : `<div class="lh-field"><span class="lh-label">From</span>${seg("loc", LOCATIONS.map((l) => [l.key, `${l.label} (${p.stock[l.key]})`]), p.stock.shelf > 0 ? "shelf" : "jt")}</div>`}
        <div class="inv-two">
          ${qtyField("How many")}
          <label class="lh-field"><span class="lh-label">Date written off</span>
            <input type="date" name="date" value="${dayKey()}" max="${dayKey()}" /></label>
        </div>
        <p class="inv-hint" data-role="wodate" hidden></p>
        <label class="lh-field"><span class="lh-label">Reason</span><select class="fb-select" name="reason">${WRITEOFF_REASONS.map((r) => `<option>${r}</option>`).join("")}</select></label>`;
    }

    return new Promise((resolve) => {
      let saved = false;
      const dlg = openDialog("inv-dlg", `
        <form class="lh-form" novalidate>
          <div class="lh-dialog-head"><h3>${title}: ${esc(p.name)}</h3><p>${esc(sub)}</p></div>
          ${inner}
          <label class="lh-field"><span class="lh-label">Note (optional)</span><input name="note" maxlength="500" /></label>
          <p class="lh-error" role="alert" hidden></p>
          <div class="lh-actions">
            <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
            <button type="submit" class="lh-btn is-primary">${title}</button>
          </div>
        </form>`);
      const form = dlg.querySelector("form");
      const err = dlg.querySelector(".lh-error");
      const f = form.elements;

      // Boxed count: the total under the boxes + loose follows what's typed
      form.addEventListener("input", (e) => {
        const w = e.target.closest(".inv-bx");
        if (!w) return;
        const n = readCount(w);
        w.querySelector("[data-bxeq]").textContent = Number.isFinite(n) ? `= ${n}` : "";
      });

      // Move: the batches (oldest expiry first) and how many are available
      const moveLots = () => lots.filter((l) => l.loc === f.from.value && !l.place);   // rooms: Move to a place
      const syncMove = () => {
        if (mode !== "move") return;
        let avail = f.from.value === "shelf" ? mainQty(p) : p.stock.jt;
        if (p.tracked) {
          const list = moveLots();
          f.lot.innerHTML = list.length
            ? list.map((l, i) => `<option value="${i}">${esc(`${batchText(p, l.batch)} · Exp ${niceDate(l.expiry)} · ${plural(l.qty, unit)}`)}</option>`).join("")
            : '<option value="">Nothing here to move</option>';
          const l = list[Number(f.lot.value)];
          avail = l ? l.qty : 0;
        }
        dlg.querySelector('[data-role="avail"]').textContent = `Available to move: ${plural(avail, unit)}.`;
      };
      syncMove();
      
      // Write-off and Add stock: an earlier date says what happens to it
      if ((mode === "writeoff" || mode === "add") && f.date) {
        const hint = dlg.querySelector('[data-role="wodate"]');
        const syncDate = () => {
          const v = f.date.value;
          const early = /^\d{4}-\d{2}-\d{2}$/.test(v) && v < dayKey();
          hint.hidden = !early;
          if (early) hint.textContent = `Dated ${niceDate(v)}. It's logged as ${mode === "add" ? "added" : "written off"} that day, `
            + "and opening counts done since then are corrected.";
        };
        f.date.addEventListener("input", syncDate);
        syncDate();
      }
      form.addEventListener("change", (e) => { if (e.target.name === "from") syncMove(); if (e.target.name === "lot" && mode === "move") {
        const l = moveLots()[Number(f.lot.value)];
        dlg.querySelector('[data-role="avail"]').textContent = `Available to move: ${plural(l ? l.qty : 0, unit)}.`;
      } });

      dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => dlg.close());
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        err.hidden = true;
        const qty = f.qty ? parseInt(f.qty.value, 10) : 0;
        let ops = [];
        let reason = f.reason ? f.reason.value : "";
        try {
          if (mode === "add") {
            if (!(qty >= 1)) throw new Error("Enter how many.");
            if (f.date && (!/^\d{4}-\d{2}-\d{2}$/.test(f.date.value) || f.date.value > dayKey())) {
              throw new Error(f.date.validity && f.date.validity.badInput
                ? "That date doesn't exist. Check the day." : "Choose the date it was added. It can't be in the future.");
            }
            if (p.tracked && !f.batch.value.trim()) throw new Error(`Enter the ${batchName(p).toLowerCase()} number.`);
            if (p.tracked && !f.expiry.value) {
              throw new Error(f.expiry.validity && f.expiry.validity.badInput
                ? "That expiry date doesn't exist. Check the day (e.g. September has 30 days). If the box only shows a month and year, use the last day of that month."
                : "Enter the expiry date.");
            }
            ops = [{ loc: f.loc.value, batch: p.tracked ? f.batch.value : "", expiry: p.tracked ? f.expiry.value : "", delta: qty }];
          } else if (mode === "count") {
            if (p.tracked) {
              ops = lots.map((l, i) => {
                const n = readCount(form.querySelector(`[data-count="${i}"]`));
                if (!(n >= 0)) throw new Error("Enter a count of 0 or more for every batch.");
                return { loc: l.loc, place: l.place, batch: l.batch, expiry: l.expiry, delta: n - l.qty };
              });
            } else {
              ops = spots.map((s, i) => {
                const n = readCount(form.querySelector(`[data-countspot="${i}"]`));
                if (!(n >= 0)) throw new Error("Enter a count of 0 or more.");
                return { loc: s.loc, place: s.place, delta: n - s.qty };
              });
            }
            reason = "Stock count";
          } else if (mode === "move") {
            if (!(qty >= 1)) throw new Error("Enter how many to move.");
            const from = f.from.value;
            const to = from === "shelf" ? "jt" : "shelf";
            const l = p.tracked ? moveLots()[Number(f.lot.value)] : null;
            if (p.tracked && !l) throw new Error("There's nothing in that storage to move.");
            const b = l ? l.batch : "";
            const x = l ? l.expiry : "";
            ops = [{ loc: from, batch: b, expiry: x, delta: -qty }, { loc: to, batch: b, expiry: x, delta: qty }];
            reason = `${locLabel(from)} → ${locLabel(to)}`;
          } else {
            if (!(qty >= 1)) throw new Error("Enter how many to write off.");
            if (f.date && (!/^\d{4}-\d{2}-\d{2}$/.test(f.date.value) || f.date.value > dayKey())) {
              throw new Error(f.date.validity && f.date.validity.badInput
                ? "That date doesn't exist. Check the day." : "Choose the date it was written off. It can't be in the future.");
            }
            if (p.tracked) {
              const l = lots[Number(f.lot.value)];
              if (!l) throw new Error("There is no stock to write off.");
              ops = [{ loc: l.loc, place: l.place, batch: l.batch, expiry: l.expiry, delta: -qty }];
            } else {
              ops = [{ loc: f.loc.value, delta: -qty }];
            }
          }
        } catch (ex) {
          err.textContent = ex.message;
          err.hidden = false;
          return;
        }
        const btn = form.querySelector('[type="submit"]');
        btn.disabled = true;
        btn.textContent = "Saving…";
        try {
          const dated = (mode === "writeoff" || mode === "add") && f.date;
          const res = await applyStock(p, { type: mode, ops, reason, note: f.note.value, date: dated ? f.date.value : "" }, staff);
          saved = true;
          dlg.close();
          const bd = (res && res.backdated) || {};
          const early = dated && f.date.value < dayKey();
          showToast(mode === "move" ? "Stock moved" : mode === "count" ? "Count saved"
            : [`${mode === "add" ? "Stock added" : "Stock written off"}${early ? `, dated ${niceDate(f.date.value)}` : ""}.`,
              bd.lines ? `${bd.lines} count line${bd.lines === 1 ? "" : "s"} corrected${bd.closed ? `, ${bd.closed} investigation${bd.closed === 1 ? "" : "s"} closed` : ""}.` : "",
              bd.skipped && bd.skipped.length ? `Already accepted, so not changed: ${bd.skipped.join(", ")}.` : ""].filter(Boolean).join(" "));
        } catch (ex) {
          console.error("Stock change failed:", ex);
          err.textContent = errText(ex, "Couldn't save. Try again.");
          err.hidden = false;
          btn.disabled = false;
          btn.textContent = title;
        }
      });
      dlg.addEventListener("close", () => resolve(saved));
    });
  }

  // The counted side of the three counters: the last opening count, and whether it matched digital
  function countLine(pid, loc) {
    const c = st.lastCounts.get(`${pid}|${loc}`);
    if (!c) return '<small class="ivx-cl">Not counted yet</small>';
    const d = niceDate(c.dateKey);
    const inv = c.invIds.map((iid) => st.invs.find((v) => v.id === iid)).find(Boolean);
    if (inv) return `<small class="ivx-cl is-bad">Counted ${c.counted} on ${esc(d)} · <a href="#/inventory/investigations/${esc(inv.id)}">Investigating</a></small>`;
    if (c.statuses.includes("open")) return `<small class="ivx-cl is-warn">Counted ${c.counted} on ${esc(d)} · difference to review</small>`;
    if (c.statuses.includes("investigating")) return `<small class="ivx-cl">Counted ${c.counted} on ${esc(d)} · investigated</small>`;
    if (c.statuses.some((s) => s === "accepted" || s === "explained")) return `<small class="ivx-cl">Counted ${c.counted} on ${esc(d)} · difference resolved</small>`;
    return `<small class="ivx-cl is-ok">Counted ${c.counted} on ${esc(d)} ✓ matched</small>`;
  }

  // A count still to review can be fixed here (Manage inventory). Investigations are closed from the investigation.
  const canFix = (pid, loc) => {
    const c = st.lastCounts.get(`${pid}|${loc}`);
    return canManage && !!c && c.statuses.includes("open") && !c.statuses.includes("investigating");
  };
  const fixBtn = (pid, loc) => (canFix(pid, loc)
    ? `<button type="button" class="lh-btn inv-pd-fix" data-fix="${esc(pid)}" data-loc="${loc}">Fix difference</button>` : "");

  // The product window: the latest opening count of the Shelf, as its own card
  function shelfCountCard(p) {
    const c = st.lastCounts.get(`${p.id}|shelf`);
    const inCount = (p.countFreq || "never") !== "never" && p.countWhere !== "jt";
    if (!c) {
      return `<div class="inv-pd-loc is-count is-none"><span>Shelf · counted</span><strong>—</strong>
        <small>${inCount ? "No opening count yet" : "Not in the opening count"}</small></div>`;
    }
    const matched = c.counted === c.system;
    const inv = c.invIds.map((iid) => st.invs.find((v) => v.id === iid)).find(Boolean);
    const [tone, state] = matched ? ["ok", "✓ Matched"]
      : inv ? ["bad", `<a href="#/inventory/investigations/${esc(inv.id)}">Investigating</a>`]
      : c.statuses.includes("open") ? ["warn", "Difference to review"]
      : ["", "Difference resolved"];
    return `<div class="inv-pd-loc is-count${matched ? "" : " is-diff"}"><span>Shelf · counted</span>
      <strong>${esc(qtyText(p, c.counted))}</strong>
      <small>Last count ${esc(countDay(c.dateKey))}${c.by ? ` by ${esc(c.by)}` : ""}</small>
      <small class="ivx-cl${tone ? ` is-${tone}` : ""}">${matched ? "" : `Digital said ${c.system} then · `}${state}</small>
      ${fixBtn(p.id, "shelf")}</div>`;
  }

  // Fix a count difference: what was counted, plus what really happened since, against digital now.
  // Resolves true when something was saved.
  function fixDifference(pid, loc = "shelf") {
    const c = st.lastCounts.get(`${pid}|${loc}`);
    if (!c || !c.countId) { showToast("There's no count to fix."); return Promise.resolve(false); }
    const where = loc === "jt" ? "JT storage" : "Shelf";
    const sgn = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : "0");
    const tm = (d) => (d ? d.toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "");

    return new Promise((resolve) => {
      let saved = false, busy = false, plan = null;
      const dlg = openDialog("inv-dlg inv-fxdlg",
        '<div class="lh-form" data-role="fx"><div class="skeleton" style="height:220px;border-radius:12px"></div></div>');
      const box = dlg.querySelector('[data-role="fx"]');
      dlg.addEventListener("cancel", (e) => { if (busy) e.preventDefault(); });
      dlg.addEventListener("close", () => resolve(saved));
      const goLabel = (v) => (v === "recount" ? "Count now" : v === "keep" ? `Keep digital at ${plan.digital}` : `Set digital to ${plan.should}`);

      function draw() {
        const p = plan.product;
        const head = `<div class="lh-dialog-head"><h3>Fix the ${esc(where)} difference</h3>
          <p>${esc(p.name)} · opening count ${esc(countDay(plan.dateKey))}${plan.at
            ? ` at ${esc(plan.at.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" }))}` : ""}${plan.by ? ` by ${esc(plan.by)}` : ""}</p></div>`;
        if (plan.investigating) {
          const iid = (plan.lines.find((l) => l.investigationId) || {}).investigationId;
          box.innerHTML = `${head}<p class="inv-hint">This difference is being investigated (a recount and an admin review),
              so it's closed from the investigation, not here.</p>
            <div class="lh-actions"><button type="button" class="lh-btn is-quiet" data-act="cancel">Close</button>
              ${iid ? `<a class="lh-btn is-primary" href="#/inventory/investigations/${esc(iid)}" data-act="goinv">Open investigation</a>` : ""}</div>`;
          return;
        }
        const match = plan.should === plan.digital;
        const fixed = plan.fixes[plan.fixes.length - 1];
        const tile = (label, v, cls = "") => `<div class="inv-fx-tile ${cls}"><small>${esc(label)}</small><b>${esc(String(v))}</b></div>`;
        box.innerHTML = `${head}
          <div class="inv-fx-tiles">${tile("Counted", plan.counted)}${tile("Since then", sgn(plan.sinceTotal))}${
            tile("Should be now", plan.should, "is-ok")}${tile("Digital now", plan.digital, match ? "is-ok" : "is-warn")}</div>
          ${plan.items.length ? `<ul class="inv-fx-since">${plan.items.slice(-8).map((x) => `<li><b>${sgn(x.delta)}</b> ${esc(x.label)}
              <small>${esc([tm(x.at), x.note, x.by].filter(Boolean).join(" · "))}</small></li>`).join("")}</ul>`
            : `<p class="inv-hint">Nothing has been recorded on the ${esc(where)} since the count.</p>`}
          ${plan.lines.length > 1 ? `<table class="inv-table"><thead><tr><th>${esc(batchName(p))}</th><th>Expiry</th><th>Counted</th>
              <th>Since</th><th>Should be</th><th>Digital</th></tr></thead><tbody>${plan.lines.map((l) => `<tr>
              <td>${esc(l.batch || "—")}</td><td>${esc(niceDate(l.expiry) || "—")}</td><td>${l.counted}</td><td>${sgn(l.since)}</td>
              <td><strong>${l.should}</strong></td><td>${l.digital}</td></tr>`).join("")}</tbody></table>
            <small class="fe-note">Only the batches in the count are changed.</small>` : ""}
          ${match
            ? `<p class="inv-hint is-ok">Digital already matches what should be there${fixed
                ? `: ${esc(fixed.label.toLowerCase())} ${esc(tm(fixed.at))}${fixed.by ? ` by ${esc(fixed.by)}` : ""} fixed it` : ""}.
                Mark it as sorted to close the difference. Stock doesn't change.</p>
              <label class="lh-field"><span class="lh-label">Note (optional)</span><input name="note" maxlength="300" /></label>`
            : `<div class="inv-fx-opts">
                <label class="inv-fx-opt"><input type="radio" name="fx" value="set" checked />
                  <span><strong>Set digital to ${plan.should}</strong> <em class="inv-flag is-info">Recommended</em>
                  <small>${plan.should < plan.digital ? `Takes ${plan.digital - plan.should} off` : `Adds ${plan.should - plan.digital} to`}
                    the ${esc(where)} and closes this difference.</small></span></label>
                <label class="inv-fx-opt"><input type="radio" name="fx" value="recount" />
                  <span><strong>Count it again now</strong><small>If you're not sure the ${plan.counted} was right.</small></span></label>
                <label class="inv-fx-opt"><input type="radio" name="fx" value="keep" />
                  <span><strong>Digital is right, the count was wrong</strong><small>Digital stays at ${plan.digital}. Add a note saying why.</small></span></label>
              </div>
              <label class="lh-field"><span class="lh-label" data-role="notelbl">Note (optional)</span>
                <input name="note" maxlength="300" placeholder="e.g. Found 3 more behind the till" /></label>`}
          <p class="lh-error" role="alert" hidden></p>
          <div class="lh-actions">
            <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
            <button type="button" class="lh-btn is-primary" data-act="go">${match ? "Mark as sorted" : goLabel("set")}</button>
          </div>`;
      }

      box.addEventListener("change", (e) => {
        if (e.target.name !== "fx" || !plan) return;
        box.querySelector('[data-act="go"]').textContent = goLabel(e.target.value);
        box.querySelector('[data-role="notelbl"]').textContent = e.target.value === "keep" ? "Note (needed)" : "Note (optional)";
        box.querySelector(".lh-error").hidden = true;
      });

      box.addEventListener("click", async (e) => {
        if (e.target.closest('[data-act="cancel"]')) { if (!busy) dlg.close(); return; }
        if (e.target.closest('[data-act="goinv"]')) { dlg.close(); return; }   // the link opens the investigation
        const go = e.target.closest('[data-act="go"]');
        if (!go || busy || !plan) return;
        const err = box.querySelector(".lh-error");
        const fail = (t) => { err.textContent = t; err.hidden = false; };
        const action = plan.should === plan.digital ? "sorted" : (box.querySelector('[name="fx"]:checked') || {}).value || "set";
        const note = ((box.querySelector('[name="note"]') || {}).value || "").trim();
        if (action === "keep" && !note) { fail("Add a note saying why digital is right."); return; }

        if (action === "recount") {
          const p = st.products.find((x) => x.id === pid);
          if (!p) return;
          busy = true;
          const ok = await stockAction(p, "count");
          busy = false;
          if (!ok) return;
          try {
            await closeCountLines(plan.countId, plan.lines.map((l) => ({
              index: l.index, status: "explained",
              note: `Recounted on ${niceDate(dayKey())}: digital set to the recount${note ? ` · ${note}` : ""}`,
            })), staff);
          } catch (ex) { console.warn("Count difference not closed:", ex); }
          saved = true;
          dlg.close();
          return;
        }

        busy = true;
        go.disabled = true;
        go.textContent = "Saving…";
        try {
          await fixCountDifference(plan, { action, note }, staff);
          saved = true;
          busy = false;
          dlg.close();
          showToast(action === "set" ? `Digital set to ${plan.should} on the ${where}. The difference is closed.`
            : action === "keep" ? `Digital kept at ${plan.digital}. The difference is closed.`
            : "Marked as sorted.");
        } catch (ex) {
          console.error("Fix difference failed:", ex);
          busy = false;
          go.disabled = false;
          go.textContent = action === "sorted" ? "Mark as sorted" : goLabel(action);
          fail(errText(ex, "Couldn't save. Try again."));
        }
      });

      countFixPlan(pid, c.countId, loc)
        .then((p2) => { plan = p2; if (dlg.open) draw(); })
        .catch((ex) => {
          console.error("Fix plan failed:", ex);
          box.innerHTML = `<div class="tm-empty is-error">${esc(errText(ex, "Couldn't work it out. Try again."))}</div>
            <div class="lh-actions"><button type="button" class="lh-btn" data-act="cancel">Close</button></div>`;
        });
    });
  }

  /* ---------- A product's stock window ---------- */
  function openProduct(id) {
    const dlg = openDialog("inv-dlg inv-pdlg", '<div class="lh-form" data-role="pd"></div>');
    const box = dlg.querySelector('[data-role="pd"]');
    let pdMoves = [];   // the activity shown, for Undo / Used on a patient…
    let pdReturns = [];   // the returns shown, for Credit received
    let pdTab = "ov";     // Overview · Check stock · Activity
    let movesLoaded = false;
    const canOpen = canMove || can("consult.record");

    // Sales: every sale since a day, and whether it came off stock. Loaded on request (it reads the Timely invoices).
    const baseKey = () => (st.bases.get(id) || {}).dateKey || "";
    const sl = { fromKey: baseKey() || dayKey(new Date(Date.now() - 90 * 864e5)), open: false, busy: false, err: "",
      list: [], startDate: "", only: false, sel: new Set() };
    const SALE_STATE = { taken: ["Taken off", "is-ok"], short: ["Shelf was short", "is-warn"], pending: ["Not taken off stock", "is-bad"],
      counted: ["Counted, stock not changed", "is-info"], voided: ["Voided", ""],
      more: ["Invoice now has more", "is-warn"], fewer: ["Invoice now has fewer", "is-warn"] };
    const SALE_SRC = { invoice: "Invoice", manual: "By hand", scan: "Billing sheet", pos: "Checkout" };
    const fixable = (s) => ["pending", "short", "more", "fewer"].includes(s.state);
    const owed = (s) => (s.state === "short" ? s.left : s.state === "more" || s.state === "fewer" ? Math.abs(s.diff) : s.qty);

    async function loadSales() {
      const p = st.products.find((x) => x.id === id);
      if (!p) return;
      sl.busy = true;
      sl.err = "";
      drawSales();
      try {
        const res = await callApi({ action: "inventory", op: "invoiceLines", from: sl.fromKey, to: dayKey() });
        if (res.problem) throw new Error(res.problem);
        const r = await productSales({ product: p, fromKey: sl.fromKey, invoiceRows: res.rows || [], allProducts: st.products });
        sl.list = r.list;
        sl.startDate = r.startDate;
        sl.warn = r.warn === true;
        const cut = baseKey();
        sl.sel = new Set(r.list.filter((s) => fixable(s) && (!cut || s.date >= cut)).map((s) => s.id));
        sl.open = true;
      } catch (ex) {
        console.error("Sales not loaded:", ex);
        sl.err = errText(ex, "Couldn't load the sales. Try again.");
      }
      sl.busy = false;
      drawSales();
    }

    // Sales since a day: each one, and whether it came off stock
    function drawSales() {
      const el = box.querySelector('[data-role="sales"]');
      const p = st.products.find((x) => x.id === id);
      if (!el || !p) return;
      const head = `<div class="inv-pd-sec"><h4>Sales</h4>
        <div class="inv-tools">
          <label class="lh-field"><span class="lh-label">Since</span>
            <input type="date" data-sl="from" value="${sl.fromKey}" max="${dayKey()}" /></label>
          ${sl.open ? `<label class="fe-check"><input type="checkbox" data-sl="only"${sl.only ? " checked" : ""} /> Only ones to sort out</label>` : ""}
          <span class="inv-spacer"></span>
          <button type="button" class="lh-btn" data-sl="load"${sl.busy ? " disabled" : ""}>${
            sl.busy ? "Loading…" : sl.open ? "Check again" : "Check sales"}</button>
        </div>`;
      if (sl.busy && !sl.open) { el.innerHTML = `${head}<div class="skeleton" style="height:120px;border-radius:12px"></div></div>`; return; }
      if (sl.err) { el.innerHTML = `${head}<p class="tb-none tb-bad">${esc(sl.err)}</p></div>`; return; }
      if (!sl.open) {
        el.innerHTML = `${head}<p class="muted">Every sale since that day, and whether it came off stock.
          It reads the Timely invoices, so it takes a moment.</p></div>`;
        return;
      }
      const todo = sl.list.filter(fixable);
      const rows = sl.only ? todo : sl.list;
      const picked = todo.filter((s) => sl.sel.has(s.id));
      const qtyCell = (s) => (s.state === "more" || s.state === "fewer" ? `${s.qty} → ${s.sheetQty}`
        : s.state === "short" ? `${s.qty} <small>(${s.left} short)</small>` : String(s.qty));
      el.innerHTML = `${head}
        ${sl.warn ? `<p class="inv-hint is-warn">Most of this product's invoice sales aren't on the invoice sheet under this name any more,
          so nothing is flagged as changed. Check <strong>Products → Invoice links</strong>.</p>` : ""}
        ${!sl.startDate ? '<p class="inv-hint">Invoice sales aren\'t taken off stock automatically yet (there\'s no invoice start date).</p>' : ""}
        ${rows.length ? `<table class="inv-table"><thead><tr><th></th><th>Date</th><th>From</th><th>Patient</th><th>Qty</th><th></th></tr></thead>
          <tbody>${rows.map((s) => {
            const [label, cls] = SALE_STATE[s.state] || [s.state, ""];
            return `<tr>
              <td>${fixable(s) && canManage ? `<input type="checkbox" data-slpick="${esc(s.id)}"${sl.sel.has(s.id) ? " checked" : ""} aria-label="Select" />` : ""}</td>
              <td>${esc(niceDate(s.date))}</td>
              <td>${esc([SALE_SRC[s.source] || s.source, s.invoiceId].filter(Boolean).join(" "))}</td>
              <td>${esc(s.patientName || "—")}</td><td>${qtyCell(s)}</td>
              <td><span class="inv-flag ${cls}">${esc(label)}</span></td></tr>`;
          }).join("")}</tbody></table>`
          : `<p class="tb-none">${sl.only ? "Nothing to sort out. 👍" : "No sales since then."}</p>`}
        ${canManage && todo.length ? `<div class="inv-pd-acts">
          <span class="muted">${plural(picked.length, "sale")} ticked · ${esc(plural(picked.reduce((a, s) => a + owed(s), 0), p.stockUnit))}</span>
          <span class="inv-spacer"></span>
          <button type="button" class="lh-btn" data-sl="mark"${picked.length ? "" : " disabled"}>Don't change stock</button>
          <button type="button" class="lh-btn is-primary" data-sl="take"${picked.length ? "" : " disabled"}>Update stock</button>
        </div>` : ""}
      </div>`;
    }

    // quick: switching tab (the activity already loaded is reused)
    function draw({ quick = false } = {}) {
      const p = st.products.find((x) => x.id === id);
      if (!p) { dlg.close(); return; }
      const lots = lotsOf(id);
      const storage = !isKitProduct(p) && !isSharedProduct(p) && !isMachineProduct(p);
      const tabs = [["ov", "Overview"], ...(canView ? [["ck", "Check stock"]] : []), ["ac", "Activity"]];
      if (!tabs.some(([k]) => k === pdTab)) pdTab = "ov";

      // Everyday actions first, the rest under More
      const btn = (attr, label, cls = "") => `<button type="button" class="lh-btn${cls}" ${attr}>${label}</button>`;
      const main = [
        canManage && btn('data-stock="count"', "Count", " is-primary"),
        canMove && btn('data-stock="move"', "Move Shelf ⇄ JT"),
        canMove && btn('data-act="sale"', "Record a sale"),
        canMove && storage && btn('data-act="paper"', "Used on a patient"),
      ].filter(Boolean);
      const more = [
        canManage && ['data-stock="add"', "Add stock"],
        canMove && storage && ['data-act="return"', "Return…"],
        canManage && ['data-stock="writeoff"', "Write off"],
        canRequest && ['data-act="request"', "Request more"],
      ].filter(Boolean);
      const actsHtml = main.length || more.length ? `<div class="inv-pd-acts">${main.join("")}${more.length > 1
        ? `<span class="inv-pd-morewrap"><button type="button" class="lh-btn" data-act="more" aria-expanded="false">More ▾</button>
            <span class="inv-pd-more" role="menu" data-role="more" hidden>${more.map(([a, l]) =>
              `<button type="button" role="menuitem" class="pt-pop-item" ${a}>${l}</button>`).join("")}</span></span>`
        : more.map(([a, l]) => btn(a, l)).join("")}</div>` : "";

      const cardsHtml = `<div class="inv-pd-qty has-count">${shelfCountCard(p)}${LOCATIONS.map((l) => `
        <div class="inv-pd-loc${lowAt(p, l.key) ? " is-low" : ""}"><span>${esc(l.label)} · digital</span>
          <strong>${esc(qtyText(p, p.stock[l.key]))}</strong>
          ${p.reorder[l.key] !== null ? `<small>${lowAt(p, l.key) ? "Low · " : ""}reorder at ${p.reorder[l.key]}</small>` : ""}
          ${l.key === "jt" ? countLine(p.id, "jt") + fixBtn(p.id, "jt") : ""}</div>`).join("")}</div>`;

      // Overview
      const lotNote = !p.tracked && canManage && p.stock.shelf + p.stock.jt > 0
        ? (p.category === "injectable"
          ? `<div class="inv-pd-sec inv-pd-nolot"><div><h4>Lot and expiry</h4>
              <p class="muted">This stock has no ${esc(batchName(p).toLowerCase())} number or expiry date, so expiry warnings can't work for it.</p></div>
              <button type="button" class="lh-btn" data-act="add-lots">Add lot &amp; expiry…</button></div>`
          : `<p class="inv-pd-note"><span>No ${esc(batchName(p).toLowerCase())} or expiry recorded for this stock.</span>
              <button type="button" class="lh-btn" data-act="add-lots">Add lot &amp; expiry</button></p>`)
        : "";
      const batchesHtml = p.tracked ? `<div class="inv-pd-sec"><h4>Stock by ${esc(batchName(p).toLowerCase())} <small>(oldest expiry first)</small></h4>${lots.length
        ? `<table class="inv-table"><thead><tr><th>Storage</th><th>${esc(batchName(p))}</th><th>Expiry</th><th>Qty</th>${canManage ? "<th></th>" : ""}</tr></thead><tbody>${lots.map((l, i) => {
            const ex = expiryState(l.expiry);
            return `<tr><td>${esc(lotWhere(l))}</td><td>${esc(l.batch || "—")}</td>
              <td>${esc(niceDate(l.expiry) || "—")}${ex ? ` <span class="inv-flag is-${ex === "expired" ? "bad" : "warn"}">${ex === "expired" ? "Expired" : "Soon"}</span>` : ""}</td>
              <td>${esc(qtyText(p, l.qty))}</td>
              ${canManage ? `<td class="inv-lot-act"><button type="button" class="lh-btn" data-editlot="${i}">Edit</button></td>` : ""}</tr>`;
          }).join("")}</tbody></table>`
        : '<p class="tb-none">No batches in stock.</p>'}</div>` : "";
      const suppliersHtml = productSuppliers(p).length ? `<div class="inv-pd-sec"><h4>Supplier${productSuppliers(p).length > 1 ? "s" : ""}</h4>${
        productSuppliers(p).map((t) => {
          const s = supplierOf(t.supplierId);
          if (!s) return "";
          const bits = [t.supplierCode && `Code ${t.supplierCode}`,
            t.cost !== null && t.cost !== undefined && `${money(t.cost)} / ${t.orderUnit || p.orderUnit}`, s.email, s.phone].filter(Boolean);
          return `<p class="inv-pd-sup"><strong>${esc(s.name)}</strong>${t.main ? ' <span class="inv-flag is-info">Main</span>' : ""}${
            bits.map((b) => ` · ${esc(b)}`).join("")}</p>`;
        }).join("")}</div>` : "";

      // Check stock
      const baseHtml = canManage ? (() => {
        const b = st.bases.get(p.id);
        const nums = (x) => [x.shelf !== null && x.shelf !== undefined && `Shelf ${x.shelf}`,
          x.jt !== null && x.jt !== undefined && `JT storage ${x.jt}`].filter(Boolean).join(" · ");
        const hist = b ? b.history.filter((h) => /^\d{4}-\d{2}-\d{2}$/.test(h.dateKey || "")).slice(-3).reverse() : [];
        return `<div class="inv-pd-sec inv-pd-base"><div><h4>Base count</h4>
          <p class="muted">${b ? `${esc(nums(b))} on <strong>${esc(niceDate(b.dateKey))}</strong>${b.by ? ` · saved by ${esc(b.by)}` : ""}`
            : "None saved yet. What was there on a day you know, so digital can be checked against it."}</p>
          ${hist.length ? `<ul class="inv-base-hist">${hist.map((h, i) => `<li><span>Before: ${esc(nums(h) || "—")} on ${esc(niceDate(h.dateKey))}${
            h.by ? ` · ${esc(h.by)}` : ""}</span><button type="button" class="rc-link" data-base-restore="${i}">Use again</button></li>`).join("")}</ul>` : ""}</div>
          <span class="kit-acts">${b ? '<button type="button" class="lh-btn" data-act="base-check">Check digital</button>' : ""}
            <button type="button" class="lh-btn${b ? " is-quiet" : ""}" data-act="base-set">${b ? "Change" : "Set base count"}</button>
            ${b ? '<button type="button" class="lh-btn is-quiet" data-act="base-remove">Remove</button>' : ""}</span></div>`;
      })() : "";
      const ledgerHtml = canManage ? `<div class="inv-pd-sec inv-pd-base"><div><h4>Day by day</h4>
          <p class="muted">What should have been there each day, next to digital and the opening counts. Find the day it stopped matching.</p></div>
          <span class="kit-acts"><button type="button" class="lh-btn" data-act="ledger">Open</button></span></div>` : "";

      const panel = pdTab === "ck" ? `${baseHtml}${canView ? '<div data-role="sales"></div>' : ""}${ledgerHtml}`
        : pdTab === "ac" ? '<div class="inv-pd-sec"><div data-role="moves"><p class="tb-none">Loading…</p></div></div>'
        : `${whereHtml(p)}${isSharedProduct(p) ? sharedSecHtml(p) : isMachineProduct(p) ? machineSecHtml(p) : ""}${lotNote}${batchesHtml}${suppliersHtml}
          <p class="inv-pd-line"><span>Opening count</span><strong>${esc(countText(p) || "Not in the opening count")}</strong></p>
          <div data-role="returns"></div>
          <div class="inv-pd-sec"><h4>Latest <button type="button" class="rc-link" data-tab="ac">See all activity</button></h4>
            <div data-role="latest"><p class="tb-none">Loading…</p></div></div>`;

      box.innerHTML = `
        <div class="inv-pd-head">
          ${p.photos && p.photos.length ? `<a class="inv-pd-ph" href="${esc(p.photos[0].url)}" target="_blank" rel="noopener"
            title="Open the photo"><img src="${esc(p.photos[0].thumb)}" alt="" /></a>` : ""}
          <div><h3>${esc(p.name)}</h3>
            <p class="muted">${esc([catLabel(p.category), p.brand, packText(p), p.tracked ? "Batch & expiry tracked" : ""].filter(Boolean).join(" · "))}</p></div>
          <span class="inv-pd-tools">${canManage ? `<button type="button" class="ib-tool" data-act="edit" aria-label="Edit product" title="Edit product">${PENCIL}</button>` : ""}
            <button type="button" class="ib-tool" data-act="close" aria-label="Close" title="Close">×</button></span>
        </div>
        ${cardsHtml}
        ${actsHtml}
        <nav class="inv-pd-tabs" role="tablist">${tabs.map(([k, l]) => `<button type="button" role="tab" class="inv-pd-tab${
          k === pdTab ? " is-on" : ""}" aria-selected="${k === pdTab}" data-tab="${k}">${l}</button>`).join("")}</nav>
        <div class="inv-pd-panel">${panel}</div>`;

      if (pdTab === "ck") drawSales();
      const paintMoves = () => {
        const all = box.querySelector('[data-role="moves"]');
        if (all) all.innerHTML = movesHtml(pdMoves, false, labelOf, canManage);
        const latest = box.querySelector('[data-role="latest"]');
        if (latest) latest.innerHTML = movesHtml(pdMoves.slice(0, 3), false, labelOf, canManage);
      };
      const paintReturns = () => { const el = box.querySelector('[data-role="returns"]'); if (el) el.innerHTML = returnsHtml(p, pdReturns); };
      paintReturns();
      if (quick && movesLoaded) { paintMoves(); return; }
      listMoves({ productId: id, max: 15 })
        .then((m) => { pdMoves = m; movesLoaded = true; paintMoves(); })
        .catch(() => box.querySelectorAll('[data-role="moves"], [data-role="latest"]').forEach((el) => {
          el.innerHTML = '<p class="tb-none tb-bad">Couldn\'t load the activity.</p>';
        }));
      listReturns({ productId: id })
        .then((list) => { pdReturns = list; paintReturns(); })
        .catch((err) => console.warn("Returns not loaded:", err));
    }

    async function settleSales(deduct, btn) {
      const p = st.products.find((x) => x.id === id);
      const items = sl.list.filter((s) => fixable(s) && sl.sel.has(s.id));
      if (!p || !items.length) return;
      const n = items.reduce((a, s) => a + owed(s), 0);
      const back = items.filter((s) => s.state === "fewer").reduce((a, s) => a + Math.abs(s.diff), 0);
      const off = n - back;
      const ok = await confirmDialog({
        title: deduct ? `Update stock for ${plural(items.length, "sale")}?` : `Leave stock as it is for ${plural(items.length, "sale")}?`,
        message: deduct
          ? [off ? `${plural(off, p.stockUnit)} come off the Shelf (oldest expiry first).` : "",
             back ? `${plural(back, p.stockUnit)} go back onto the Shelf, into the batches they came from.` : "",
             "Each is dated the day it was sold, and opening counts done since are corrected."].filter(Boolean).join(" ")
          : "Stock doesn't change. The sales are recorded to match the invoices, so they stop showing here.",
        confirmLabel: deduct ? "Update stock" : "Don't change stock",
      });
      if (!ok) return;
      btn.disabled = true;
      btn.textContent = "Saving…";
      try {
        const pend = items.filter((s) => s.state === "pending");
        const shorts = items.filter((s) => s.state === "short");
        const fixes = items.filter((s) => s.state === "more" || s.state === "fewer");
        const parts = [
          pend.length ? await settlePendingSales(p, pend, { deduct }, staff) : null,
          shorts.length ? await settleShortSales(p, shorts.map((s) => s.id), { deduct }, staff) : null,
          fixes.length ? await settleInvoiceFixes(p, fixes.map((s) => ({ id: s.id, sheetQty: s.sheetQty })), { stock: deduct }, staff) : null,
        ].filter(Boolean);
        const r = parts.reduce((t, x) => ({
          done: t.done + x.done, short: t.short + (x.short || 0), failed: [...t.failed, ...x.failed], error: t.error || x.error,
          backdated: { lines: t.backdated.lines + (x.backdated.lines || 0), closed: t.backdated.closed + (x.backdated.closed || 0) },
        }), { done: 0, short: 0, failed: [], error: null, backdated: { lines: 0, closed: 0 } });
        const bd = r.backdated;
        showToast([
          `${plural(r.done, "sale")} updated${deduct ? "" : ", stock not changed"}.`,
          r.short ? `The Shelf was short by ${r.short}.` : "",
          bd.lines ? `${bd.lines} count line${bd.lines === 1 ? "" : "s"} corrected${bd.closed ? `, ${bd.closed} investigation${bd.closed === 1 ? "" : "s"} closed` : ""}.` : "",
          r.failed.length ? `Couldn't save ${r.failed.length}: ${errText(r.error, "try again")}` : "",
        ].filter(Boolean).join(" "));
      } catch (ex) {
        console.error("Sales not settled:", ex);
        showToast(errText(ex, "Couldn't save. Try again."));
      }
      await load();
      if (dlg.open) { draw(); await loadSales(); }
    }
    // Where it is: the Main shelf and each room or machine holding it (together they're the Shelf total),
    // with each place's top-up level
    function whereHtml(p) {
      if (!st.places.length) return "";
      const byPlace = new Map();
      st.lots.forEach((l) => {
        if (l.productId === p.id && l.loc === "shelf" && l.place) byPlace.set(l.place, (byPlace.get(l.place) || 0) + l.qty);
      });
      const levels = st.levels[p.id] || {};
      const canLevels = canManage && !isKitProduct(p);
      if (!byPlace.size && !Object.keys(levels).length && !(canPlaceMove && p.stock.shelf > 0) && !canLevels) return "";
      const main = Math.max(0, p.stock.shelf - [...byPlace.values()].reduce((a, n) => a + n, 0));
      const tile = (cls, label, n, extra = "") => `<div class="inv-wh ${cls}"><span>${esc(label)}</span><b>${n}</b>
        <small>${esc(boxText(p, n) || unitPlural(p.stockUnit))}</small>${extra}</div>`;
      const tiles = orderedPlaces(st.places).filter((x) => byPlace.has(x.id) || (x.active && levels[x.id])).map((x) => {
        const n = byPlace.get(x.id) || 0;
        const lv = levels[x.id];
        const low = !!lv && n <= lv.min;
        return tile(`is-${x.kind}${low ? " is-low" : ""}`, x.name, n,
          (x.kind === "machine" && x.room ? `<em>${esc(placeName(st.places, x.room))}</em>` : "")
          + (lv ? (low ? `<em class="inv-wh-need">Needs ${lv.par - n} · keeps ${lv.par}</em>` : `<em class="inv-wh-keep">Keeps ${lv.par}</em>`) : ""));
      });
      return `<div class="inv-pd-sec"><h4>Where it is <small>(Shelf total ${esc(qtyText(p, p.stock.shelf))})</small>${
        canPlaceMove && p.stock.shelf > 0 ? ' <button type="button" class="rc-link" data-act="place-move">Move to a place</button>' : ""}${
        canLevels ? ' <button type="button" class="rc-link" data-act="levels">Top-up levels</button>' : ""}</h4>
        <div class="inv-wh-grid">${tile("is-main", MAIN_SHELF, main)}${tiles.join("")}</div>
        ${byPlace.size ? "" : '<p class="muted">Everything is on the Main shelf.</p>'}</div>`;
    }

    // Between the Main shelf and a room or machine. The Shelf total stays the same; it's logged in Activity.
    function placeMoveDialog(p) {
      const unit = p.stockUnit;
      const active = orderedPlaces(st.places.filter((x) => x.active));
      const spots = (p.tracked
        ? lotsOf(p.id).filter((l) => l.loc === "shelf").map((l) => ({ place: l.place || "", batch: l.batch, expiry: l.expiry, qty: l.qty,
            where: placeName(st.places, l.place), label: `${placeName(st.places, l.place)} · ${batchText(p, l.batch)} · Exp ${niceDate(l.expiry)}` }))
        : [{ place: "", batch: "", expiry: "", qty: mainQty(p), where: MAIN_SHELF, label: MAIN_SHELF },
          ...st.lots.filter((l) => l.productId === p.id && l.loc === "shelf" && l.place).map((l) => ({
            place: l.place, batch: "", expiry: "", qty: l.qty, where: placeName(st.places, l.place), label: placeName(st.places, l.place) }))])
        .filter((s) => s.qty > 0);
      const first = Math.max(0, spots.findIndex((s) => !s.place));
      const per = Math.max(1, parseInt(p.packSize, 10) || 1);
      const ou = p.orderUnit || "box";
      const oneBox = per > 1 && spots[first] && spots[first].qty >= per;
      return new Promise((resolve) => {
        let saved = false;
        const d2 = openDialog("inv-dlg", `
          <form class="lh-form" novalidate>
            <div class="lh-dialog-head"><h3>Move to a place: ${esc(p.name)}</h3>
              <p>Between the Main shelf and the rooms and machines. The Shelf total doesn't change, and it's logged in Activity.</p></div>
            ${spots.length ? `
              <label class="lh-field"><span class="lh-label">From</span><select class="fb-select" name="from">${spots.map((s, i) =>
                `<option value="${i}"${i === first ? " selected" : ""}>${esc(`${s.label} · ${plural(s.qty, unit)}`)}</option>`).join("")}</select></label>
              <label class="lh-field"><span class="lh-label">To</span><select class="fb-select" name="to"></select></label>
              ${per > 1 ? `<div class="lh-field"><span class="lh-label">How many</span>
                <span class="inv-bx">
                  <input class="fe-input inv-num" name="qb" type="number" min="0" step="1" inputmode="numeric" value="${oneBox ? 1 : 0}"
                    aria-label="${esc(`Full ${unitPlural(ou)}`)}" /><small>${esc(unitPlural(ou))} +</small>
                  <input class="fe-input inv-num" name="qty" type="number" min="0" step="1" inputmode="numeric" value="${oneBox ? 0 : 1}"
                    aria-label="${esc(`Loose ${unitPlural(unit)}`)}" /><small>${esc(unitPlural(unit))}</small></span></div>`
              : `<label class="lh-field"><span class="lh-label">How many</span>
                <div class="fe-num"><input class="fe-input" name="qty" type="number" min="1" step="1" inputmode="numeric" value="1" />
                  <span>${esc(unitPlural(unit))}</span></div></label>`}
              <p class="inv-hint" data-role="mvhint"></p>
              <label class="lh-field"><span class="lh-label">Note (optional)</span>
                <input name="note" maxlength="300" placeholder="e.g. Weekly room top-up" /></label>`
              : '<p class="tb-none">There is nothing on the Shelf to move.</p>'}
            <p class="lh-error" role="alert" hidden></p>
            <div class="lh-actions">
              <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
              ${spots.length ? '<button type="submit" class="lh-btn is-primary">Move</button>' : ""}
            </div>
          </form>`);
        const form = d2.querySelector("form");
        const f = form.elements;
        const err = d2.querySelector(".lh-error");
        // Full boxes + loose, as one number
        const total = () => (parseInt(f.qty.value, 10) || 0) + (f.qb ? (parseInt(f.qb.value, 10) || 0) * per : 0);
        const sync = () => {
          if (!f.from) return;
          const s = spots[Number(f.from.value)];
          const keep = f.to.value;
          const opts = [["", MAIN_SHELF], ...active.map((x) => [x.id,
            x.kind === "machine" && x.room ? `${x.name} (${placeName(st.places, x.room)})` : x.name])].filter(([id]) => id !== s.place);
          const want = opts.some(([id]) => id === keep) ? keep
            : s.place ? "" : (opts.find(([id]) => id && id === p.homePlace) || opts.find(([id]) => id) || [""])[0];
          f.to.innerHTML = opts.map(([id, name]) => `<option value="${esc(id)}"${id === want ? " selected" : ""}>${esc(name)}</option>`).join("");
          const n = total();
          const after = Math.max(0, s.qty - n);
          d2.querySelector('[data-role="mvhint"]').textContent = n > s.qty
            ? `Only ${plural(s.qty, unit)} there${boxText(p, s.qty) ? ` (${boxText(p, s.qty)})` : ""}.`
            : `${per > 1 ? `Moving ${plural(n, unit)}. ` : ""}${plural(after, unit)}${boxText(p, after) ? ` (${boxText(p, after)})` : ""} left at ${s.where} after this.`;
        };
        sync();
        form.addEventListener("change", sync);
        form.addEventListener("input", (e) => { if (e.target.name === "qty" || e.target.name === "qb") sync(); });
        d2.querySelector('[data-act="cancel"]').addEventListener("click", () => d2.close());
        form.addEventListener("submit", async (e) => {
          e.preventDefault();
          err.hidden = true;
          const s = spots[Number(f.from.value)];
          const n = total();
          if (!(n >= 1)) { err.textContent = "Enter how many to move."; err.hidden = false; return; }
          if (n > s.qty) { err.textContent = `Only ${plural(s.qty, unit)} there.`; err.hidden = false; return; }
          const to = f.to.value;
          const btn = form.querySelector('[type="submit"]');
          btn.disabled = true;
          btn.textContent = "Moving…";
          try {
            await applyStock(p, {
              type: "place-move", reason: `${placeName(st.places, s.place)} → ${placeName(st.places, to)}`.slice(0, 60), note: f.note.value,
              ops: [{ loc: "shelf", place: s.place, batch: s.batch, expiry: s.expiry, delta: -n },
                { loc: "shelf", place: to, batch: s.batch, expiry: s.expiry, delta: n }],
            }, staff);
            saved = true;
            d2.close();
            showToast(`${plural(n, unit)} moved to ${placeName(st.places, to)}`);
          } catch (ex) {
            console.error("Move to a place failed:", ex);
            err.textContent = errText(ex, "Couldn't move it. Try again.");
            err.hidden = false;
            btn.disabled = false;
            btn.textContent = "Move";
          }
        });
        d2.addEventListener("close", () => resolve(saved));
      });
    }

    // Manage inventory: how many each room or machine keeps of this product, for Reception's Room top-ups list
    function levelsDialog(p) {
      const cur = st.levels[p.id] || {};
      const list = orderedPlaces(st.places.filter((x) => x.active || cur[x.id]));
      const have = (id) => st.lots.filter((l) => l.productId === p.id && l.loc === "shelf" && l.place === id).reduce((a, l) => a + l.qty, 0);
      const u = unitPlural(p.stockUnit);
      return new Promise((resolve) => {
        let saved = false;
        const d2 = openDialog("inv-dlg", `
          <form class="lh-form" novalidate>
            <div class="lh-dialog-head"><h3>Top-up levels: ${esc(p.name)}</h3>
              <p>How many each room or machine keeps. Once it's at or below <strong>Top up at</strong>, it goes on the Room top-ups
                list, to be filled back up to <strong>Keep</strong> from the Main shelf. Leave Keep empty where it isn't kept.</p></div>
            <div class="sc-scroll"><table class="inv-table tu-lv"><thead><tr><th>Place</th><th>There now</th><th>Keep</th><th>Top up at</th></tr></thead><tbody>
              ${list.map((x) => {
                const lv = cur[x.id];
                const name = x.kind === "machine" && x.room ? `${x.name} (${placeName(st.places, x.room)})` : x.name;
                return `<tr data-lv="${esc(x.id)}">
                  <td>${esc(name)}${x.active ? "" : " <small class=\"muted\">(not in use)</small>"}</td><td>${have(x.id)}</td>
                  <td><input class="fe-input inv-num" type="number" min="1" step="1" inputmode="numeric" data-lvk="par"
                    value="${lv ? lv.par : ""}" placeholder="—" aria-label="${esc(`${name}: keep`)}" /></td>
                  <td><input class="fe-input inv-num" type="number" min="0" step="1" inputmode="numeric" data-lvk="min"
                    value="${lv ? lv.min : ""}" placeholder="Below keep" aria-label="${esc(`${name}: top up at`)}" /></td></tr>`;
              }).join("")}</tbody></table></div>
            <small class="fe-note">In ${esc(u)}. Top up at left empty: it's topped up as soon as it's below Keep.</small>
            <p class="lh-error" role="alert" hidden></p>
            <div class="lh-actions">
              <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
              <button type="submit" class="lh-btn is-primary">Save levels</button>
            </div>
          </form>`);
        const form = d2.querySelector("form");
        const err = d2.querySelector(".lh-error");
        d2.querySelector('[data-act="cancel"]').addEventListener("click", () => d2.close());
        form.addEventListener("submit", async (e) => {
          e.preventDefault();
          err.hidden = true;
          const out = {};
          for (const tr of form.querySelectorAll("[data-lv]")) {
            const par = tr.querySelector('[data-lvk="par"]').value.trim();
            const min = tr.querySelector('[data-lvk="min"]').value.trim();
            const name = tr.cells[0].textContent.trim();
            if (!par && !min) continue;
            if (!par) { err.textContent = `${name}: fill in Keep, or clear Top up at.`; err.hidden = false; return; }
            if (!(parseInt(par, 10) >= 1)) { err.textContent = `${name}: Keep must be 1 or more.`; err.hidden = false; return; }
            if (min !== "" && !(parseInt(min, 10) >= 0 && parseInt(min, 10) < parseInt(par, 10))) {
              err.textContent = `${name}: Top up at must be less than Keep.`; err.hidden = false; return;
            }
            out[tr.dataset.lv] = { par, min };
          }
          const btn = form.querySelector('[type="submit"]');
          btn.disabled = true;
          btn.textContent = "Saving…";
          try {
            const clean = await saveTopUpLevels(p.id, out, staff);
            st.levels = { ...st.levels, [p.id]: clean };
            if (!Object.keys(clean).length) delete st.levels[p.id];
            saved = true;
            d2.close();
            showToast("Top-up levels saved");
          } catch (ex) {
            console.error("Top-up levels not saved:", ex);
            err.textContent = errText(ex, "Couldn't save. Try again.");
            err.hidden = false;
            btn.disabled = false;
            btn.textContent = "Save levels";
          }
        });
        d2.addEventListener("close", () => resolve(saved));
      });
    }

    // A machine consumable: what's fitted to its machine now, what's left on it, the spares, and fitting the next one
    function machineSecHtml(p) {
      const list = st.open.filter((c) => c.productId === p.id && c.kind === "machine");
      const mName = placeName(st.places, p.machine);
      const spareHere = st.lots.filter((l) => l.productId === p.id && l.loc === "shelf" && l.place === p.machine).reduce((a, l) => a + l.qty, 0);
      return `<div class="inv-pd-sec"><h4>Fitted to ${esc(mName)} <small>(not counted in stock)</small></h4>${list.length ? `<ul class="inv-open">${list.map((c) => {
        const size = c.size || p.dosePer;
        const m = machineLeft(p, Math.max(0, size - c.used));
        return `<li><span><strong>${esc(batchText(p, c.batch) || "No number")}</strong>${c.expiry ? ` · Exp ${esc(niceDate(c.expiry))}` : ""}
            <small>${esc(fmtN(m.left))} of ${esc(fmtN(size))} ${esc(p.doseUnit)} left${m.treatments !== null ? ` · about ${esc(plural(m.treatments, "treatment"))}` : ""}
              · fitted ${esc(when(c.openedAt))}${c.openedBy ? ` by ${esc(c.openedBy)}` : ""} · ${esc(plural(c.uses, "treatment"))} so far</small></span>
          ${m.low ? `<span class="inv-flag is-${m.out ? "bad" : "warn"}">${m.out ? "Used up" : "Running low"}</span>` : "<span></span>"}
          ${canOpen ? `<button type="button" class="lh-btn" data-finish="${esc(c.id)}">Finished</button>` : "<span></span>"}</li>`;
      }).join("")}</ul>` : `<p class="tb-none">Nothing fitted to ${esc(mName)}.</p>`}
        <p class="muted">Spares: ${esc(plural(spareHere, p.stockUnit))} in ${esc(mName)} · ${esc(plural(mainQty(p), p.stockUnit))} on the ${esc(MAIN_SHELF)}.</p>
        ${canOpen ? `<button type="button" class="hx-add" data-act="open-new">+ Fit a new ${esc(p.stockUnit)}</button>` : ""}</div>`;
    }

    function sharedSecHtml(p) {
      const list = st.open.filter((c) => c.productId === p.id);
      return `<div class="inv-pd-sec"><h4>Opened now <small>(not counted in stock)</small></h4>${list.length ? `<ul class="inv-open">${list.map((c) => {
        const s = openState(c);
        const exp = expectedUses(c);
        return `<li><span><strong>${esc(batchText(p, c.batch) || "No number")}</strong>${c.expiry ? ` · Exp ${esc(niceDate(c.expiry))}` : ""}
            <small>Opened ${esc(when(c.openedAt))}${c.openedBy ? ` by ${esc(c.openedBy)}` : ""} · ${c.uses} use${c.uses === 1 ? "" : "s"}${
              exp ? ` of about ${exp}` : ""}${c.used && c.doseUnit ? ` · ${esc(fmtN(c.used))} ${esc(c.doseUnit)} recorded` : ""}${
              c.useBy ? ` · use by ${esc(niceDate(c.useBy))}` : ""}</small></span>
          ${s ? `<span class="inv-flag is-${s === "overdue" ? "bad" : "warn"}">${s === "overdue" ? "Past use-by" : "Discard soon"}</span>` : "<span></span>"}
          ${canOpen ? `<button type="button" class="lh-btn" data-finish="${esc(c.id)}">Finished</button>` : "<span></span>"}</li>`;
      }).join("")}</ul>` : '<p class="tb-none">None open.</p>'}
        ${canOpen ? `<button type="button" class="hx-add" data-act="open-new">+ Open a new ${esc(p.stockUnit)}</button>` : ""}</div>`;
    }

    function openSharedDialog(p) {
      return new Promise((resolve) => {
        const lots = lotsOf(p.id);
        let saved = false;
        const d2 = openDialog("inv-dlg", `
          <form class="lh-form" novalidate>
            <div class="lh-dialog-head"><h3>Open a new ${esc(p.stockUnit)}: ${esc(p.name)}</h3>
              <p>1 ${esc(p.stockUnit)} comes off stock now. Treatment records then log uses against it until it's marked finished.</p></div>
            ${lots.length ? `<label class="lh-field"><span class="lh-label">Which one</span><select class="fb-select" name="lot">${lots.map((l, i) =>
              `<option value="${i}">${esc(`${locLabel(l.loc)}${p.tracked ? ` · ${batchText(p, l.batch)} · Exp ${niceDate(l.expiry)}` : ""} · ${plural(l.qty, p.stockUnit)}`)}</option>`).join("")}</select></label>`
              : '<p class="tb-none">There are none in stock to open.</p>'}
            <p class="lh-error" role="alert" hidden></p>
            <div class="lh-actions">
              <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
              ${lots.length ? '<button type="submit" class="lh-btn is-primary">Open it</button>' : ""}
            </div>
          </form>`);
        const form = d2.querySelector("form");
        d2.querySelector('[data-act="cancel"]').addEventListener("click", () => d2.close());
        form.addEventListener("submit", async (e) => {
          e.preventDefault();
          const btn = form.querySelector('[type="submit"]');
          btn.disabled = true;
          try {
            await openContainer(p, lots[Number(form.elements.lot.value)], staff);
            saved = true;
            d2.close();
            showToast(`Opened. It's now in use.`);
          } catch (ex) {
            const err = d2.querySelector(".lh-error");
            err.textContent = errText(ex, "Couldn't save. Try again.");
            err.hidden = false;
            btn.disabled = false;
          }
        });
        d2.addEventListener("close", () => resolve(saved));
      });
    }

    // A sale that isn't on a Timely invoice, dated when it happened
    function saleDialog(p) {
      const today = dayKey();
      return new Promise((resolve) => {
        let saved = false;
        const d2 = openDialog("inv-dlg", `
          <form class="lh-form" novalidate>
            <div class="lh-dialog-head"><h3>Record a sale: ${esc(p.name)}</h3>
              <p>Only for sales that <strong>aren't on a Timely invoice</strong>, or were before invoices started taking stock off.
                Anything on an invoice comes off when the invoices are uploaded, so recording it here too would take it off twice.</p></div>
            <div class="inv-two">
              <label class="lh-field"><span class="lh-label">Date sold</span>
                <input type="date" name="date" value="${today}" max="${today}" /></label>
              <label class="lh-field"><span class="lh-label">How many</span>
                <div class="fe-num"><input class="fe-input" name="qty" type="number" min="1" max="99" step="1" value="1" inputmode="numeric" />
                  <span>${esc(unitPlural(p.stockUnit))}</span></div></label>
            </div>
            <label class="lh-field"><span class="lh-label">Patient or who it was for (optional)</span>
              <input name="who" maxlength="150" placeholder="e.g. Jane Smith" /></label>
            <label class="lh-field"><span class="lh-label">Why it's recorded here</span>
              <input name="note" maxlength="300" placeholder="e.g. Invoice 1234, sold before invoices took stock off · Sample" /></label>
            <p class="inv-hint">It comes off the Shelf, oldest expiry first (Shelf now: ${esc(plural(p.stock.shelf, p.stockUnit))}).
              Opening counts done after that date are corrected, so a difference it explains closes by itself.</p>
            <p class="lh-error" role="alert" hidden></p>
            <div class="lh-actions">
              <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
              <button type="submit" class="lh-btn is-primary">Record sale</button>
            </div>
          </form>`);
        const form = d2.querySelector("form");
        const err = d2.querySelector(".lh-error");
        d2.querySelector('[data-act="cancel"]').addEventListener("click", () => d2.close());
        form.addEventListener("submit", async (e) => {
          e.preventDefault();
          err.hidden = true;
          const f = form.elements;
          const btn = form.querySelector('[type="submit"]');
          btn.disabled = true;
          btn.textContent = "Saving…";
          try {
            const r = await recordManualSale(p, { date: f.date.value, qty: f.qty.value, patientName: f.who.value, note: f.note.value }, staff);
            saved = true;
            d2.close();
            const l = r.lines[0];
            const bd = r.backdated || {};
            showToast([
              `Sale recorded${l && l.short ? `, but the Shelf showed ${l.short} fewer than that` : ""}.`,
              bd.lines ? `${bd.lines} count line${bd.lines === 1 ? "" : "s"} corrected${bd.closed ? `, ${bd.closed} investigation${bd.closed === 1 ? "" : "s"} closed` : ""}.` : "",
              bd.skipped && bd.skipped.length ? `Already accepted, so not changed: ${bd.skipped.join(", ")}.` : "",
            ].filter(Boolean).join(" "));
          } catch (ex) {
            console.error("Record sale failed:", ex);
            err.textContent = errText(ex, "Couldn't save. Try again.");
            err.hidden = false;
            btn.disabled = false;
            btn.textContent = "Record sale";
          }
        });
        d2.addEventListener("close", () => resolve(saved));
        f2focus(form);
      });
    }

    // Correct a write-off: which batch or place, how many, the date, the reason and the note
    function editWriteoffDialog(p, m) {
      const today = dayKey();
      const unit = p.stockUnit;
      const ol = (m.lines || []).find((l) => Number(l.delta) < 0) || {};
      const was = { loc: ol.loc === "jt" ? "jt" : "shelf", batch: String(ol.batch || ""), expiry: String(ol.expiry || ""), n: -(Number(ol.delta) || 0) };
      const wasDay = /^\d{4}-\d{2}-\d{2}$/.test(m.effectiveDate || "") ? m.effectiveDate : dayKey(m.at || new Date());
      const wasNote = String(m.note || "").replace(/^Written off \d{4}-\d{2}-\d{2}\s*(·\s*)?/, "");
      const isWas = (x) => x.loc === was.loc && x.batch === was.batch && x.expiry === was.expiry;
      // Main shelf and JT storage batches only: a write-off from a room is undone and done again
      const lots = lotsOf(p.id).filter((l) => !l.place).map((l) => ({ ...l }));
      if (p.tracked && !lots.some(isWas)) lots.push({ ...was, qty: 0 });
      // What's there now, plus what this write-off puts back when it's changed
      const avail = (x) => (p.tracked ? (lots.find((l) => l.loc === x.loc && l.batch === x.batch && l.expiry === x.expiry) || { qty: 0 }).qty
        : p.stock[x.loc]) + (isWas(x) ? was.n : 0);
      const reasons = !m.reason || WRITEOFF_REASONS.includes(m.reason) ? WRITEOFF_REASONS : [...WRITEOFF_REASONS, m.reason];
      const whereHtml = p.tracked
        ? `<label class="lh-field"><span class="lh-label">${esc(batchName(p))}</span><select class="fb-select" name="lot">${lots.map((l, i) =>
            `<option value="${i}"${isWas(l) ? " selected" : ""}>${esc(`${locLabel(l.loc)} · ${batchText(p, l.batch)} · Exp ${niceDate(l.expiry)} · ${plural(avail(l), unit)}`)}</option>`).join("")}</select></label>`
        : `<div class="lh-field"><span class="lh-label">From</span>${seg("loc", LOCATIONS.map((l) =>
            [l.key, `${l.label} (${avail({ loc: l.key, batch: "", expiry: "" })})`]), was.loc)}</div>`;

      return new Promise((resolve) => {
        let saved = false;
        const d2 = openDialog("inv-dlg", `
          <form class="lh-form" novalidate>
            <div class="lh-dialog-head"><h3>Edit write-off: ${esc(p.name)}</h3>
              <p>Written off by ${esc(m.writtenOffBy || m.by || "someone")}, ${esc(when(m.at))}. Stock is put right straight away.</p></div>
            ${whereHtml}
            <div class="inv-two">
              <label class="lh-field"><span class="lh-label">How many</span>
                <div class="fe-num"><input class="fe-input" name="qty" type="number" min="1" step="1" inputmode="numeric" value="${was.n}" />
                  <span>${esc(unitPlural(unit))}</span></div></label>
              <label class="lh-field"><span class="lh-label">Date written off</span>
                <input type="date" name="date" value="${wasDay}" max="${today}" /></label>
            </div>
            <label class="lh-field"><span class="lh-label">Reason</span><select class="fb-select" name="reason">${reasons.map((r) =>
              `<option${r === m.reason ? " selected" : ""}>${esc(r)}</option>`).join("")}</select></label>
            <label class="lh-field"><span class="lh-label">Note (optional)</span><input name="note" maxlength="400" value="${esc(wasNote)}" /></label>
            <p class="inv-hint" data-role="pv" hidden></p>
            <p class="lh-error" role="alert" hidden></p>
            <div class="lh-actions">
              <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
              <button type="submit" class="lh-btn is-primary">Save changes</button>
            </div>
          </form>`);
        const form = d2.querySelector("form");
        const f = form.elements;
        const err = d2.querySelector(".lh-error");
        const pv = d2.querySelector('[data-role="pv"]');
        const pick = () => (p.tracked ? lots[Number(f.lot.value)] : { loc: f.loc.value, batch: "", expiry: "" });
        const where = (x) => `${locLabel(x.loc)}${x.batch ? ` (${batchText(p, x.batch)})` : ""}`;
        const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
        const sync = () => {
          const w = pick();
          const n = parseInt(f.qty.value, 10) || 0;
          const d = f.date.value;
          const bits = [];
          if (isWas(w) && n && n !== was.n) {
            const k = Math.abs(n - was.n);
            bits.push(n < was.n ? `${plural(k, unit)} go${k === 1 ? "es" : ""} back into ${where(w)}`
              : `${plural(k, unit)} more come${k === 1 ? "s" : ""} off ${where(w)}`);
          }
          if (!isWas(w) && n) bits.push(`${plural(was.n, unit)} back into ${where(was)}, and ${plural(n, unit)} off ${where(w)}`);
          if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d !== wasDay) {
            bits.push(`dated ${niceDate(d)} instead of ${niceDate(wasDay)}. Opening counts in between are corrected`);
          }
          pv.hidden = !bits.length;
          pv.textContent = bits.length ? `${cap(bits.join(". "))}.` : "";
          err.hidden = true;
        };
        sync();
        form.addEventListener("input", sync);
        form.addEventListener("change", sync);
        d2.querySelector('[data-act="cancel"]').addEventListener("click", () => d2.close());

        form.addEventListener("submit", async (e) => {
          e.preventDefault();
          const fail = (t) => { err.textContent = t; err.hidden = false; };
          const w = pick();
          const n = parseInt(f.qty.value, 10);
          const d = f.date.value;
          if (!(n >= 1)) { fail("Enter how many (1 or more)."); return; }
          if (n > avail(w)) { fail(`Only ${plural(avail(w), unit)} in ${where(w)}, counting this write-off.`); return; }
          if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d > today) {
            fail(f.date.validity && f.date.validity.badInput ? "That date doesn't exist. Check the day."
              : "Choose the date it was written off. It can't be in the future.");
            return;
          }
          const btn = form.querySelector('[type="submit"]');
          btn.disabled = true;
          btn.textContent = "Saving…";
          try {
            const r = await editWriteoff(p, m, { loc: w.loc, batch: w.batch, expiry: w.expiry, qty: n, date: d,
              reason: f.reason.value, note: f.note.value }, staff);
            saved = true;
            d2.close();
            const bd = r.backdated || {};
            showToast(["Write-off updated.",
              bd.lines ? `${bd.lines} count line${bd.lines === 1 ? "" : "s"} corrected${bd.closed ? `, ${bd.closed} investigation${bd.closed === 1 ? "" : "s"} closed` : ""}.` : "",
              bd.skipped && bd.skipped.length ? `Already accepted, so not changed: ${bd.skipped.join(", ")}.` : ""].filter(Boolean).join(" "));
          } catch (ex) {
            console.error("Edit write-off failed:", ex);
            fail(errText(ex, "Couldn't save. Try again."));
            btn.disabled = false;
            btn.textContent = "Save changes";
          }
        });
        d2.addEventListener("close", () => resolve(saved));
      });
    }

    function undoDialog(p, m) {
      const paper = m.type === "use";
      const fix = canUndoCorrection(m);
      const room = m.type === "room-use";
      const back = (m.lines || []).filter((l) => l.loc === "shelf" || l.loc === "jt")
        .map((l) => `${locLabel(l.loc)} ${-l.delta > 0 ? "+" : "−"}${Math.abs(l.delta)}`).join(" · ");
      return new Promise((resolve) => {
        let saved = false;
        const d2 = openDialog("inv-dlg", `
          <form class="lh-form" novalidate>
            <div class="lh-dialog-head"><h3>${fix ? "Undo this correction?" : paper ? "Undo this paper record?" : room ? "Undo this room usage?" : "Undo this write-off?"}</h3>
              <p>${esc(when(m.at))}${m.by ? ` by ${esc(m.by)}` : ""}: ${esc(linesText(m, batchName(p)))}${m.reason ? ` · ${esc(m.reason)}` : ""}${
                m.note ? ` · ${esc(m.note)}` : ""}.</p>
              <p>${room
                ? (m.deducted === false ? "It was only logged, so stock doesn't change. It's marked Undone."
                  : "It goes back where it came from (the room, or the Main shelf), and it's marked Undone.")
                : fix
                ? `Digital goes back by the same amount: <strong>${esc(back)}</strong>. Anything sold or used since stays as it is.
                   The base count isn't changed: change it in the Base count section if it was wrong too.`
                : paper
                ? "It goes back into stock, and the patient's usage is cleared (the original stays on their record, with your reason). Opening counts corrected for it aren't changed back: check Count differences afterwards."
                : `It goes back into stock, and the write-off is marked Undone (and left out of wastage).${m.effectiveDate
                  ? " Opening counts corrected for it aren't changed back: check Count differences afterwards." : ""}`}</p></div>
            <label class="lh-field"><span class="lh-label">Why</span>
              <input name="why" maxlength="300" placeholder="${fix ? "e.g. Wrong base count date" : paper ? "e.g. Recorded on the wrong patient" : "e.g. Written off by mistake"}" /></label>
            ${paper || fix || room ? "" : `<p class="inv-hint">Was it actually used on a patient? Close this and choose <strong>Used on a patient…</strong>,
              so it's on their record and counts as usage.</p>`}
            <p class="lh-error" role="alert" hidden></p>
            <div class="lh-actions">
              <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
              <button type="submit" class="lh-btn is-primary">${fix ? "Undo correction" : paper ? "Undo paper record" : room ? "Undo room usage" : "Undo write-off"}</button>
            </div>
          </form>`);
        const form = d2.querySelector("form");
        const err = d2.querySelector(".lh-error");
        d2.querySelector('[data-act="cancel"]').addEventListener("click", () => d2.close());
        form.addEventListener("submit", async (e) => {
          e.preventDefault();
          err.hidden = true;
          const btn = form.querySelector('[type="submit"]');
          btn.disabled = true;
          try {
            if (fix) await undoCorrection(m, form.elements.why.value, staff);
            else await undoMove(m, form.elements.why.value, staff);
            saved = true;
            d2.close();
            showToast(fix ? "Correction undone. Digital is back to what it was."
              : paper ? "Paper record undone. It's back in stock and off the patient's usage."
              : room ? "Room usage undone." : "Write-off undone. It's back in stock.");
          } catch (ex) {
            console.error("Undo failed:", ex);
            err.textContent = errText(ex, "Couldn't undo it. Try again.");
            err.hidden = false;
            btn.disabled = false;
          }
        });
        d2.addEventListener("close", () => resolve(saved));
        form.elements.why.focus();
      });
    }
    
    const paperUseDialog = (p, from = null) => paperUseDialogFor(p, lotsOf(p.id), staff, from);
    const f2focus = (form) => { const q = form.elements.qty; if (q) { q.focus(); q.select(); } };

    function finishSharedDialog(c, p) {
      return new Promise((resolve) => {
        const exp = expectedUses(c);
        let saved = false;
        const d2 = openDialog("inv-dlg", `
          <form class="lh-form" novalidate>
            <div class="lh-dialog-head"><h3>Finished: ${esc(p.name)}</h3>
              <p>${esc(batchText(p, c.batch) || "No number")} · ${c.uses} use${c.uses === 1 ? "" : "s"}${exp ? ` (expected about ${exp})` : ""}. Stock doesn't change: it came off when it was opened.</p></div>
            ${exp && c.uses < exp * 0.7 ? `<p class="inv-hint">That's fewer uses than expected. Add a note if you know why.</p>` : ""}
            <label class="lh-field"><span class="lh-label">Why</span><select class="fb-select" name="reason">${FINISH_REASONS.map((r) =>
              `<option${r === (openState(c) === "overdue" ? "Past its use-by date" : "Empty") ? " selected" : ""}>${esc(r)}</option>`).join("")}</select></label>
            <label class="lh-field"><span class="lh-label">Note (optional)</span><input name="note" maxlength="300" /></label>
            <p class="lh-error" role="alert" hidden></p>
            <div class="lh-actions">
              <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
              <button type="submit" class="lh-btn is-primary">Mark finished</button>
            </div>
          </form>`);
        const form = d2.querySelector("form");
        d2.querySelector('[data-act="cancel"]').addEventListener("click", () => d2.close());
        form.addEventListener("submit", async (e) => {
          e.preventDefault();
          const btn = form.querySelector('[type="submit"]');
          btn.disabled = true;
          try {
            await finishContainer(c, { reason: form.elements.reason.value, note: form.elements.note.value }, staff);
            saved = true;
            d2.close();
            showToast("Marked finished");
          } catch (ex) {
            const err = d2.querySelector(".lh-error");
            err.textContent = errText(ex, "Couldn't save. Try again.");
            err.hidden = false;
            btn.disabled = false;
          }
        });
        d2.addEventListener("close", () => resolve(saved));
      });
    }

    const returnText = (p, r) => (r.kind === "supplier"
      ? [`${plural(r.qty, p.stockUnit)} to ${r.supplierName || "the supplier"}`, r.reason, r.poNumber,
          r.raNumber && `Return no. ${r.raNumber}`, r.credit !== null && `credit ${money(r.credit)} expected`].filter(Boolean).join(" · ")
      : [`${plural(r.qty, p.stockUnit)} from ${r.patientName || "a patient"}`,
          r.resell ? `back in ${locLabel(r.loc)}${r.batch ? ` (${batchText(p, r.batch)})` : ""}` : "not resellable",
          r.invoiceId && `Invoice ${r.invoiceId}`].filter(Boolean).join(" · "));

    // Only shown once the product has a return
    const returnsHtml = (p, list) => (!list.length ? "" : `<div class="inv-pd-sec"><h4>Returns</h4><ul class="inv-open">${
      list.slice(0, 10).map((r) => {
        const s = r.kind === "supplier" ? r.status : "";
        return `<li><span><strong>${r.kind === "supplier" ? "Back to the supplier" : "From a patient"}</strong> · ${esc(niceDate(r.date) || when(r.at))}
            <small>${esc(returnText(p, r))}${r.by ? ` · ${esc(r.by)}` : ""}</small></span>
          ${s ? `<span class="inv-flag is-${s === "awaiting" ? "warn" : "info"}">${esc(RETURN_STATUS[s] || s)}${
            s === "credited" && r.creditReceived !== null ? ` ${esc(money(r.creditReceived))}` : ""}</span>` : "<span></span>"}
          ${s === "awaiting" && canMove ? `<button type="button" class="lh-btn" data-credit="${esc(r.id)}">Credit received</button>` : "<span></span>"}</li>`;
      }).join("")}</ul></div>`);

    // A patient brings it back, or it goes back to the supplier
    function returnDialog(p) {
      const today = dayKey();
      const unit = p.stockUnit;
      const lots = lotsOf(p.id);
      const batches = [...new Map(lots.map((l) => [`${l.batch}|${l.expiry}`, l])).values()];
      const sups = productSuppliers(p).map((t) => supplierOf(t.supplierId)).filter(Boolean);
      const supList = sups.length ? sups : st.suppliers.filter((s) => s.active);
      const pos = st.pos.filter((po) => ["part", "received"].includes(po.status) && po.lines.some((l) => l.productId === p.id));
      const each = p.cost !== null && p.cost !== undefined ? p.cost / Math.max(1, p.packSize) : null;
      const bn = batchName(p);

      const batchHtml = p.tracked ? `
        <label class="lh-field"><span class="lh-label">${esc(bn)}</span>
          <select class="fb-select" name="pbatch">${batches.map((l, i) =>
            `<option value="${i}">${esc(`${batchText(p, l.batch)} · Exp ${niceDate(l.expiry)}`)}</option>`).join("")}
            <option value="new">Another ${esc(bn.toLowerCase())}…</option></select></label>
        <div class="inv-two" data-role="pnew" hidden>
          <label class="lh-field"><span class="lh-label">${esc(bn)} number</span><input name="pbn" maxlength="40" autocomplete="off" /></label>
          <label class="lh-field"><span class="lh-label">Expiry date</span><input name="pbe" type="date" /></label>
        </div>` : "";
      const fromHtml = p.tracked
        ? (lots.length ? `<label class="lh-field"><span class="lh-label">Which one</span><select class="fb-select" name="slot">${lots.map((l, i) =>
            `<option value="${i}">${esc(`${lotWhere(l)} · ${batchText(p, l.batch)} · Exp ${niceDate(l.expiry)} · ${plural(l.qty, unit)}`)}${
              expiryState(l.expiry) === "expired" ? " · EXPIRED" : ""}</option>`).join("")}</select></label>`
          : '<p class="tb-none">There is no stock to send back.</p>')
        : `<div class="lh-field"><span class="lh-label">Taken from</span>${seg("sloc", LOCATIONS.map((l) => [l.key, `${l.label} (${p.stock[l.key]})`]),
            p.stock.shelf > 0 ? "shelf" : "jt")}</div>`;

      return new Promise((resolve) => {
        let saved = false, creditTyped = false;
        const d2 = openDialog("inv-dlg", `
          <form class="lh-form" novalidate>
            <div class="lh-dialog-head"><h3>Return: ${esc(p.name)}</h3></div>
            <div class="lh-field">${seg("kind", [["patient", "From a patient"], ["supplier", "Back to the supplier"]], "patient")}</div>

            <div data-kind="patient">
              <p class="inv-hint">A product a patient brought back. It came off stock when it was sold, so only a sealed one goes back in.</p>
              <div class="inv-two">
                <label class="lh-field"><span class="lh-label">Date returned</span><input type="date" name="pdate" value="${today}" max="${today}" /></label>
                <label class="lh-field"><span class="lh-label">How many</span>
                  <div class="fe-num"><input class="fe-input" name="pqty" type="number" min="1" max="99" step="1" value="1" inputmode="numeric" />
                    <span>${esc(unitPlural(unit))}</span></div></label>
                <label class="lh-field"><span class="lh-label">Timely invoice no. (optional)</span><input name="inv" maxlength="60" placeholder="e.g. 35775" />
                  <small class="fe-note">Links it to the sale, so it can't be returned twice.</small></label>
              </div>
              <label class="lh-field" data-role="pfind"><span class="lh-label">Patient (optional)</span>
                <input type="search" name="pq" placeholder="Search your patient list by name" autocomplete="off" /></label>
              <div class="ef-test-hits" data-role="phits"></div>
              <div data-role="ppick"></div>
              <div class="lh-field"><span class="lh-label">Its condition</span>
                ${seg("cond", [["resell", "Sealed: back into stock"], ["discard", "Opened or damaged: can't be resold"]], "resell")}</div>
              <div data-role="resell">
                <div class="lh-field"><span class="lh-label">Put back in</span>${seg("ploc", LOCATIONS.map((l) => [l.key, l.label]), "shelf")}</div>
                ${batchHtml}
              </div>
            </div>

            <div data-kind="supplier" hidden>
              <p class="inv-hint">Faulty, wrong item, expired or a recall. It comes off stock now and isn't counted as wastage.</p>
              ${fromHtml}
              <div class="inv-two">
                <label class="lh-field"><span class="lh-label">How many</span>
                  <div class="fe-num"><input class="fe-input" name="sqty" type="number" min="1" step="1" value="1" inputmode="numeric" />
                    <span>${esc(unitPlural(unit))}</span></div></label>
                <label class="lh-field"><span class="lh-label">Supplier</span>${supList.length
                  ? `<select class="fb-select" name="sup">${supList.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("")}</select>`
                  : '<span class="tb-none">Add a supplier first, in the Suppliers tab.</span>'}</label>
                <label class="lh-field"><span class="lh-label">Why</span>
                  <select class="fb-select" name="reason">${RETURN_REASONS.map((r) => `<option>${esc(r)}</option>`).join("")}</select></label>
                <label class="lh-field"><span class="lh-label">Came on order (optional)</span>
                  <select class="fb-select" name="po"><option value="">Not linked to an order</option>${pos.map((po) =>
                    `<option value="${esc(po.id)}">${esc(`${po.number} · ${po.supplier.name} · ${niceDate(po.orderDate)}`)}</option>`).join("")}</select></label>
                <label class="lh-field"><span class="lh-label">Their return number (optional)</span><input name="ra" maxlength="60" placeholder="RA / authorisation no." /></label>
                <label class="lh-field"><span class="lh-label">Credit expected, $</span>
                  <input name="credit" type="number" min="0" step="0.01" inputmode="decimal" /></label>
              </div>
              <label class="fe-check"><input type="checkbox" name="noCredit" /> No credit expected (e.g. they're replacing it)</label>
            </div>

            <label class="lh-field"><span class="lh-label">Note (optional)</span><input name="note" maxlength="300" /></label>
            <p class="lh-error" role="alert" hidden></p>
            <div class="lh-actions">
              <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
              <button type="submit" class="lh-btn is-primary">Record return</button>
            </div>
          </form>`);
        const form = d2.querySelector("form");
        const f = form.elements;
        const err = d2.querySelector(".lh-error");
        const submit = form.querySelector('[type="submit"]');

        // Patient: picked from the patient list (or left empty)
        let chosen = null, found = [], timer = null, seq = 0;
        const hits = d2.querySelector('[data-role="phits"]');
        const pick = d2.querySelector('[data-role="ppick"]');
        const findBox = d2.querySelector('[data-role="pfind"]');
        const showPick = () => {
          pick.innerHTML = chosen ? `<div class="ef-chosen"><span><strong>${esc(chosen.name)}</strong><br>
            <small class="muted">${esc([chosen.dob && `DOB ${chosen.dob}`, chosen.pttId && `ID ${chosen.pttId}`].filter(Boolean).join(" · "))}</small></span>
            <button type="button" class="lh-btn is-quiet" data-act="unpick">Change</button></div>` : "";
          findBox.hidden = !!chosen;
          if (chosen) hits.innerHTML = "";
        };
        f.pq.addEventListener("input", () => {
          clearTimeout(timer);
          const q = f.pq.value;
          if (q.trim().length < 2) { hits.innerHTML = ""; return; }
          const my = ++seq;
          timer = setTimeout(async () => {
            try { found = await searchPatients(q); } catch (ex) { console.warn(ex); found = []; }
            if (my !== seq || !d2.open) return;
            hits.innerHTML = found.length ? found.map((x, i) => `<button type="button" class="ef-hit" data-hit="${i}">
              <strong>${esc(x.name)}</strong><small>${esc([x.dob && `DOB ${x.dob}`, x.email].filter(Boolean).join(" · "))}</small></button>`).join("")
              : '<p class="tb-none">No patients found. Try their last name.</p>';
          }, 250);
        });
        f.pq.addEventListener("keydown", (e) => { if (e.key === "Enter") e.preventDefault(); });   // Enter doesn't save the form
        d2.addEventListener("click", (e) => {
          if (e.target.closest('[data-act="unpick"]')) { chosen = null; showPick(); f.pq.value = ""; f.pq.focus(); return; }
          const h = e.target.closest("[data-hit]");
          if (h) { chosen = found[Number(h.dataset.hit)] || null; showPick(); }
        });

        const fillCredit = () => {
          if (creditTyped || each === null) return;
          const n = parseInt(f.sqty.value, 10) || 0;
          f.credit.value = n ? (Math.round(n * each * 100) / 100).toFixed(2) : "";
        };
        const sync = () => {
          const k = f.kind.value;
          d2.querySelectorAll("[data-kind]").forEach((el) => { el.hidden = el.dataset.kind !== k; });
          d2.querySelector('[data-role="resell"]').hidden = f.cond.value !== "resell";
          if (p.tracked) d2.querySelector('[data-role="pnew"]').hidden = f.pbatch.value !== "new";
          f.credit.disabled = f.noCredit.checked;
          submit.textContent = k === "patient" ? "Record return" : "Send back";
          submit.hidden = k === "supplier" && ((p.tracked && !lots.length) || !supList.length);
        };
        fillCredit();
        sync();
        form.addEventListener("change", sync);
        form.addEventListener("input", (e) => {
          if (e.target.name === "credit") creditTyped = true;
          if (e.target.name === "sqty") fillCredit();
        });
        d2.querySelector('[data-act="cancel"]').addEventListener("click", () => d2.close());

        form.addEventListener("submit", async (e) => {
          e.preventDefault();
          err.hidden = true;
          const k = f.kind.value;
          submit.disabled = true;
          submit.textContent = "Saving…";
          try {
            if (k === "patient") {
              if (!chosen && f.pq.value.trim()) throw new Error("Choose the patient from the list, or clear the search box.");
              let batch = "", expiry = "";
              if (f.cond.value === "resell" && p.tracked) {
                if (f.pbatch.value === "new") {
                  if (f.pbe.validity && f.pbe.validity.badInput) throw new Error("That expiry date doesn't exist. Check the day.");
                  batch = f.pbn.value.trim();
                  expiry = f.pbe.value;
                } else {
                  const l = batches[Number(f.pbatch.value)];
                  batch = l.batch;
                  expiry = l.expiry;
                }
              }
              const r = await recordPatientReturn(p, {
                date: f.pdate.value, qty: f.pqty.value, resell: f.cond.value === "resell", loc: f.ploc.value,
                batch, expiry, invoiceId: f.inv.value, patientId: chosen ? chosen.id : "", patientName: chosen ? chosen.name : "", note: f.note.value,
              }, staff);
              const bd = r.backdated || {};
              showToast([
                f.cond.value === "resell" ? `Return recorded. ${plural(parseInt(f.pqty.value, 10), unit)} back in ${locLabel(f.ploc.value)}.`
                  : "Return recorded. Stock wasn't changed.",
                bd.lines ? `${bd.lines} count line${bd.lines === 1 ? "" : "s"} corrected${bd.closed ? `, ${bd.closed} investigation${bd.closed === 1 ? "" : "s"} closed` : ""}.` : "",
                bd.skipped && bd.skipped.length ? `Already accepted, so not changed: ${bd.skipped.join(", ")}.` : "",
              ].filter(Boolean).join(" "));
            } else {
              const lot = p.tracked ? lots[Number(f.slot.value)] : { loc: f.sloc.value, batch: "", expiry: "" };
              const s = supList.find((x) => x.id === f.sup.value) || null;
              await recordSupplierReturn(p, {
                lot, qty: f.sqty.value, reason: f.reason.value, supplierId: s ? s.id : "", supplierName: s ? s.name : "",
                poId: f.po.value, raNumber: f.ra.value, credit: f.credit.value, noCredit: f.noCredit.checked, note: f.note.value,
              }, staff);
              showToast(f.noCredit.checked ? "Returned to the supplier." : "Returned to the supplier. It's waiting for its credit.");
            }
            saved = true;
            d2.close();
          } catch (ex) {
            console.error("Return failed:", ex);
            err.textContent = errText(ex, "Couldn't save. Try again.");
            err.hidden = false;
            submit.disabled = false;
            submit.textContent = k === "patient" ? "Record return" : "Send back";
          }
        });
        d2.addEventListener("close", () => { clearTimeout(timer); resolve(saved); });
      });
    }

    function creditDialog(r) {
      return new Promise((resolve) => {
        let saved = false;
        const d2 = openDialog("inv-dlg", `
          <form class="lh-form" novalidate>
            <div class="lh-dialog-head"><h3>Credit received: ${esc(r.productName)}</h3>
              <p>${esc(plural(r.qty, r.unit))} back to ${esc(r.supplierName || "the supplier")} on ${esc(niceDate(r.date))}${
                r.credit !== null ? ` · ${esc(money(r.credit))} expected` : ""}.</p></div>
            <div class="inv-two">
              <label class="lh-field"><span class="lh-label">Amount credited, $</span>
                <input name="amount" type="number" min="0" step="0.01" value="${r.credit !== null ? esc(Number(r.credit).toFixed(2)) : ""}" /></label>
              <label class="lh-field"><span class="lh-label">Credit note no. (optional)</span><input name="cn" maxlength="60" /></label>
            </div>
            <label class="lh-field"><span class="lh-label">Note (optional)</span><input name="note" maxlength="300" /></label>
            <p class="lh-error" role="alert" hidden></p>
            <div class="lh-actions">
              <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
              <button type="submit" class="lh-btn is-primary">Mark credited</button>
            </div>
          </form>`);
        const form = d2.querySelector("form");
        d2.querySelector('[data-act="cancel"]').addEventListener("click", () => d2.close());
        form.addEventListener("submit", async (e) => {
          e.preventDefault();
          const btn = form.querySelector('[type="submit"]');
          btn.disabled = true;
          try {
            await markReturnCredited(r.id, { amount: form.elements.amount.value, creditNoteNo: form.elements.cn.value, note: form.elements.note.value }, staff);
            saved = true;
            d2.close();
            showToast("Marked credited");
          } catch (ex) {
            const err = d2.querySelector(".lh-error");
            err.textContent = errText(ex, "Couldn't save. Try again.");
            err.hidden = false;
            btn.disabled = false;
          }
        });
        d2.addEventListener("close", () => resolve(saved));
      });
    }

    box.addEventListener("change", (e) => {
      const t = e.target;
      if (t.dataset.sl === "from" && /^\d{4}-\d{2}-\d{2}$/.test(t.value) && t.value <= dayKey()) {
        sl.fromKey = t.value;
        if (sl.open) loadSales(); else drawSales();
      } else if (t.dataset.sl === "only") { sl.only = t.checked; drawSales(); }
      else if (t.dataset.slpick) { if (t.checked) sl.sel.add(t.dataset.slpick); else sl.sel.delete(t.dataset.slpick); drawSales(); }
    });

    box.addEventListener("click", async (e) => {
      if (e.target.closest('[data-act="close"]')) { dlg.close(); return; }
      const moreEl = box.querySelector('[data-role="more"]');
      const moreBtn = e.target.closest('[data-act="more"]');
      if (moreBtn) {
        if (moreEl) { moreEl.hidden = !moreEl.hidden; moreBtn.setAttribute("aria-expanded", String(!moreEl.hidden)); }
        return;
      }
      if (moreEl) moreEl.hidden = true;   // any other click closes the menu (its items carry on below)
      const tb = e.target.closest("[data-tab]");
      if (tb) { pdTab = tb.dataset.tab; draw({ quick: true }); return; }
      const fx = e.target.closest("[data-fix]");
      if (fx) {
        if (await fixDifference(id, fx.dataset.loc || "shelf")) { await load(); if (dlg.open) draw(); }
        return;
      }
      const sb = e.target.closest("button[data-sl]");
      if (sb && !sl.busy) {
        if (sb.dataset.sl === "load") loadSales();
        else if (sb.dataset.sl === "take") settleSales(true, sb);
        else if (sb.dataset.sl === "mark") settleSales(false, sb);
        return;
      }
      const p = st.products.find((x) => x.id === id);
      if (!p) return;
      if (e.target.closest('[data-act="place-move"]')) {
        if (await placeMoveDialog(p)) { await load(); if (dlg.open) draw(); }
        return;
      }
      if (e.target.closest('[data-act="levels"]')) {
        if (await levelsDialog(p)) { await load(); if (dlg.open) draw(); }
        return;
      }
      if (e.target.closest('[data-act="sale"]')) {
        if (await saleDialog(p)) { await load(); if (dlg.open) draw(); }
        return;
      }
      if (e.target.closest('[data-act="paper"]')) {
        if (await paperUseDialog(p)) { await load(); if (dlg.open) draw(); }
        return;
      }
      if (e.target.closest('[data-act="return"]')) {
        if (await returnDialog(p)) { await load(); if (dlg.open) draw(); }
        return;
      }
      const cr = e.target.closest("[data-credit]");
      if (cr) {
        const r = pdReturns.find((x) => x.id === cr.dataset.credit);
        if (r && await creditDialog(r)) { if (dlg.open) draw(); }
        return;
      }
      const em = e.target.closest("[data-editmove]");
      if (em) {
        const m = pdMoves.find((x) => x.id === em.dataset.editmove);
        if (m && await editWriteoffDialog(p, m)) { await load(); if (dlg.open) draw(); }
        return;
      }
      const un = e.target.closest("[data-undo]");
      if (un) {
        const m = pdMoves.find((x) => x.id === un.dataset.undo);
        if (m && await undoDialog(p, m)) { await load(); if (dlg.open) draw(); }
        return;
      }
      const tu = e.target.closest("[data-touse]");
      if (tu) {
        const m = pdMoves.find((x) => x.id === tu.dataset.touse);
        if (m && await paperUseDialog(p, m)) { await load(); if (dlg.open) draw(); }
        return;
      }
      if (e.target.closest('[data-act="open-new"]')) {
        if (await (isMachineProduct(p) ? fitMachine(p) : openSharedDialog(p))) { await load(); if (dlg.open) draw(); }
        return;
      }
      const fin = e.target.closest("[data-finish]");
      if (fin) {
        const c = st.open.find((x) => x.id === fin.dataset.finish);
        if (c && await finishSharedDialog(c, p)) { await load(); if (dlg.open) draw(); }
        return;
      }
      if (e.target.closest('[data-act="add-lots"]')) {
        if (await trackingDialog(p, true)) { await load(); if (dlg.open) draw(); }
        return;
      }
      const el = e.target.closest("[data-editlot]");
      if (el) {
        const lot = lotsOf(id)[Number(el.dataset.editlot)];
        if (lot && await editLotDialog(p, lot)) { await load(); if (dlg.open) draw(); }
        return;
      }
      if (e.target.closest('[data-act="edit"]')) { dlg.close(); editProduct(p); return; }
      if (e.target.closest('[data-act="ledger"]')) { ledgerDialog(p); return; }
      if (e.target.closest('[data-act="base-check"]')) { dlg.close(); rebuildDialog([p], p.name, { fromBases: true }); return; }
      if (e.target.closest('[data-act="base-set"]')) { dlg.close(); rebuildDialog([p], p.name); return; }
      if (e.target.closest('[data-act="base-remove"]')) {
        const ok = await confirmDialog({ title: `Remove the base count for ${p.name}?`,
          message: "Stock doesn't change. It's kept in the history, and you can set a new one at any time.", confirmLabel: "Remove", tone: "warning" });
        if (!ok) return;
        try { await removeBaseCount(p, staff); showToast("Base count removed"); await load(); if (dlg.open) draw(); }
        catch (err) { console.error(err); showToast(errText(err, "Couldn't remove it. Try again.")); }
        return;
      }
      const rs = e.target.closest("[data-base-restore]");
      if (rs) {
        const b = st.bases.get(p.id);
        const hist = b ? b.history.filter((h) => /^\d{4}-\d{2}-\d{2}$/.test(h.dateKey || "")).slice(-3).reverse() : [];
        const h = hist[Number(rs.dataset.baseRestore)];
        if (!h) return;
        try {
          await saveBaseCount(p, { dateKey: h.dateKey, shelf: h.shelf, jt: h.jt, note: "Earlier base count used again" }, staff);
          showToast(`Base count is ${niceDate(h.dateKey)} again. Stock wasn't changed.`);
          await load();
          if (dlg.open) draw();
        } catch (err) { console.error(err); showToast(errText(err, "Couldn't save. Try again.")); }
        return;
      }
      if (e.target.closest('[data-act="request"]')) { dlg.close(); location.hash = `#/tasks/order/${encodeURIComponent(id)}`; return; }
      const s = e.target.closest("[data-stock]");
      if (s && await stockAction(p, s.dataset.stock)) {
        await load();
        if (dlg.open) draw();
      }
    });
    draw();
  }

  /* ---------- Requests ---------- */
  const reqAge = (r) => (r.createdAt ? Math.floor((Date.now() - r.createdAt.getTime()) / 864e5) : 0);
  // The order approver (Requests → Order approver). "Joanna" from "Dr Joanna Teh".
  const isApprover = () => !!st.reqCfg.approverId && st.reqCfg.approverId === myUid();
  const apName = () => st.reqCfg.approverName || "the approver";
  const apShort = () => String(st.reqCfg.approverName || "").replace(/^dr\.?\s+/i, "").split(/\s+/)[0] || "approval";
  const apPoss = () => (st.reqCfg.approverName ? `${apShort()}'s` : "the approver's");

  // A request waiting for the approver: their buttons, or for everyone else, who it's waiting for
  function waitActs(r, mine, delBtn = "") {
    const id = esc(r.id);
    if (isApprover()) {
      return `<div class="rq2-acts">
          <button type="button" class="lh-btn is-primary" data-rqappr="approve" data-id="${id}">Approve as asked</button>
          <button type="button" class="lh-btn" data-rqappr="review" data-id="${id}">Review and change…</button>
          <span class="inv-spacer"></span>
          <button type="button" class="lh-btn rq2-btn" data-rqappr="cancel" data-id="${id}"
            title="Nothing is ordered, and the person who asked is emailed">${rqIc(RQ_IC.cancel)}<span>Cancel request</span></button></div>
        <p class="inv-hint rq2-wait">Approve as asked sends everything to the ordering team. To take some from JT storage,
          change an amount or remove an item, use Review and change.</p>`;
    }
    const acts = [
      (canMove || mine) && rqBtn(`data-req="email" data-id="${id}"`, "email", "Email it again", `Sends it to ${apName()} again`),
      mine && rqBtn(`data-req="cancel" data-id="${id}"`, "cancel", "Cancel request", "You asked for it: cancel it while it's still open"),
    ].filter(Boolean).join("");
    return `<p class="inv-hint rq2-wait">Waiting for ${esc(apPoss())} approval. The ordering team can order it once it's approved.</p>
      ${acts || delBtn ? `<div class="rq2-acts">${acts}<span class="inv-spacer"></span>${delBtn}</div>` : ""}`;
  }
  
  // Filling a request from JT storage: Manage inventory, or JT approvers who also order
  const canFill = canMove && (canManage || canJt);
  const stockNeed = (it, p) => (it.unitKind === "stock" ? it.qty : it.qty * Math.max(1, p.packSize));
  const filledOf = (r, i) => Number((r.jtFilled || {})[i]) || 0;
  // Each item's next step: done (filled from JT) · jt (JT has enough) · part (JT has some) · order
  function jtPlan(r) {
    return r.items.map((it, i) => {
      const p = st.products.find((x) => x.id === it.productId) || null;
      if (!p) return { i, it, p: null, need: it.qty, jt: 0, state: "order" };
      const need = Math.max(0, stockNeed(it, p) - filledOf(r, i));
      const jt = p.stock.jt;
      const state = need <= 0 ? "done" : r.loc !== "shelf" ? "order" : jt >= need ? "jt" : jt > 0 ? "part" : "order";
      return { i, it, p, need, jt, state };
    });
  }
  const jtTag = (r) => {
    const left = jtPlan(r).filter((x) => x.state !== "done");
    if (!left.length) return "";
    if (left.every((x) => x.state === "jt")) return '<span class="rq2-tag is-green">JT storage has it all</span>';
    if (left.some((x) => x.state === "jt" || x.state === "part")) return '<span class="rq2-tag is-amber">JT storage has some</span>';
    return "";
  };

  function renderRequests() {
    injectReqCss();
    const n = (fn) => st.requests.filter(fn).length;
    const counts = {
      open: n((r) => r.status === "open"),
      ordered: n((r) => r.status === "ordered"),
      received: n((r) => r.status === "received"),
      closed: n((r) => r.status === "declined" || r.status === "cancelled"),
    };
    const open = st.requests.filter((r) => r.status === "open");
    const appr = open.filter(awaitingApproval);              // waiting for the approver: the ordering team can't act yet
    const ready = open.filter((r) => !awaitingApproval(r));
    const urgent = ready.filter((r) => r.urgency === "urgent").length;
    const waiting = ready.filter((r) => reqAge(r) >= REQ_WAIT_DAYS).length;
    const fromJt = ready.filter((r) => jtPlan(r).some((x) => x.state === "jt" || x.state === "part")).length;
    if (st.reqOpen === null) {
      st.reqOpen = new Set(open.filter((r) => r.urgency === "urgent" || (isApprover() && awaitingApproval(r))).map((r) => r.id));
    }

    const segF = (name, items, cur, key) => seg(name, items, cur).replace(new RegExp(`name="${name}"`, "g"), `name="${name}" data-f="${key}"`);
    body.innerHTML = `
      <div class="rq2-stats">
        ${[...(st.reqCfg.approverId || appr.length ? [["approval", `Waiting for ${apShort()}`, appr.length, appr.length ? "is-appr" : ""]] : []),
          ["", "To order", ready.length, ""], ["urgent", "Urgent", urgent, urgent ? "is-bad" : ""],
          ["waiting", `Waiting ${REQ_WAIT_DAYS}+ days`, waiting, waiting ? "is-warn" : ""],
          ...(canSee ? [["jt", "Can come from JT storage", fromJt, fromJt ? "is-good" : ""]] : [])].map(([k, label, num, tone]) => {
          const on = st.reqFilter === "open" && st.reqQuick === k;
          return `<button type="button" class="rq2-stat ${tone}${on ? " is-on" : ""}" data-rqquick="${k}" aria-pressed="${on}">
            <span>${esc(label)}</span><b>${num}</b></button>`;
        }).join("")}
      </div>
      <div class="inv-tools">
        ${segF("rq-f", [["open", "Open", counts.open], ["ordered", "Ordered", counts.ordered], ["received", "Received", counts.received],
          ["closed", "Declined & cancelled"], ["all", "All"]], st.reqFilter, "reqFilter")}
        ${st.reqFilter === "open" ? segF("rq-v", [["list", "By request"], ["supplier", "By supplier"]], st.reqView, "reqView") : ""}
        <span class="inv-spacer"></span>
        ${canManage ? `<button type="button" class="ff-btn" data-act="approver">Order approver: ${esc(st.reqCfg.approverName || "nobody")}</button>
          <a class="ff-btn" href="#/inventory/notifications">Email notifications</a>` : ""}
        ${canRequest ? '<a class="ff-btn is-primary" href="#/tasks/order">+ Request order</a>' : ""}
      </div>
      <div data-role="reqs"></div>`;
    const box = body.querySelector('[data-role="reqs"]');
    const f = st.reqFilter;
    const QUICK = { approval: `Waiting for ${apShort()}`, urgent: "Urgent", waiting: `Waiting ${REQ_WAIT_DAYS}+ days`, jt: "Can come from JT storage" };
    const quick = f === "open" && QUICK[st.reqQuick] ? st.reqQuick : "";
    const quickOk = (r) => !quick || (quick === "approval" ? awaitingApproval(r)
      : awaitingApproval(r) ? false
      : quick === "urgent" ? r.urgency === "urgent"
      : quick === "waiting" ? reqAge(r) >= REQ_WAIT_DAYS
      : jtPlan(r).some((x) => x.state === "jt" || x.state === "part"));
    const rows = st.requests.filter((r) => (f === "all" || (f === "closed" ? ["declined", "cancelled"].includes(r.status) : r.status === f))
      && quickOk(r));
    if (quick) {
      box.insertAdjacentHTML("beforebegin", `<div class="rq2-quick">Showing <b>${esc(QUICK[quick])}</b> only ·
        <button type="button" class="rc-link" data-rqquick="">Show all open</button></div>`);
    }
    // Open: urgent first, then the ones waiting longest. Others: newest first (as loaded).
    if (f === "open") {
      const apFirst = isApprover() ? 1 : -1;
      rows.sort((a, b) => apFirst * (awaitingApproval(b) - awaitingApproval(a))
        || (b.urgency === "urgent") - (a.urgency === "urgent")
        || (a.createdAt ? a.createdAt.getTime() : 0) - (b.createdAt ? b.createdAt.getTime() : 0));
    }
    if (!rows.length) {
      box.innerHTML = `<div class="tm-empty">${quick ? "No open requests match."
        : f === "open" ? "No open requests. Nice." : "Nothing here yet."}</div>`;
      return;
    }
    box.innerHTML = f === "open" && st.reqView === "supplier"
      ? bySupplierHtml(rows.filter((r) => !awaitingApproval(r)))
      : reqListHtml(rows, f === "open" && canMove);
    syncReqSel();
  }

  function reqListHtml(rows, pick) {
    const ids = new Set(rows.map((r) => r.id));
    [...st.reqSel].forEach((id) => { if (!ids.has(id)) st.reqSel.delete(id); });
    return `<div class="rq2-list">
      ${pick ? `<div class="rq2-bar"><label class="fe-check"><input type="checkbox" data-rqall /> <span data-role="rqselcount">Select all</span></label>
        <span class="inv-spacer"></span>
        <button type="button" class="lh-btn" data-act="rq-bulk" hidden>Mark as ordered</button></div>` : ""}
      ${rows.map((r) => reqRow(r, pick)).join("")}</div>`;
  }

  // One request: a single line, opened up to show its items and actions
  function reqRow(r, pick) {
    const opened = st.reqOpen.has(r.id);
    const isOpen = r.status === "open";
    const urgent = isOpen && r.urgency === "urgent";
    const age = isOpen ? reqAge(r) : 0;
    const names = r.items.map((it) => it.name);
    const notListed = r.items.filter((it) => !it.productId).length;
    const onPo = r.items.some((_, i) => itemOnPo(r.id, i, st.pos));
    return `
      <article class="rq2-row${urgent ? " is-urgent" : ""}${opened ? " is-open" : ""}">
        <div class="rq2-head" data-rqtoggle="${esc(r.id)}" role="button" tabindex="0" aria-expanded="${opened}">
          ${pick && !awaitingApproval(r) ? `<input type="checkbox" class="rq2-pick" data-rqpick="${esc(r.id)}"${st.reqSel.has(r.id) ? " checked" : ""} aria-label="Select ${esc(reqNumber(r))}" />`
            : pick ? '<span class="rq2-pick" aria-hidden="true"></span>' : ""}
          <div class="rq2-main">
            <div class="rq2-top"><strong>${esc(r.requestedBy || "Someone")}</strong>
              ${urgent ? '<span class="inv-flag is-bad">Urgent</span>' : ""}
              ${awaitingApproval(r) ? `<span class="rq2-tag is-purple">Waiting for ${esc(apShort())}</span>` : ""}
              ${age >= REQ_WAIT_DAYS ? `<span class="inv-flag is-warn">${age} days</span>` : ""}
              ${r.deleted ? '<span class="rq-status is-cancelled">Deleted</span>'
                : isOpen ? "" : `<span class="rq-status is-${r.status}">${esc(REQ_STATUS[r.status])}</span>`}
              <small class="muted">${esc(reqNumber(r))} · For ${esc(locLabel(r.loc))} · ${esc(whenShort(r.createdAt))}</small></div>
            <div class="rq2-sum">${esc(plural(r.items.length, "item"))} · ${esc(names.slice(0, 3).join(", "))}${names.length > 3 ? ` +${names.length - 3}` : ""}
              ${notListed ? `<span class="rq2-tag is-purple">${notListed} not on the product list</span>` : ""}
              ${r.note ? '<span class="rq2-tag">Has a note</span>' : ""}
              ${onPo ? '<span class="rq2-tag is-info">On a purchase order</span>' : ""}
              ${isOpen && !awaitingApproval(r) && canSee ? jtTag(r) : ""}</div>
          </div>
          <span class="rq2-chev" aria-hidden="true">${opened ? "▴" : "▾"}</span>
        </div>
        ${opened ? reqDetail(r) : ""}
      </article>`;
  }

  function reqDetail(r) {
    const mine = r.requestedByUid === myUid();
    const isOpen = r.status === "open";
    const handled = ["ordered", "declined", "received"].includes(r.status) && (r.response || r.handledBy);
    const plan = jtPlan(r);
    const wa = awaitingApproval(r);
    const chip = (p, loc) => `<span class="rq2-stock${p.stock[loc] <= 0 ? " is-out" : lowAt(p, loc) ? " is-low" : ""}">${p.stock[loc]}</span>`;
    const step = (x) => (x.state === "done" ? '<span class="rq2-tag is-green">Filled from JT ✓</span>'
      : x.state === "jt" ? '<span class="rq2-tag is-green">JT storage has enough</span>'
      : x.state === "part" ? `<span class="rq2-tag is-amber">JT has ${x.jt} of ${x.need}</span>`
      : '<span class="rq2-tag">Needs ordering</span>');
    const rows = plan.map((x) => {
      const it = x.it, p = x.p;
      const onPo = itemOnPo(r.id, x.i, st.pos);
      const sup = p ? (supplierOf(p.supplierId) || {}).name || "" : "";
      return `<tr>
        <td><strong>${esc(p ? p.name : it.name)}</strong>${it.linked && p && it.askedName !== p.name
          ? ` <small class="muted">asked as “${esc(it.askedName)}”</small>` : ""}${
          it.productId ? (it.linked ? ' <span class="rq2-tag is-green">Added to the product list</span>' : "")
          : ` <span class="rq2-tag is-purple">Not on the product list</span>${canMove && isOpen && !wa ? `<span class="rq2-addp">
              <button type="button" class="lh-btn" data-rqnewp="${esc(r.id)}" data-i="${x.i}">+ Add to product list</button>
              <button type="button" class="rc-link" data-rqlinkp="${esc(r.id)}" data-i="${x.i}">It's already on the list</button></span>` : ""}`}${
          onPo ? ` <a class="inv-flag is-info" href="#/inventory/po/${esc(onPo.id)}">On ${esc(onPo.number)} · ${esc(deliveryStatus(onPo))}</a>` : ""}</td>
        <td>${esc(plural(it.qty, it.unit))}${(it.added || []).length
          ? `<br><small class="muted">incl. ${esc(it.added.map((a) => `${a.qty} from ${a.by}`).join(", "))}</small>` : ""}</td>
        ${canSee ? `<td>${p ? chip(p, "shelf") : "—"}</td><td>${p ? chip(p, "jt") : "—"}</td>` : ""}
        <td class="muted">${esc(sup || "—")}</td>
        ${isOpen && canSee ? `<td>${step(x)}</td>` : ""}</tr>`;
    }).join("");
    const fillable = canFill && isOpen && !wa && plan.some((x) => x.state === "jt" || x.state === "part");
    const allJt = plan.every((x) => x.state === "done" || x.state === "jt");
    const needOrder = plan.some((x) => x.state === "order" || x.state === "part");
    const id = esc(r.id);
    const asker = r.requestedBy || "the person who asked";
    const canDel = (canMove || isApprover()) && !r.deleted && ["open", "ordered"].includes(r.status);
    const delBtn = canDel ? rqBtn(`data-req="delete" data-id="${id}"`, "del", "Delete…",
      "Take it off the lists, even if it's approved or ordered. It's kept in the history with your reason.", " is-danger") : "";
    const sideActs = [
      canMove && rqBtn(`data-req="ordered" data-id="${id}"`, "ordered", "Already ordered…",
        `Ordered by phone or on their website: marks it Ordered and emails ${asker}`),
      canMove && rqBtn(`data-req="declined" data-id="${id}"`, "decline", "Decline…", `Not ordering it: ${asker} is emailed your reason`),
      rqBtn(`data-req="email" data-id="${id}"`, "email", "Email it again", "Sends it to the ordering team again"),
    ].filter(Boolean).join("");
    const endActs = [
      mine && rqBtn(`data-req="cancel" data-id="${id}"`, "cancel", "Cancel request", "You asked for it: cancel it while it's still open"),
      delBtn,
    ].filter(Boolean).join("");
    return `<div class="rq2-body">
      <table class="inv-table rq2-table"><thead><tr><th>Product</th><th>Qty</th>${canSee ? "<th>Shelf</th><th>JT</th>" : ""}<th>Supplier</th>${
        isOpen && canSee ? "<th>Next step</th>" : ""}</tr></thead><tbody>${rows}</tbody></table>
      ${r.note ? `<p class="rq-note">“${esc(r.note)}”</p>` : ""}
      ${handled ? `<p class="rq-resp"><strong>${esc(REQ_STATUS[r.status])}${r.handledBy ? ` by ${esc(r.handledBy)}` : ""}${
        r.handledAt ? `, ${esc(when(r.handledAt))}` : ""}</strong>${r.response ? `: ${esc(r.response)}` : ""}</p>` : ""}
      ${fillable && needOrder ? '<p class="inv-hint">JT storage has some of this. Fill what it has, and order the rest.</p>' : ""}
      ${r.deleted ? `<p class="rq-resp"><strong>Deleted${r.deletedBy ? ` by ${esc(r.deletedBy)}` : ""}</strong>${
        r.deleteReason ? `: ${esc(r.deleteReason)}` : ""}</p>` : ""}
      ${wa ? waitActs(r, mine, delBtn) : isOpen && (canMove || mine) ? `<div class="rq2-acts">
        ${fillable ? rqBtn(`data-rqfill="${id}"`, "jt", allJt ? "Fill from JT storage" : "Fill what JT storage has…",
          "Move it from JT storage to the Shelf instead of ordering", " is-primary") : ""}
        ${canMove && needOrder ? rqBtn(`data-rqpo="${id}"`, "po", "Make a purchase order…",
          "Put it on an order to the supplier", fillable ? "" : " is-primary") : ""}
        ${(fillable || (canMove && needOrder)) && sideActs ? '<span class="rq2-sep" aria-hidden="true"></span>' : ""}
        ${sideActs}
        <span class="inv-spacer"></span>
        ${endActs}
      </div>` : delBtn ? `<div class="rq2-acts"><span class="inv-spacer"></span>${delBtn}</div>` : ""}
    </div>`;
  }

  // Fill a request from JT storage: each item's amount can be lowered (e.g. to keep some in JT)
  function fillFromJtDialog(r) {
    const plan = jtPlan(r);
    const can = plan.filter((x) => x.state === "jt" || x.state === "part");
    if (!can.length) { showToast("JT storage doesn't have any of these now."); return; }
    const restLeft = plan.some((x) => x.state === "order" || x.state === "part");
    const dlg = openDialog("inv-dlg", `
      <form class="lh-form" novalidate>
        <div class="lh-dialog-head"><h3>Fill ${esc(reqNumber(r))} from JT storage</h3>
          <p>For ${esc(r.requestedBy || "the requester")}. It moves from JT storage to the Shelf now, oldest expiry first, and is logged in Activity.</p></div>
        <table class="inv-table rq2-table"><thead><tr><th>Product</th><th>Still needed</th><th>JT has</th><th>Move now</th></tr></thead><tbody>
          ${can.map((x) => {
            const max = Math.min(x.need, x.jt);
            return `<tr><td><strong>${esc(x.p.name)}</strong></td><td>${esc(plural(x.need, x.p.stockUnit))}</td><td>${x.jt}</td>
              <td><input class="fe-input inv-num" type="number" min="0" max="${max}" step="1" inputmode="numeric" data-fill="${x.i}" value="${max}"
                aria-label="${esc(`${x.p.name}: how many to move`)}" /></td></tr>`;
          }).join("")}
        </tbody></table>
        ${restLeft ? '<p class="inv-hint">Anything JT storage can\'t cover stays open to order. By supplier only shows what\'s still needed.</p>' : ""}
        <label class="lh-field"><span class="lh-label">Note (optional)</span>
          <input name="note" maxlength="300" placeholder="e.g. Kept 2 in JT for Friday" /></label>
        <p class="lh-error" role="alert" hidden></p>
        <div class="lh-actions">
          <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
          <button type="submit" class="lh-btn is-primary">Move to the Shelf</button>
        </div>
      </form>`);
    const form = dlg.querySelector("form");
    const err = dlg.querySelector(".lh-error");
    let busy = false;
    dlg.addEventListener("cancel", (e) => { if (busy) e.preventDefault(); });
    dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => { if (!busy) dlg.close(); });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      err.hidden = true;
      const picks = [...form.querySelectorAll("[data-fill]")].map((el) => {
        const x = plan.find((y) => y.i === Number(el.dataset.fill));
        return { i: x.i, productId: x.p.id, name: x.p.name, qty: Number(el.value), max: Math.min(x.need, x.jt) };
      });
      const bad = picks.find((p) => !Number.isInteger(p.qty) || p.qty < 0 || p.qty > p.max);
      if (bad) { err.textContent = `${bad.name}: enter 0 to ${bad.max}.`; err.hidden = false; return; }
      const go = picks.filter((p) => p.qty > 0);
      if (!go.length) { err.textContent = "Enter how many to move."; err.hidden = false; return; }
      const complete = plan.every((x) => x.state === "done" || ((go.find((p) => p.i === x.i) || {}).qty || 0) >= x.need);
      busy = true;
      const btn = form.querySelector('[type="submit"]');
      btn.disabled = true;
      btn.textContent = "Moving…";
      try {
        await fillRequestFromJt(r, go, { complete, note: form.elements.note.value.trim() }, staff);
        if (complete) callApi({ action: "inventory", op: "notifyUpdate", requestId: r.id }).catch((ex) => console.warn("Update email failed:", ex));
        busy = false;
        dlg.close();
        showToast(complete ? `${reqNumber(r)} filled from JT storage and marked Received`
          : "Moved to the Shelf. The rest is still open to order.");
        load();
      } catch (ex) {
        console.error("Fill from JT failed:", ex);
        busy = false;
        err.textContent = errText(ex, "Couldn't move it. Try again.");
        err.hidden = false;
        btn.disabled = false;
        btn.textContent = "Move to the Shelf";
      }
    });
  }

  /* ---------- Order requests: an item typed by hand, added to (or found on) the product list ---------- */
  // A boxed product: did "3" mean 3 boxes or 3 single items? Resolves "order", "stock", or null (cancelled)
  function askUnitKind(p, it, r) {
    const per = Math.max(1, parseInt(p.packSize, 10) || 1);
    const ou = p.orderUnit || "box", su = p.stockUnit || "item";
    if (per < 2 || ou.toLowerCase() === su.toLowerCase()) return Promise.resolve("order");
    return new Promise((resolve) => {
      let out = null;
      const dlg = openDialog("inv-dlg", `
        <form class="lh-form" novalidate>
          <div class="lh-dialog-head"><h3>${esc(it.qty)} of what?</h3>
            <p>${esc(r.requestedBy || "They")} asked for <strong>${esc(it.qty)}</strong> of “${esc(it.askedName || it.name)}”.
              ${esc(p.name)} comes as a ${esc(ou)} of ${per} ${esc(unitPlural(su))}. Which did they mean?</p></div>
          <div class="tb-staff">
            <label class="fe-check"><input type="radio" name="k" value="order" checked /> ${esc(plural(it.qty, ou))}
              <small class="muted">(${esc(plural(it.qty * per, su))})</small></label>
            <label class="fe-check"><input type="radio" name="k" value="stock" /> ${esc(plural(it.qty, su))}</label>
          </div>
          <div class="lh-actions">
            <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
            <button type="submit" class="lh-btn is-primary">Link it</button>
          </div>
        </form>`);
      const form = dlg.querySelector("form");
      dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => dlg.close());
      form.addEventListener("submit", (e) => { e.preventDefault(); out = form.elements.k.value; dlg.close(); });
      dlg.addEventListener("close", () => resolve(out));
    });
  }

  async function linkItem(r, i, p) {
    const it = r.items[i];
    const kind = await askUnitKind(p, it, r);
    if (!kind) return false;
    await linkRequestItem(r, i, p, { unitKind: kind }, staff);
    showToast(`“${it.askedName || it.name}” is now ${p.name} on ${reqNumber(r)}. It can go on a purchase order.`);
    st.reqOpen.add(r.id);
    await load();
    return true;
  }

  // + Add to product list: the New product window with the name filled in, then linked to the request
  function addRequestProduct(rid, i) {
    const r = st.requests.find((x) => x.id === rid);
    const it = r && r.items[i];
    if (!it) return;
    editProduct(null, {
      prefill: { name: it.name, supplierId: it.supplierId || "" },
      note: `From ${reqNumber(r)}: ${r.requestedBy || "someone"} asked for ${it.qty} of “${it.name}”. Once it's added, it's linked to the request.`,
      onSaved: async (id) => {
        await load();
        const p = st.products.find((x) => x.id === id);
        const fresh = st.requests.find((x) => x.id === rid) || r;
        if (!p) return;
        try { await linkItem(fresh, i, p); }
        catch (err) {
          console.error("Request item not linked:", err);
          showToast(errText(err, `${p.name} was added, but couldn't be linked to ${reqNumber(r)}. Use “It's already on the list”.`));
        }
      },
    });
  }

  // It's already on the list: choose the product (the closest name is chosen first)
  function linkRequestProductDialog(rid, i) {
    const r = st.requests.find((x) => x.id === rid);
    const it = r && r.items[i];
    if (!it) return;
    const list = st.products.filter((p) => p.active);
    if (!list.length) { showToast("There are no products yet. Use + Add to product list."); return; }
    const g = suggestInvoiceLinks([{ name: it.name, n: 1 }], list)[0] || {};
    const guess = g.product ? g.product.id : g.candidates && g.candidates.length ? g.candidates[0].id : "";
    const dlg = openDialog("inv-dlg", `
      <form class="lh-form" novalidate>
        <div class="lh-dialog-head"><h3>Which product is “${esc(it.name)}”?</h3>
          <p>From ${esc(reqNumber(r))}. The request keeps what ${esc(r.requestedBy || "they")} typed, and it's ordered as the product you choose.</p></div>
        <label class="lh-field"><span class="lh-label">Product</span>
          <select class="fb-select" name="pid"><option value="">Choose a product…</option>${INV_CATEGORIES.map((c) => {
            const items = list.filter((p) => p.category === c.key).sort((a, b) => a.name.localeCompare(b.name, "en-AU"));
            return items.length ? `<optgroup label="${esc(c.label)}">${items.map((p) =>
              `<option value="${esc(p.id)}"${p.id === guess ? " selected" : ""}>${esc(p.name)}</option>`).join("")}</optgroup>` : "";
          }).join("")}</select>
          ${guess ? '<small class="fe-note">The closest name is chosen. Check it\'s right.</small>' : ""}</label>
        <p class="lh-error" role="alert" hidden></p>
        <div class="lh-actions">
          <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
          <button type="submit" class="lh-btn is-primary">Next</button>
        </div>
      </form>`);
    const form = dlg.querySelector("form");
    const err = dlg.querySelector(".lh-error");
    dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => dlg.close());
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const p = list.find((x) => x.id === form.elements.pid.value);
      if (!p) { err.textContent = "Choose the product."; err.hidden = false; return; }
      dlg.close();
      linkItem(r, i, p).catch((ex) => { console.error("Request item not linked:", ex); showToast(errText(ex, "Couldn't link it. Try again.")); });
    });
  }

  /* ---------- Make a purchase order from requests: step by step ---------- */
  // 1 What to order (only these requests, the same product added together, with other requests for the same supplier
  // offered) · 2 Who from (skipped when there's nothing to choose) · 3 Check the amounts and create the draft(s).
  function poWizard(reqIds) {
    const chosen = new Set(reqIds);
    const lines = new Map();
    st.requests.filter((r) => r.status === "open" && !awaitingApproval(r)).forEach((r) => jtPlan(r).forEach((x) => {
      if (x.state === "done" || itemOnPo(r.id, x.i, st.pos)) return;
      const key = `${x.p ? x.p.id : `free:${x.it.name.toLowerCase()}`}|${r.loc}`;
      const l = lines.get(key) || { key, p: x.p, name: x.p ? x.p.name : x.it.name, loc: r.loc,
        unit: x.p ? x.p.stockUnit : x.it.unit, sources: [], sid: x.p ? x.p.supplierId || "" : x.it.supplierId || "", qty: null };
      l.sources.push({ r: r.id, i: x.i, who: r.requestedBy || "Someone", need: x.need, urgent: r.urgency === "urgent", on: chosen.has(r.id) });
      lines.set(key, l);
    }));
    const all = [...lines.values()];
    if (!all.some((l) => l.sources.some((s) => s.on))) {
      showToast("Everything on this is already on a purchase order, or filled from JT storage.");
      return;
    }

    const picked = (l) => l.sources.filter((s) => s.on);
    const need = (l) => picked(l).reduce((a, s) => a + s.need, 0);
    const supName = (id) => (supplierOf(id) || {}).name || "No supplier yet";
    const options = (l) => {
      const o = l.p ? productSuppliers(l.p).map((t) => t.supplierId).filter((id) => supplierOf(id)) : [];
      return o.length ? o : st.suppliers.filter((s) => s.active).map((s) => s.id);
    };
    const terms = (l) => (l.p ? supplierTerms(l.p, l.sid) : null);
    const pack = (l) => (l.p ? Math.max(1, (terms(l) && terms(l).packSize) || l.p.packSize || 1) : 1);
    const orderUnit = (l) => (l.p ? (terms(l) && terms(l).orderUnit) || l.p.orderUnit : l.unit);
    const qtyOf = (l) => (l.qty !== null ? l.qty : l.p ? Math.max(1, Math.ceil(need(l) / pack(l))) : Math.max(1, need(l)));
    const onList = () => all.filter((l) => picked(l).length);
    const groups = () => {
      const m = new Map();
      onList().forEach((l) => { if (l.sid) m.set(l.sid, [...(m.get(l.sid) || []), l]); });
      return m;
    };
    const needsChoice = () => onList().some((l) => !l.sid || !supplierOf(l.sid) || options(l).length > 1);
    const first = st.requests.find((r) => r.id === reqIds[0]);
    const title = reqIds.length === 1 && first ? `Purchase order for ${reqNumber(first)}` : `Purchase order for ${reqIds.length} requests`;
    const w = { step: 1, err: "", busy: false, done: null, failed: [] };

    const dlg = openDialog("inv-dlg pow-dlg", '<div class="lh-form" data-role="pw"></div>');
    const box = dlg.querySelector('[data-role="pw"]');
    dlg.addEventListener("cancel", (e) => { if (w.busy) e.preventDefault(); });

    const stepper = () => `<ol class="pow-steps">${["What to order", "Who from", "Check and create"].map((t, i) => {
      const n = i + 1;
      const skipped = n === 2 && w.step === 3 && !needsChoice();
      return `<li class="${n === w.step ? "is-on" : n < w.step ? "is-done" : ""}"><b>${n < w.step ? "✓" : n}</b><span>${
        skipped ? "Usual supplier" : t}</span></li>`;
    }).join("")}</ol>`;

    const itemHtml = (l) => `<div class="pow-item">
      <div class="pow-main"><strong>${esc(l.name)}</strong>${picked(l).some((s) => s.urgent) ? ' <span class="inv-flag is-bad">Urgent</span>' : ""}
        <small>${esc(plural(need(l), l.unit))} needed${l.loc === "jt" ? " · for JT storage" : ""}</small>
        <div class="pow-who">${l.sources.map((s, k) => `<button type="button" class="pow-chip${s.on ? " is-on" : ""}" data-pw-src="${esc(l.key)}" data-k="${k}"
          aria-pressed="${s.on}">${s.on ? "✓" : "+"} ${esc(s.who)} · ${s.need}</button>`).join("")}</div>
        ${l.p && l.loc === "shelf" && l.p.stock.jt > 0
          ? `<small class="pow-note">JT storage has ${l.p.stock.jt}. You could fill it from JT storage instead of ordering.</small>` : ""}
      </div>
      <button type="button" class="lh-btn is-quiet" data-pw-rm="${esc(l.key)}">Remove</button></div>`;
    const offerHtml = (l) => `<div class="pow-item is-sug">
      <div class="pow-main"><strong>${esc(l.name)}</strong>
        <small>${esc(plural(l.sources.reduce((a, s) => a + s.need, 0), l.unit))} · ${esc(l.sources.map((s) => s.who).join(", "))}</small></div>
      <button type="button" class="lh-btn" data-pw-add="${esc(l.key)}">+ Add</button></div>`;

    function step1() {
      const list = onList();
      const sids = new Set(list.map((l) => l.sid).filter(Boolean));
      const left = all.filter((l) => !picked(l).length && l.sources.some((s) => chosen.has(s.r)));
      const same = all.filter((l) => !picked(l).length && !left.includes(l) && l.sid && sids.has(l.sid));
      return `<p class="pow-lead">This goes on the order. Tap a name to add or leave out their part, or remove an item you don't need to order now.</p>
        <div class="pow-list">${list.map(itemHtml).join("") || '<p class="tb-none">Nothing on the order yet. Add something below.</p>'}</div>
        ${left.length ? `<div class="pow-sec"><h4>Left out</h4><div class="pow-list">${left.map(offerHtml).join("")}</div></div>` : ""}
        ${same.length ? `<div class="pow-sec"><h4>Also waiting from ${esc([...new Set(same.map((l) => supName(l.sid)))].join(", "))}</h4>
          <p class="muted">Other requests for the same supplier. Add them so it all goes on one order.</p>
          <div class="pow-list">${same.map(offerHtml).join("")}</div></div>` : ""}`;
    }

    function step2() {
      const g = groups();
      return `<p class="pow-lead">Who each item is ordered from. The usual supplier is already picked.</p>
        <div class="pow-list">${onList().map((l) => {
          const opts = options(l);
          return `<div class="pow-item"><div class="pow-main"><strong>${esc(l.name)}</strong><small>${esc(plural(need(l), l.unit))} needed</small></div>
            <select class="fb-select pow-sup" data-pw-sup="${esc(l.key)}" aria-label="${esc(`Order ${l.name} from`)}">
              ${l.sid && opts.includes(l.sid) ? "" : '<option value="">Choose a supplier…</option>'}
              ${opts.map((id) => {
                const t = l.p ? supplierTerms(l.p, id) : null;
                return `<option value="${esc(id)}"${id === l.sid ? " selected" : ""}>${esc(supName(id))}${
                  t && t.cost !== null && t.cost !== undefined ? ` · ${money(t.cost)}/${t.orderUnit}` : ""}${t && t.main ? " (usual)" : ""}</option>`;
              }).join("")}
            </select></div>`;
        }).join("")}</div>
        ${g.size ? `<p class="inv-hint">This makes ${g.size === 1 ? "1 purchase order" : `${g.size} purchase orders`}: ${
          esc([...g].map(([id, ls]) => `${supName(id)} (${plural(ls.length, "item")})`).join(", "))}.</p>` : ""}`;
    }

    function step3() {
      return `<p class="pow-lead">Check the amounts. It's saved as a draft, so you can still change it before it's sent.</p>
        ${[...groups()].map(([id, ls]) => {
          const s = supplierOf(id) || {};
          let total = 0, missing = false;
          ls.forEach((l) => {
            const t = terms(l);
            const c = t && t.cost !== null && t.cost !== undefined ? t.cost : l.p ? l.p.cost : null;
            if (c === null || c === undefined) missing = true; else total += c * qtyOf(l);
          });
          return `<section class="pow-card">
            <div class="pow-card-h"><strong>${esc(supName(id))}</strong><small>${esc(s.email || "No order email yet: add one in Suppliers")}</small></div>
            ${ls.map((l) => `<div class="pow-row">
              <span class="pow-main"><strong>${esc(l.name)}</strong>
                <small>${esc(plural(need(l), l.unit))} needed${l.p && pack(l) > 1
                  ? ` · ${esc(orderUnit(l))} of ${pack(l)} → ${esc(plural(qtyOf(l) * pack(l), l.unit))}` : ""}</small></span>
              <label class="pow-qty"><input class="fe-input inv-num" type="number" min="1" step="1" inputmode="numeric" data-pw-qty="${esc(l.key)}"
                value="${qtyOf(l)}" aria-label="${esc(`${l.name}: how many`)}" /><span>${esc(unitPlural(orderUnit(l)))}</span></label></div>`).join("")}
            ${total ? `<div class="pow-total">About ${money(total)} before GST${missing ? " (some prices missing)" : ""}</div>` : ""}
          </section>`;
        }).join("")}`;
    }

    function draw() {
      if (w.done) {
        box.innerHTML = `<div class="lh-dialog-head"><h3>Draft orders created</h3>
            <p>Open each one, check it, and send it to the supplier.</p></div>
          <div class="pow-done">${w.done.map((d) => `<div class="pow-item"><div class="pow-main"><strong>${esc(d.name)}</strong>
            <small>${esc(plural(d.lines, "item"))}</small></div>
            <a class="lh-btn is-primary" href="#/inventory/po/${encodeURIComponent(d.id)}" data-pw="go">Open and send</a></div>`).join("")}</div>
          ${w.failed.length ? `<p class="lh-error" role="alert">Couldn't create: ${esc(w.failed.join(", "))}. Try those again.</p>` : ""}
          <div class="lh-actions"><button type="button" class="lh-btn is-quiet" data-pw="close">Close</button></div>`;
        return;
      }
      const g = groups();
      box.innerHTML = `<div class="lh-dialog-head"><h3>${esc(title)}</h3></div>
        ${stepper()}
        ${w.step === 1 ? step1() : w.step === 2 ? step2() : step3()}
        ${w.err ? `<p class="lh-error" role="alert">${esc(w.err)}</p>` : ""}
        <div class="lh-actions">
          ${w.step === 1 ? '<button type="button" class="lh-btn is-quiet" data-pw="close">Cancel</button>'
            : `<button type="button" class="lh-btn is-quiet" data-pw="back"${w.busy ? " disabled" : ""}>← Back</button>`}
          ${w.step < 3 ? '<button type="button" class="lh-btn is-primary" data-pw="next">Next →</button>'
            : `<button type="button" class="lh-btn is-primary" data-pw="create"${w.busy ? " disabled" : ""}>${
              w.busy ? "Creating…" : g.size > 1 ? `Create ${g.size} draft orders` : "Create draft order"}</button>`}
        </div>`;
    }

    async function create() {
      const g = groups();
      if (!g.size) return;
      w.busy = true; w.err = ""; draw();
      const made = [];
      w.failed = [];
      for (const [sid, ls] of g) {
        const s = supplierOf(sid);
        try {
          const poLines = ls.map((l) => {
            const sources = picked(l).map((x) => ({ r: x.r, i: x.i }));
            return l.p ? lineFromProduct(l.p, qtyOf(l), l.loc, sources, sid)
              : cleanPoLine({ name: l.name, qty: qtyOf(l), orderUnit: l.unit, loc: l.loc, sources });
          });
          const id = await createPo({ supplier: s, lines: poLines }, staff);
          made.push({ id, name: s.name, lines: poLines.length });
        } catch (ex) {
          console.error("Create PO failed:", ex);
          w.failed.push(s ? s.name : "a supplier");
        }
      }
      w.busy = false;
      st.reqSel.clear();
      if (made.length === 1 && !w.failed.length) {
        dlg.close();
        showToast("Draft purchase order created. Check it, then send it to the supplier.");
        location.hash = `#/inventory/po/${encodeURIComponent(made[0].id)}`;
        return;
      }
      if (!made.length) { w.err = `Couldn't create the order${w.failed.length > 1 ? "s" : ""}. Try again.`; draw(); return; }
      w.done = made;
      draw();
      load();
    }

    box.addEventListener("click", (e) => {
      const b = e.target.closest("button, a");
      if (!b || w.busy) return;
      const find = (k) => all.find((l) => l.key === k);
      w.err = "";
      if (b.dataset.pwSrc) { const l = find(b.dataset.pwSrc); const s = l && l.sources[Number(b.dataset.k)]; if (s) { s.on = !s.on; l.qty = null; } draw(); return; }
      if (b.dataset.pwRm) { const l = find(b.dataset.pwRm); if (l) { l.sources.forEach((s) => { s.on = false; }); l.qty = null; } draw(); return; }
      if (b.dataset.pwAdd) { const l = find(b.dataset.pwAdd); if (l) { l.sources.forEach((s) => { s.on = true; }); l.qty = null; } draw(); return; }
      const act = b.dataset.pw;
      if (act === "close") { dlg.close(); return; }
      if (act === "go") { dlg.close(); return; }   // the link opens the order
      if (act === "back") { w.step = w.step === 3 && !needsChoice() ? 1 : w.step - 1; draw(); return; }
      if (act === "next") {
        if (!onList().length) { w.err = "Add at least one item to the order."; draw(); return; }
        if (w.step === 2 && onList().some((l) => !l.sid || !supplierOf(l.sid))) { w.err = "Choose a supplier for each item."; draw(); return; }
        w.step = w.step === 1 && !needsChoice() ? 3 : w.step + 1;
        draw();
        return;
      }
      if (act === "create") create();
    });
    box.addEventListener("change", (e) => {
      const t = e.target;
      const l = all.find((x) => x.key === (t.dataset.pwSup || t.dataset.pwQty));
      if (!l) return;
      if (t.dataset.pwSup !== undefined) { l.sid = t.value; l.qty = null; }
      else l.qty = Math.max(1, parseInt(t.value, 10) || 1);
      draw();
    });
    draw();
  }

  // Ticks, the "Select all" box and the bulk button
  function syncReqSel() {
    const boxes = [...body.querySelectorAll("[data-rqpick]")];
    boxes.forEach((cb) => {
      cb.checked = st.reqSel.has(cb.dataset.rqpick);
      cb.closest(".rq2-row").classList.toggle("is-picked", cb.checked);
    });
    const n = boxes.filter((cb) => cb.checked).length;
    const all = body.querySelector("[data-rqall]");
    if (all) { all.checked = n > 0 && n === boxes.length; all.indeterminate = n > 0 && n < boxes.length; }
    const lbl = body.querySelector('[data-role="rqselcount"]');
    if (lbl) lbl.textContent = n ? `${n} selected` : "Select all";
    const btn = body.querySelector('[data-act="rq-bulk"]');
    if (btn) { btn.hidden = !n; btn.textContent = `Mark ${n} as ordered`; }

  }

  function toggleReq(id) {
    if (st.reqOpen.has(id)) st.reqOpen.delete(id); else st.reqOpen.add(id);
    renderRequests();
    const head = body.querySelector(`[data-rqtoggle="${CSS.escape(id)}"]`);
    if (head) head.focus();
  }

  // Several requests ordered together (e.g. one supplier order covers them)
  function bulkOrdered() {
    const list = st.requests.filter((r) => st.reqSel.has(r.id) && r.status === "open" && !awaitingApproval(r));
    if (!list.length) return;
    const many = list.length === 1 ? "1 request" : `${list.length} requests`;
    const dlg = openDialog("inv-dlg", `
      <form class="lh-form" novalidate>
        <div class="lh-dialog-head"><h3>Mark ${many} as ordered</h3>
          <p>${esc(list.map(reqNumber).join(", "))}. Everyone who asked is emailed that it's been ordered.</p></div>
        <label class="lh-field"><span class="lh-label">Note (optional)</span>
          <textarea name="note" rows="3" maxlength="1000" placeholder="e.g. Ordered from Merz by phone, arriving Friday"></textarea></label>
        <p class="lh-error" role="alert" hidden></p>
        <div class="lh-actions">
          <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
          <button type="submit" class="lh-btn is-primary">Mark as ordered</button>
        </div>
      </form>`);
    const form = dlg.querySelector("form");
    let busy = false;
    dlg.addEventListener("cancel", (e) => { if (busy) e.preventDefault(); });
    dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => { if (!busy) dlg.close(); });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      busy = true;
      const btn = form.querySelector('[type="submit"]');
      btn.disabled = true;
      const note = form.elements.note.value.trim();
      const failed = [];
      let done = 0;
      for (const r of list) {
        try {
          await setRequestStatus(r.id, "ordered", note, staff);
          callApi({ action: "inventory", op: "notifyUpdate", requestId: r.id }).catch((ex) => console.warn("Update email failed:", ex));
        } catch (ex) { console.error("Request not marked:", r.id, ex); failed.push(reqNumber(r)); }
        btn.textContent = `Saving ${++done} of ${list.length}…`;
      }
      busy = false;
      dlg.close();
      showToast(failed.length ? `Marked ${list.length - failed.length}. Couldn't save: ${failed.join(", ")}. Try those again.`
        : `${many} marked as ordered`);
      st.reqSel.clear();
      load();
    });
    form.elements.note.focus();
  }
  // Open items not on a purchase order yet, added up per product + storage, then placed under the supplier
  // they'll be ordered from: the one chosen here, otherwise the main supplier. Quantities are in that supplier's units.
  function openItemsBySupplier(rows) {
    const lines = new Map();
    rows.forEach((r) => r.items.forEach((it, i) => {
      if (itemOnPo(r.id, i, st.pos)) return;
      const p = st.products.find((x) => x.id === it.productId) || null;
      const need = p ? stockNeed(it, p) - filledOf(r, i) : it.qty;   // less anything already filled from JT storage
      if (p && need <= 0) return;
      const key = `${it.productId || it.name.toLowerCase()}|${r.loc}`;
      const line = lines.get(key) || { key, p, name: it.name, rawUnit: it.unit, rawQty: 0, stockQty: 0, loc: r.loc,
        reqs: [], urgent: false, sources: [], fallbackSid: it.supplierId || "" };
      if (p) line.stockQty += need;
      else line.rawQty += it.qty;
      line.reqs.push(reqNumber(r));
      line.urgent = line.urgent || r.urgency === "urgent";
      line.sources.push({ r: r.id, i });
      lines.set(key, line);
    }));
    const groups = new Map();
    lines.forEach((l) => {
      const options = l.p ? productSuppliers(l.p) : [];
      const chosen = st.lineSup[l.key];
      const sid = options.some((o) => o.supplierId === chosen) ? chosen : (l.p && l.p.supplierId) || l.fallbackSid || "";
      const t = l.p ? supplierTerms(l.p, sid) : null;
      const pack = Math.max(1, (t && t.packSize) || (l.p && l.p.packSize) || 1);
      const out = { ...l, sid, options,
        qty: l.p ? Math.max(1, Math.ceil(l.stockQty / pack)) : l.rawQty,
        unit: l.p ? (t && t.orderUnit) || l.p.orderUnit : l.rawUnit };
      if (!groups.has(sid)) groups.set(sid, []);
      groups.get(sid).push(out);
    });
    return groups;
  }

  function bySupplierHtml(rows) {
    const groups = openItemsBySupplier(rows);
    if (!groups.size) return '<div class="tm-empty">Everything requested is already on a purchase order.</div>';
    const order = [...groups.keys()].sort((a, b) => !a ? 1 : !b ? -1
      : ((supplierOf(a) || {}).name || "").localeCompare((supplierOf(b) || {}).name || "", "en-AU"));
    const fromCell = (l) => (l.options.length > 1
      ? `<select class="fb-select rq-from" data-linesup="${esc(l.key)}" aria-label="Order from">${l.options.map((o) =>
          `<option value="${esc(o.supplierId)}"${o.supplierId === l.sid ? " selected" : ""}>${esc((supplierOf(o.supplierId) || {}).name || "Unknown supplier")}${
            o.cost !== null ? ` · ${money(o.cost)}/${o.orderUnit}` : ""}${o.main ? " (main)" : ""}</option>`).join("")}</select>`
      : '<small class="muted">Only supplier</small>');
    return order.map((sid) => {
      const s = supplierOf(sid);
      const lines = groups.get(sid);
      return `
        <section class="rq-sup">
          <div class="rq-sup-top">
            <div class="rq-sup-head"><strong>${esc(s ? s.name : "No supplier set")}</strong>
              <small>${esc(s ? [s.contactName, s.email, s.phone].filter(Boolean).join(" · ") : "New items, or products without a supplier")}</small></div>
            ${canMove ? `<button type="button" class="lh-btn is-primary" data-mkpo="${esc(sid)}">${sid ? "Create purchase order" : "Create purchase order…"}</button>` : ""}
          </div>
          <table class="inv-table"><thead><tr><th>Product</th><th>Quantity</th><th>For</th><th>Order from</th><th>Requests</th></tr></thead><tbody>${lines.map((l) => `
            <tr><td>${esc(l.name)}${l.urgent ? ' <span class="inv-flag is-bad">Urgent</span>' : ""}</td><td>${esc(plural(l.qty, l.unit))}</td>
              <td>${esc(locLabel(l.loc))}</td><td>${fromCell(l)}</td><td>${esc([...new Set(l.reqs)].join(", "))}</td></tr>`).join("")}</tbody></table>
        </section>`;
    }).join("");
  }

  /* ---------- Purchase orders ---------- */
  const PO_PERIODS = [["all", "Any time"], ["7", "Last 7 days"], ["30", "Last 30 days"], ["month", "This month"], ["last", "Last month"]];
  // The order dates a period covers ("" = no limit)
  function poRange(k) {
    const now = new Date();
    if (k === "7" || k === "30") return [dayKey(new Date(Date.now() - (Number(k) - 1) * 864e5)), ""];
    if (k === "month") return [dayKey(new Date(now.getFullYear(), now.getMonth(), 1)), ""];
    if (k === "last") return [dayKey(new Date(now.getFullYear(), now.getMonth() - 1, 1)), dayKey(new Date(now.getFullYear(), now.getMonth(), 0))];
    return ["", ""];
  }
  const poWords = () => st.poq.trim().toLowerCase().split(/\s+/).filter(Boolean);
  // Everything a search can find an order by
  const poText = (po) => [po.number, po.supplier.name, po.createdBy, po.sentBy, po.internalNote,
    ...po.requestIds.map((id) => reqNumber({ id })), ...po.lines.map((l) => `${l.name} ${l.supplierCode}`)].join(" ").toLowerCase();
  // The search, supplier and period (not the status)
  function poMatch(po, words) {
    const [from, to] = poRange(st.poper);
    return (!st.posup || po.supplierId === st.posup)
      && (!from || (po.orderDate || "") >= from) && (!to || (po.orderDate || "") <= to)
      && (!words.length || words.every((w) => poText(po).includes(w)));
  }
  // Text with the searched words highlighted
  function markText(t, words) {
    const s = String(t ?? "");
    if (!words.length) return esc(s);
    const re = new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "gi");
    let out = "", at = 0;
    s.replace(re, (m, i) => { out += `${esc(s.slice(at, i))}<mark>${esc(m)}</mark>`; at = i + m.length; return m; });
    return out + esc(s.slice(at));
  }
  const poDocketSet = () => new Set((st.dockets || []).map((d) => d.poId).filter(Boolean));

  function renderOrders() {
    // Orders with a docket linked but not yet received (loaded once, then the list is drawn again)
    if (st.dockets === null) {
      st.dockets = [];
      listWaitingDockets()
        .then((list) => { st.dockets = list; if (root.isConnected && tab === "orders") drawPoList(); })
        .catch((err) => console.warn("Scanned dockets not loaded:", err));
    }
    const sups = st.suppliers.filter((s) => st.pos.some((po) => po.supplierId === s.id));
    body.innerHTML = `
      <div class="inv-tools">
        <div data-role="poseg"></div>
        <span class="inv-spacer"></span>
        ${canMove ? '<button type="button" class="btn-primary" data-act="new-po">+ New purchase order</button>' : ""}
      </div>
      <div class="po-find">
        <label class="ib-search po-find-q">${SEARCH}<input type="search" data-f="poq" value="${esc(st.poq)}"
          placeholder="Search PO number, supplier, product or code" aria-label="Search purchase orders" autocomplete="off" /></label>
        <select class="fb-select" data-f="posup" aria-label="Supplier"><option value="">All suppliers</option>${sups.map((s) =>
          `<option value="${esc(s.id)}"${s.id === st.posup ? " selected" : ""}>${esc(s.name)}</option>`).join("")}</select>
        <select class="fb-select" data-f="poper" aria-label="Ordered">${PO_PERIODS.map(([v, l]) =>
          `<option value="${v}"${v === st.poper ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>
        <span class="muted po-find-n" data-role="pocount"></span>
        <button type="button" class="rc-link" data-act="po-clear" hidden>Clear</button>
      </div>
      <div data-role="polist"></div>`;
    drawPoList();
  }

  function drawPoList() {
    const box = body.querySelector('[data-role="polist"]');
    if (!box) return;
    hidePoPeek();
    const words = poWords();
    const dk = poDocketSet();
    const base = st.pos.filter((po) => poMatch(po, words));
    const f = st.poFilter;
    const rows = base.filter((po) => f === "all" || po.status === f);

    // The status pills, counted with the search and filters
    const n = (s) => base.filter((p) => p.status === s).length;
    const segBox = body.querySelector('[data-role="poseg"]');
    if (segBox) {
      segBox.innerHTML = seg("po-f", [["sent", "Waiting for delivery", n("sent")], ["part", "Partially received", n("part")],
        ["received", "Received", n("received")], ["cancelled", "Cancelled", n("cancelled")], ["all", "All", base.length],
        ["draft", "Drafts", n("draft")]], f).replace(/name="po-f"/g, 'name="po-f" data-f="poFilter"');
    }
    const filtered = !!(words.length || st.posup || st.poper !== "all");
    const cnt = body.querySelector('[data-role="pocount"]');
    if (cnt) cnt.textContent = filtered ? `Showing ${rows.length} of ${st.pos.filter((po) => f === "all" || po.status === f).length}` : "";
    const clr = body.querySelector('[data-act="po-clear"]');
    if (clr) clr.hidden = !filtered;

    // Under each order: its first items (the ones that match the search, when searching for a product)
    const itemsLine = (po) => {
      const hit = words.length ? po.lines.filter((l) => words.some((w) => `${l.name} ${l.supplierCode}`.toLowerCase().includes(w))) : [];
      const list = hit.length ? hit : po.lines;
      if (!list.length) return "";
      return `<span class="po-items">${hit.length ? "<em>Has</em>" : ""}${list.slice(0, 3).map((l) =>
        `${markText(l.name, words)} <b>× ${l.qty}</b>`).join(" · ")}${list.length > 3 ? ` <b>+${list.length - 3} more</b>` : ""}</span>`;
    };

    box.innerHTML = rows.length ? `<div class="po-list">${rows.map((po) => {
      const arrived = po.lines.reduce((a, l) => a + Math.min(l.received, l.qty), 0);
      const ordered = po.lines.reduce((a, l) => a + l.qty, 0);
      const bits = [
        `Ordered ${niceDate(po.orderDate)}`,
        po.historical ? `received ${niceDate(po.receivedDate)} (before the portal)`
          : po.sentDate ? `sent ${niceDate(po.sentDate)}`
          : po.sentAt ? `sent ${when(po.sentAt)}` : "",
        po.status === "part" ? `${arrived} of ${ordered} arrived` : `${po.lines.length} item${po.lines.length === 1 ? "" : "s"}`,
        po.requestIds.length && `${po.requestIds.length} request${po.requestIds.length === 1 ? "" : "s"}`,
        po.createdBy && `by ${po.createdBy}`,
      ].filter(Boolean);
      const linked = dk.has(po.id) && ["sent", "part"].includes(po.status);
      return `<a class="po-row" href="#/inventory/po/${encodeURIComponent(po.id)}" data-poid="${esc(po.id)}">
        <span class="inv-name"><strong>${markText(`${po.number} · ${po.supplier.name}`, words)}</strong>
          <small>${esc(bits.join(" · "))}</small>${itemsLine(po)}</span>
        <span class="rq-status is-${linked ? "dk" : po.status}">${esc(deliveryStatus(po, dk.has(po.id)))}</span>
        </a>`;
    }).join("")}</div>`
      : `<div class="tm-empty">${filtered
        ? 'No purchase orders match.<div class="tm-empty-act"><button type="button" class="ff-btn" data-act="po-clear">Clear search and filters</button></div>'
        : f === "draft" ? "No drafts. Create one from Requests → By supplier, or with + New purchase order." : "Nothing here."}</div>`;
  }

  // Hovering an order (screens with a mouse): a card with every item, next to the pointer
  let poPeekEl = null, poPeekTimer = null;
  function hidePoPeek() {
    clearTimeout(poPeekTimer);
    if (poPeekEl) { poPeekEl.remove(); poPeekEl = null; }
  }
  function poPeekHtml(po, linked) {
    const t = poTotals(po);
    const got = (l) => Math.min(l.received, l.qty);
    const showGot = !["draft", "cancelled"].includes(po.status);
    const MAX = 12;
    const foot = [
      t.subtotal ? `<span>Total <b>${esc(money(t.total))}</b>${t.missing ? " (some prices missing)" : ""}</span>` : "",
      po.expectedDate ? `<span>Needed by <b>${esc(niceDate(po.expectedDate))}</b></span>` : "",
      (po.extras || []).length ? `<span>${po.extras.length} extra item${po.extras.length === 1 ? "" : "s"} received</span>` : "",
      po.internalNote ? `<span>Note: ${esc(po.internalNote.length > 90 ? `${po.internalNote.slice(0, 90)}…` : po.internalNote)}</span>` : "",
    ].filter(Boolean);
    return `<div class="po-peek-h"><div><strong>${esc(po.number)}</strong><small>${esc(po.supplier.name || "No supplier")}</small></div>
        <span class="rq-status is-${linked && ["sent", "part"].includes(po.status) ? "dk" : po.status}">${esc(deliveryStatus(po, linked))}</span></div>
      ${po.lines.length ? `<table class="po-peek-t"><thead><tr><th>Item</th><th>Qty</th><th>For</th>${showGot ? "<th>Arrived</th>" : ""}</tr></thead><tbody>
        ${po.lines.slice(0, MAX).map((l) => `<tr>
          <td><span class="po-peek-name">${esc(l.name || "Unnamed item")}</span>${l.supplierCode ? `<small>Code ${esc(l.supplierCode)}</small>` : ""}</td>
          <td>${esc(plural(l.qty, l.orderUnit))}${l.packSize > 1 ? `<small>${esc(plural(l.qty * l.packSize, l.stockUnit))}</small>` : ""}</td>
          <td>${esc(locLabel(l.loc))}</td>
          ${showGot ? `<td><span class="po-peek-bar${got(l) >= l.qty ? " is-done" : ""}"><i style="width:${Math.round((got(l) / Math.max(1, l.qty)) * 100)}%"></i></span>
            <small>${got(l)} of ${l.qty}</small></td>` : ""}</tr>`).join("")}
        </tbody></table>` : '<p class="po-peek-more">No items yet.</p>'}
      ${po.lines.length > MAX ? `<p class="po-peek-more">+${po.lines.length - MAX} more item${po.lines.length - MAX === 1 ? "" : "s"}. Open the order to see them all.</p>` : ""}
      ${foot.length ? `<div class="po-peek-f">${foot.join("")}</div>` : ""}`;
  }
  function showPoPeek(row, mouseX) {
    const po = st.pos.find((p) => p.id === row.dataset.poid);
    if (!po || !row.isConnected) return;
    hidePoPeek();
    const el = document.createElement("div");
    el.className = "po-peek";
    el.setAttribute("role", "tooltip");
    el.innerHTML = poPeekHtml(po, poDocketSet().has(po.id));
    document.body.appendChild(el);
    const r = row.getBoundingClientRect();
    const w = el.offsetWidth, h = el.offsetHeight;
    const below = r.bottom + 8, above = r.top - h - 8;
    el.style.left = `${Math.max(12, Math.min(mouseX - 40, window.innerWidth - w - 12))}px`;
    el.style.top = `${below + h <= window.innerHeight - 8 ? below : above >= 8 ? above : Math.max(8, window.innerHeight - h - 8)}px`;
    poPeekEl = el;
    requestAnimationFrame(() => el.classList.add("is-on"));
  }
  
  function pickSupplier({ title, withLow = false }) {
    return new Promise((resolve) => {
      const act = st.suppliers.filter((s) => s.active);
      if (!act.length) { showToast("Add a supplier first, in the Suppliers tab."); resolve(null); return; }
      let out = null;
      const dlg = openDialog("inv-dlg", `
        <form class="lh-form" novalidate>
          <div class="lh-dialog-head"><h3>${esc(title)}</h3><p>A draft is created. You can change everything before it's sent.</p></div>
          <label class="lh-field"><span class="lh-label">Supplier</span><select class="fb-select" name="sid">${act.map((s) =>
            `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("")}</select></label>
          ${withLow ? '<label class="fe-check"><input type="checkbox" name="low" checked /> Start with this supplier\'s low stock</label>' : ""}
          <div class="lh-actions">
            <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
            <button type="submit" class="lh-btn is-primary">Create draft</button>
          </div>
        </form>`);
      const form = dlg.querySelector("form");
      dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => dlg.close());
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        out = { id: form.elements.sid.value, low: withLow && form.elements.low.checked };
        dlg.close();
      });
      dlg.addEventListener("close", () => resolve(out));
    });
  }

  async function startPo(supplierId, lines) {
    const s = st.suppliers.find((x) => x.id === supplierId);
    if (!s) return;
    try {
      const id = await createPo({ supplier: s, lines }, staff);
      showToast("Draft purchase order created");
      location.hash = `#/inventory/po/${encodeURIComponent(id)}`;
    } catch (err) {
      console.error("Create PO failed:", err);
      showToast(errText(err, "Couldn't create the purchase order. Try again."));
    }
  }

  async function makePoFrom(sid) {
    let supplierId = sid;
    if (!supplierId) {
      const pick = await pickSupplier({ title: "Which supplier is this order for?" });
      if (!pick) return;
      supplierId = pick.id;
    }
    const g = openItemsBySupplier(st.requests.filter((r) => r.status === "open" && !awaitingApproval(r))).get(sid);
    if (!g) return;
    const lines = g.map((l) => (l.p
      ? lineFromProduct(l.p, l.qty, l.loc, l.sources, supplierId)
      : cleanPoLine({ name: l.name, qty: l.qty, orderUnit: l.unit, loc: l.loc, sources: l.sources })));
    startPo(supplierId, lines);
  }

  async function newPo() {
    const pick = await pickSupplier({ title: "New purchase order", withLow: true });
    if (!pick) return;
    const lines = [];
    if (pick.low) {
      st.products.filter((p) => p.active && suppliesProduct(p, pick.id)).forEach((p) => LOCATIONS.forEach((l) => {
        if (lowAt(p, l.key)) lines.push(lineFromProduct(p, suggestOrderFor(p, l.key, pick.id), l.key, [], pick.id));
      }));
    }
    startPo(pick.id, lines);
  }

    // Sends an open request to whoever the "New order requests" rule says now
  async function emailRequestAgain(r) {
    const btn = body.querySelector(`[data-req="email"][data-id="${CSS.escape(r.id)}"]`);
    if (btn) { btn.disabled = true; btn.textContent = "Sending…"; }
    try {
      const res = await callApi({ action: "inventory", op: "resendRequest", requestId: r.id });
      showToast(res.approved ? `${reqNumber(r)} was approved automatically (no approver is set) and sent to the ordering team.`
        : res.toApprover ? (res.sent ? `Sent to ${apName()} for approval` : `Couldn't email ${apName()}. They can approve it here in Requests.`)
        : res.reason === "NO_APPROVER" ? `${apName()} has no email on file. They can approve it here in Requests.`
        : res.sent ? `${reqNumber(r)} emailed to ${res.sent} ${res.sent === 1 ? "person" : "people"}`
        : res.queued ? "It's queued and goes out in the next few minutes."
        : res.reason === "RULE_OFF" ? "The “New order requests” email rule is turned off. Turn it on in Inventory → Notifications."
        : res.reason === "NOT_OPEN" ? "This request isn't open any more."
        : "Nobody matched the email rule (it may be set to urgent only, or the people on it have no email). Check Inventory → Notifications.");
    } catch (err) {
      console.error("Email again failed:", err);
      showToast(errText(err, "Couldn't send it. Try again."));
    }
    if (btn && btn.isConnected) { btn.disabled = false; btn.textContent = "Email it again"; }
  }
  
  async function handleReq(id, act) {
    const r = st.requests.find((x) => x.id === id);
    if (!r) return;
    if (act === "email") { emailRequestAgain(r); return; }
    if (act === "delete") { deleteReqDialog(r); return; }
    if (act === "cancel") {
      const ok = await confirmDialog({ title: `Cancel ${reqNumber(r)}?`, message: "It will show as cancelled.", confirmLabel: "Cancel request", tone: "warning" });
      if (!ok) return;
      try { await cancelRequest(id, staff); showToast("Request cancelled"); load(); }
      catch (err) { console.error(err); showToast(errText(err, "Couldn't cancel. Try again.")); }
      return;
    }
    if (awaitingApproval(r)) { showToast(`${reqNumber(r)} is waiting for ${apPoss()} approval.`); return; }
    const ordered = act === "ordered";
    const dlg = openDialog("inv-dlg", `
      <form class="lh-form" novalidate>
        <div class="lh-dialog-head"><h3>${ordered ? "Mark as ordered" : "Decline"}: ${esc(reqNumber(r))}</h3>
          <p>${esc(r.requestedBy || "The requester")} is emailed${ordered ? " that it's been ordered" : " with your reason"}.</p></div>
        <label class="lh-field"><span class="lh-label">${ordered ? "Note (optional)" : "Reason"}</span>
          <textarea name="note" rows="3" maxlength="1000" placeholder="${ordered ? "e.g. Ordered by phone, arriving Friday" : "e.g. We have enough in JT storage. Move some across."}"></textarea></label>
        <p class="lh-error" role="alert" hidden></p>
        <div class="lh-actions">
          <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
          <button type="submit" class="lh-btn is-primary">${ordered ? "Mark as ordered" : "Decline request"}</button>
        </div>
      </form>`);
    const form = dlg.querySelector("form");
    const err = dlg.querySelector(".lh-error");
    dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => dlg.close());
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const note = form.elements.note.value.trim();
      if (!ordered && !note) { err.textContent = "Give a reason, so they know what to do instead."; err.hidden = false; return; }
      const btn = form.querySelector('[type="submit"]');
      btn.disabled = true;
      try {
        await setRequestStatus(id, act, note, staff);
        callApi({ action: "inventory", op: "notifyUpdate", requestId: id }).catch((ex) => console.warn("Update email failed:", ex));
        dlg.close();
        showToast(ordered ? "Marked as ordered" : "Request declined");
        load();
      } catch (ex) {
        console.error("Request update failed:", ex);
        err.textContent = errText(ex, "Couldn't save. Try again.");
        err.hidden = false;
        btn.disabled = false;
      }
    });
    form.elements.note.focus();
  }
  // Ordering team or the approver: take a request off the lists, even once it's approved or ordered.
  // It's kept in the history, marked Deleted with the reason. Purchase orders aren't changed.
  function deleteReqDialog(r) {
    const pos = (r.poNumbers || []).filter(Boolean);
    const names = r.items.map((it) => it.name);
    const dlg = openDialog("inv-dlg", `
      <form class="lh-form" novalidate>
        <div class="lh-dialog-head"><h3>Delete ${esc(reqNumber(r))}?</h3>
          <p>${esc(plural(r.items.length, "item"))} for ${esc(r.requestedBy || "someone")}: ${esc(names.slice(0, 3).join(", "))}${names.length > 3 ? "…" : ""}.</p>
          <p>It comes off every list. It's kept in the history marked Deleted, with your reason, and
            ${esc(r.requestedBy || "the person who asked")} sees that under their requests.</p></div>
        ${pos.length ? `<p class="inv-hint is-warn">It's on ${esc(pos.join(", "))}. That purchase order isn't changed.
          If it shouldn't be ordered, change or cancel it in Purchase orders.</p>` : ""}
        <label class="lh-field"><span class="lh-label">Why</span>
          <select class="fb-select" name="why"><option value="">Choose why…</option>
            <option>Asked for twice</option><option>Not needed any more</option>
            <option>Ordered another way</option><option>Other</option></select></label>
        <label class="lh-field"><span class="lh-label">Note (needed for Other)</span>
          <input name="note" maxlength="250" placeholder="e.g. Jody sorted it with the rep" /></label>
        <p class="lh-error" role="alert" hidden></p>
        <div class="lh-actions">
          <button type="button" class="lh-btn is-quiet" data-act="cancel">Keep it</button>
          <button type="submit" class="lh-btn rq2-solid-danger">Delete request</button>
        </div>
      </form>`);
    const form = dlg.querySelector("form");
    const err = dlg.querySelector(".lh-error");
    let busy = false;
    dlg.addEventListener("cancel", (e) => { if (busy) e.preventDefault(); });
    dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => { if (!busy) dlg.close(); });
    form.addEventListener("input", () => { err.hidden = true; });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const why = form.elements.why.value;
      const note = form.elements.note.value.trim();
      if (!why) { err.textContent = "Choose why it's being deleted."; err.hidden = false; return; }
      if (why === "Other" && !note) { err.textContent = "Add a note saying why."; err.hidden = false; return; }
      busy = true;
      const btn = form.querySelector('[type="submit"]');
      btn.disabled = true;
      btn.textContent = "Deleting…";
      try {
        await deleteRequest(r.id, note ? `${why}: ${note}` : why, staff);
        busy = false;
        st.reqSel.delete(r.id);
        dlg.close();
        showToast(`${reqNumber(r)} deleted. Choose “Declined & cancelled” to see it again.`);
        load();
      } catch (ex) {
        console.error("Delete request failed:", ex);
        busy = false;
        err.textContent = errText(ex, "Couldn't delete it. Try again.");
        err.hidden = false;
        btn.disabled = false;
        btn.textContent = "Delete request";
      }
    });
  }
  async function reqSettings() {
    let staffList, cur;
    try { [staffList, cur] = await Promise.all([fetchStaffList(), getRequestSettings()]); }
    catch (err) { console.error(err); showToast("Couldn't load the email settings. Try again."); return; }
    const dlg = openDialog("inv-dlg", `
      <form class="lh-form" novalidate>
        <div class="lh-dialog-head"><h3>Order request emails</h3><p>Who gets an email when someone sends an order request.</p></div>
        <div class="tb-staff">${staffList.map((s) => `
          <label class="fe-check"><input type="checkbox" name="who" value="${esc(s.id)}"${cur.notifyIds.includes(s.id) ? " checked" : ""}${s.hasEmail ? "" : " disabled"} />
            ${esc(s.name)} <small class="muted">${esc(s.role || "")}${s.hasEmail ? "" : " · no email on file"}</small></label>`).join("")}</div>
        <label class="fe-check"><input type="checkbox" name="urgentOnly"${cur.urgentOnly ? " checked" : ""} /> Only email about urgent requests</label>
        <p class="lh-error" role="alert" hidden></p>
        <div class="lh-actions">
          <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
          <button type="submit" class="lh-btn is-primary">Save</button>
        </div>
      </form>`);
    const form = dlg.querySelector("form");
    dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => dlg.close());
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await saveRequestSettings({
          notifyIds: [...form.querySelectorAll('[name="who"]:checked')].map((x) => x.value),
          urgentOnly: form.elements.urgentOnly.checked,
        }, staff);
        dlg.close();
        showToast("Email settings saved");
      } catch (ex) {
        const err = dlg.querySelector(".lh-error");
        err.textContent = errText(ex, "Couldn't save. Try again.");
        err.hidden = false;
      }
    });
  }
  // The approver, in the portal: approve everything as asked, or cancel. Changes go through the review page.
  function approvalDialog(r, action) {
    const approve = action === "approve";
    const who = r.requestedBy || "The requester";
    const dlg = openDialog("inv-dlg", `
      <form class="lh-form" novalidate>
        <div class="lh-dialog-head"><h3>${approve ? "Approve" : "Cancel"} ${esc(reqNumber(r))}</h3>
          <p>${approve ? `Everything goes to the ordering team, and ${esc(who)} is emailed.`
            : `Nothing is ordered. ${esc(who)} is emailed, with your reason if you give one.`}</p></div>
        <label class="lh-field"><span class="lh-label">${approve ? "Note (optional)" : "Why? (optional)"}</span>
          <textarea name="note" rows="3" maxlength="1000" placeholder="${approve ? "e.g. Order the larger box this time" : "e.g. We have enough until next month"}"></textarea></label>
        <p class="lh-error" role="alert" hidden></p>
        <div class="lh-actions">
          <button type="button" class="lh-btn is-quiet" data-act="cancel">Go back</button>
          <button type="submit" class="lh-btn is-primary">${approve ? "Approve as asked" : "Cancel request"}</button>
        </div>
      </form>`);
    const form = dlg.querySelector("form");
    const err = dlg.querySelector(".lh-error");
    let busy = false;
    dlg.addEventListener("cancel", (e) => { if (busy) e.preventDefault(); });
    dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => { if (!busy) dlg.close(); });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      err.hidden = true;
      busy = true;
      const btn = form.querySelector('[type="submit"]');
      const label = btn.textContent;
      btn.disabled = true;
      btn.textContent = "Saving…";
      try {
        const res = await callApi({ action: "invApproval", op: "save", requestId: r.id,
          decision: { action, note: form.elements.note.value.trim() } });
        if (!res || res.ok === false) throw new Error((res && res.error) || "No answer came back");
        if (res.problem) {
          if (res.done) { busy = false; dlg.close(); showToast(res.problem); load(); return; }
          throw new Error(res.problem === "NOT_APPROVER" ? "Only the order approver can do this." : res.problem);
        }
        busy = false;
        dlg.close();
        showToast(approve ? `${reqNumber(r)} approved. It's with the ordering team now.` : `${reqNumber(r)} cancelled. ${who} has been emailed.`);
        load();
      } catch (ex) {
        console.error("Approval failed:", ex);
        busy = false;
        err.textContent = errText(ex, "Couldn't save. Try again.");
        err.hidden = false;
        btn.disabled = false;
        btn.textContent = label;
      }
    });
    form.elements.note.focus();
  }

  // Review and change: the same review page as the email, in a new tab, with a fresh link
  async function reviewOnPage(r, btn) {
    const w = window.open("", "_blank");   // opened straight away, so the browser doesn't block it
    btn.disabled = true;
    try {
      const res = await callApi({ action: "invApproval", op: "link", requestId: r.id });
      if (!res || !res.url) throw new Error((res && (res.problem || res.error)) || "No link came back");
      if (w) w.location.href = res.url; else location.href = res.url;
      window.addEventListener("focus", () => { if (root.isConnected) load(); }, { once: true });   // back here: show what changed
    } catch (ex) {
      console.error("Review link failed:", ex);
      if (w) w.close();
      showToast(ex.message === "NOT_APPROVER" ? "Only the order approver can do this." : errText(ex, "Couldn't open it. Try again."));
    }
    if (btn.isConnected) btn.disabled = false;
  }

  // Manage inventory: who approves order requests
  async function approverDialog() {
    let staffList;
    try { staffList = await fetchStaffList(); }
    catch (err) { console.error(err); showToast("Couldn't load the staff list. Try again."); return; }
    const cur = st.reqCfg.approverId;
    const waitingN = st.requests.filter(awaitingApproval).length;
    const dlg = openDialog("inv-dlg", `
      <form class="lh-form" novalidate>
        <div class="lh-dialog-head"><h3>Order approver</h3>
          <p>New order requests go to this person first. They approve them as asked, change amounts, take them from JT storage
            or cancel them. Only then does the ordering team see them as ready to order. Their own requests are approved automatically.</p></div>
        <div class="tb-staff">
          <label class="fe-check"><input type="radio" name="who" value=""${cur ? "" : " checked"} /> Nobody: requests go straight to the ordering team</label>
          ${staffList.map((s) => `<label class="fe-check"><input type="radio" name="who" value="${esc(s.id)}"${s.id === cur ? " checked" : ""} />
            ${esc(s.name)} <small class="muted">${esc(s.role || "")}${s.hasEmail ? "" : " · no email on file, so they'd only see requests here"}</small></label>`).join("")}
        </div>
        ${waitingN ? `<p class="inv-hint">${esc(plural(waitingN, "request"))} ${waitingN === 1 ? "is" : "are"} waiting now.
          A new approver sees them here in Requests. Links in emails already sent stop working.</p>` : ""}
        <p class="lh-error" role="alert" hidden></p>
        <div class="lh-actions">
          <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
          <button type="submit" class="lh-btn is-primary">Save</button>
        </div>
      </form>`);
    const form = dlg.querySelector("form");
    const err = dlg.querySelector(".lh-error");
    dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => dlg.close());
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      err.hidden = true;
      const id = (form.querySelector('[name="who"]:checked') || {}).value || "";
      if (!id && waitingN) {
        err.textContent = `${plural(waitingN, "request")} ${waitingN === 1 ? "is" : "are"} waiting for approval. Choose who approves them, or approve or cancel them first.`;
        err.hidden = false;
        return;
      }
      const s = staffList.find((x) => x.id === id);
      const btn = form.querySelector('[type="submit"]');
      btn.disabled = true;
      try {
        await saveRequestSettings({ approverId: id, approverName: s ? s.name : "" }, staff);
        dlg.close();
        showToast(s ? `${s.name} now approves order requests` : "Order requests now go straight to the ordering team");
        load();
      } catch (ex) {
        console.error("Approver not saved:", ex);
        err.textContent = errText(ex, "Couldn't save. Try again.");
        err.hidden = false;
        btn.disabled = false;
      }
    });
  }
  /* ---------- Events ---------- */
  root.addEventListener("click", (e) => {
    if ((tab === "receive" || tab === "dockets") && body.contains(e.target)) return;   // these screens handle their own clicks
    // Products: More ▾ and the bulk menus (any other click closes them, and their items carry on below)
    const ppm = e.target.closest("[data-ppmenu]");
    body.querySelectorAll(".pp-pop").forEach((m) => {
      if (ppm && m === ppm.nextElementSibling) return;
      m.hidden = true;
      m.previousElementSibling.setAttribute("aria-expanded", "false");
    });
    if (ppm) {
      const m = ppm.nextElementSibling;
      m.hidden = !m.hidden;
      ppm.setAttribute("aria-expanded", String(!m.hidden));
      return;
    }
    const pf = e.target.closest("[data-pfold]");
    if (pf) {
      if (st.pfold.has(pf.dataset.pfold)) st.pfold.delete(pf.dataset.pfold); else st.pfold.add(pf.dataset.pfold);
      drawProductList();
      return;
    }
    if (e.target.closest('[data-act="pp-clear"]')) { st.pq = ""; st.pcat = ""; st.psup = ""; st.pquick = ""; renderProducts(); return; }
    const ruUndo = e.target.closest("[data-ruundo]");
    if (ruUndo) {
      const m = st.ru.data && st.ru.data.list.find((x) => x.id === ruUndo.dataset.ruundo);
      if (m) roomUndo(m);
      return;
    }
    if (e.target.closest('[data-act="kit-board"]')) { openKitBoard({ staff }); return; }
    const kl = e.target.closest("[data-lead]");
    if (kl) { recordKitLead(kl); return; }
    const ktr = e.target.closest("[data-trace]");
    if (ktr) { openKitTrace({ staff, productId: ktr.dataset.trace }); return; }
    if (e.target.closest('[data-act="kit-from-shelf"]')) { openSetKit("", "shelf"); return; }
    if (e.target.closest('[data-act="set-kit"]')) { openSetKit(); return; }
    const kset = e.target.closest("[data-ktset]");
    if (kset) { openSetKit(kset.dataset.ktset); return; }
    const kdays = e.target.closest("[data-ktdays]");
    if (kdays) {
      const person = (st.kitList || []).find((x) => x.uid === kdays.dataset.ktdays);
      openKitDays({ staff, canAll: true, staffUid: kdays.dataset.ktdays, name: person ? person.name : "" });
      return;
    }
    const ts = e.target.closest("[data-tustep]");
    if (ts) {
      const inp = ts.parentElement.querySelector("input");
      if (inp && !inp.disabled) inp.value = Math.max(0, (parseInt(inp.value, 10) || 0) + Number(ts.dataset.tustep));
      return;
    }
    const tm = e.target.closest("[data-tumove]");
    if (tm) { topUpRow(tm.closest("[data-tup]"), tm); return; }
    const ta = e.target.closest("[data-tuall]");
    if (ta) { topUpAll(ta.dataset.tuall, ta); return; }
    const mf = e.target.closest("[data-mcfit]");
    if (mf) { const p = st.products.find((x) => x.id === mf.dataset.mcfit); if (p) fitMachine(p).then((ok) => { if (ok) load(); }); return; }
    const mm = e.target.closest("[data-mcmove]");
    if (mm) { moveSpare(mm); return; }
    const pa = e.target.closest("[data-pladd]");
    if (pa) { addPlace(pa.dataset.pladd); return; }
    const pm = e.target.closest("[data-plmv]");
    if (pm) { movePlace(Number(pm.closest("[data-pl]").dataset.pl), Number(pm.dataset.plmv)); return; }
    if (e.target.closest('[data-act="pl-discard"]')) { st.placesDraft = null; renderPlaces(); return; }
    const ps = e.target.closest('[data-act="pl-save"]');
    if (ps) { savePlacesNow(ps); return; }
    if (e.target.closest('[data-act="quick"]')) { toggleQuick(); return; }
    if (e.target.closest('[data-act="quick-discard"]')) { st.qv.clear(); renderStockList(); syncQuickBar(); return; }
    const qs = e.target.closest('[data-act="quick-save"]');
    if (qs) { saveQuick(qs); return; }
    const qb = e.target.closest("[data-qbatch]");
    if (qb) {
      const p = st.products.find((x) => x.id === qb.dataset.qbatch);
      if (p) stockAction(p, "count").then((saved) => { if (saved) load(); });
      return;
    }
    const bk = e.target.closest("[data-bulk]");
    if (bk) { bulkAction(bk.dataset.bulk); return; }
    const mk = e.target.closest("[data-mkpo]");
    if (mk) { makePoFrom(mk.dataset.mkpo); return; }
    if (e.target.closest('[data-act="new-po"]')) { newPo(); return; }
    if (e.target.closest('[data-act="po-clear"]')) { st.poq = ""; st.posup = ""; st.poper = "all"; renderOrders(); return; }
    // Requests: the ⋯ menu (any other click closes it), bulk, "Make a purchase order…", and opening a request up
    const rqMore = e.target.closest("[data-rqmore]");
    body.querySelectorAll(".rq2-acts .inv-pd-more").forEach((m) => { if (!rqMore || m !== rqMore.nextElementSibling) m.hidden = true; });
    if (rqMore) {
      const m = rqMore.nextElementSibling;
      m.hidden = !m.hidden;
      rqMore.setAttribute("aria-expanded", String(!m.hidden));
      return;
    }
    const rqQuick = e.target.closest("[data-rqquick]");
    if (rqQuick) {
      const k = rqQuick.dataset.rqquick;
      st.reqQuick = st.reqFilter === "open" && st.reqQuick === k ? "" : k;   // the chosen card again clears it
      st.reqFilter = "open";
      st.reqView = "list";
      renderRequests();
      return;
    }
    if (e.target.closest('[data-act="rq-bulk"]')) { bulkOrdered(); return; }
    const rqNew = e.target.closest("[data-rqnewp]");
    if (rqNew) { addRequestProduct(rqNew.dataset.rqnewp, Number(rqNew.dataset.i)); return; }
    const rqLink = e.target.closest("[data-rqlinkp]");
    if (rqLink) { linkRequestProductDialog(rqLink.dataset.rqlinkp, Number(rqLink.dataset.i)); return; }
    const rqPo = e.target.closest("[data-rqpo]");
    if (rqPo) { poWizard([rqPo.dataset.rqpo]); return; }
    const rqFill = e.target.closest("[data-rqfill]");
    if (rqFill) { const r = st.requests.find((x) => x.id === rqFill.dataset.rqfill); if (r) fillFromJtDialog(r); return; }
    const rqAppr = e.target.closest("[data-rqappr]");
    if (rqAppr) {
      const r = st.requests.find((x) => x.id === rqAppr.dataset.id);
      if (r) { if (rqAppr.dataset.rqappr === "review") reviewOnPage(r, rqAppr); else approvalDialog(r, rqAppr.dataset.rqappr); }
      return;
    }
    if (e.target.closest('[data-act="approver"]')) { approverDialog(); return; }

    if (e.target.closest('[data-act="rq-tosup"]')) { st.reqView = "supplier"; renderRequests(); return; }
    const rqHead = e.target.closest("[data-rqtoggle]");
    if (rqHead && !e.target.closest("input,a,button")) { toggleReq(rqHead.dataset.rqtoggle); return; }
    const rq = e.target.closest("[data-req]");
    if (rq) { handleReq(rq.dataset.id, rq.dataset.req); return; }
    if (e.target.closest('[data-act="req-settings"]')) { reqSettings(); return; }
    if (e.target.closest('[data-act="import-products"]')) { openProductImport({ products: st.products, suppliers: st.suppliers, staff, onDone: load }); return; }
    if (e.target.closest('[data-act="invoice-links"]')) { openInvoiceLinks({ staff }).then((ok) => { if (ok) load(); }); return; }
    if (e.target.closest('[data-act="export-products"]')) { exportProductsCsv(st.products, st.suppliers); return; }
    if (e.target.closest('[data-act="base-all"]')) {
      const list = st.products.filter((p) => p.active && st.bases.has(p.id));
      if (list.length) rebuildDialog(list, plural(list.length, "product"), { fromBases: true });
      return;
    }
    if (e.target.closest('[data-act="new-product"]')) { editProduct(null); return; }
    if (e.target.closest('[data-act="new-supplier"]')) { editSupplier(null); return; }
    const fx = e.target.closest("[data-fix]");
    if (fx) { fixDifference(fx.dataset.fix, fx.dataset.loc || "shelf").then((ok) => { if (ok) load(); }); return; }
    const pr = e.target.closest("[data-product]");
    if (pr) { openProduct(pr.dataset.product); return; }
    const ep = e.target.closest("[data-edit-product]");
    if (ep) { const p = st.products.find((x) => x.id === ep.dataset.editProduct); if (p) editProduct(p); return; }
    const es = e.target.closest("[data-edit-supplier]");
    if (es) { const s = st.suppliers.find((x) => x.id === es.dataset.editSupplier); if (s) editSupplier(s); }
  });
  body.addEventListener("input", (e) => {
    if (tab === "receive" || tab === "dockets") return;
    const t = e.target;
    // Room usage: days shown (loads again), room, person, possible doubles only
    if (t.dataset.ru === "range") { st.ru.range = Number(t.value) || 7; st.ru.data = null; renderRoomUse(); return; }
    if (t.dataset.ru) { st.ru[t.dataset.ru] = t.type === "checkbox" ? t.checked : t.value; drawRoomUse(); return; }
    // Stock → Update digital count
    if (t.dataset.qc !== undefined) {
      const v = t.value.trim();
      if (v === "") st.qv.delete(t.dataset.qc); else st.qv.set(t.dataset.qc, v);
      const [pid, loc] = t.dataset.qc.split("|");
      const p = st.products.find((x) => x.id === pid);
      t.closest(".inv-qc").classList.toggle("is-set", !!p && v !== "" && Number(v) !== p.stock[loc]);
      syncQuickBar();
      return;
    }
    // Product tick boxes
    if (t.dataset.pick) {
      if (t.checked) st.sel.add(t.dataset.pick); else st.sel.delete(t.dataset.pick);
      syncPick();
      return;
    }
    if (t.dataset.pickcat !== undefined || t.dataset.pickall !== undefined) {
      const ids = productRows().filter((p) => t.dataset.pickall !== undefined || p.category === t.dataset.pickcat).map((p) => p.id);
      ids.forEach((id) => { if (t.checked) st.sel.add(id); else st.sel.delete(id); });
      syncPick();
      return;
    }
    if (t.dataset.rqpick) {
      if (t.checked) st.reqSel.add(t.dataset.rqpick); else st.reqSel.delete(t.dataset.rqpick);
      syncReqSel();
      return;
    }
    if (t.dataset.rqall !== undefined) {
      body.querySelectorAll("[data-rqpick]").forEach((cb) => { if (t.checked) st.reqSel.add(cb.dataset.rqpick); else st.reqSel.delete(cb.dataset.rqpick); });
      syncReqSel();
      return;
    }
    if (t.dataset.linesup) { st.lineSup[t.dataset.linesup] = t.value; renderRequests(); return; }
    if (t.dataset.kt) { st[t.dataset.kt] = t.value; drawKitGrid(); return; }   // Kits: search and filter chips
    // Inventory → Places
    if (t.dataset.plf) {
      const x = st.placesDraft[Number(t.closest("[data-pl]").dataset.pl)];
      const k = t.dataset.plf;
      x[k] = t.type === "checkbox" ? t.checked : t.value;
      if (k === "room" || k === "active") renderPlaces(); else syncPlBar();
      return;
    }
    const k = t.dataset.f;
    if (!k) return;
    if (k === "reqFilter" || k === "reqView") {
      if (k === "reqFilter") st.reqQuick = "";   // another tab: the card filter is cleared
      st[k] = t.value;
      renderRequests();
      return;
    }
    if (["poFilter", "poq", "posup", "poper"].includes(k)) { st[k] = t.value; drawPoList(); return; }
    if (k === "flagged" || k === "showInactive") st[k] = t.checked;
    else st[k] = t.value;
    if (k === "pquick") renderProducts();   // the category counts follow the quick filter
    else if (["showInactive", "pq", "pcat", "psup", "pcount"].includes(k)) drawProductList();
    else renderStockList();
  });

  // Requests: Enter or Space opens a request up, from the keyboard
  root.addEventListener("keydown", (e) => {
    const head = e.target.closest && e.target.closest("[data-rqtoggle]");
    if (!head || e.target !== head || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    toggleReq(head.dataset.rqtoggle);
  });
  body.addEventListener("keydown", (e) => {
    if (tab === "receive" || e.key !== "Enter" || e.target.dataset.qc === undefined) return;
    e.preventDefault();
    const all = [...body.querySelectorAll("[data-qc]")];
    const next = all[all.indexOf(e.target) + 1];
    if (next) { next.focus(); next.select(); }
    else { const save = body.querySelector('[data-act="quick-save"]'); if (save && !save.disabled) save.focus(); }
  });

  // Purchase orders: resting the mouse on an order shows its items (screens with a mouse only)
  let poHover = null, poMouseX = 0;
  body.addEventListener("mousemove", (e) => { if (tab === "orders") poMouseX = e.clientX; });
  body.addEventListener("mouseover", (e) => {
    if (tab !== "orders" || !window.matchMedia("(hover: hover)").matches) return;
    const row = e.target.closest && e.target.closest(".po-row[data-poid]");
    if (!row || row === poHover) return;
    poHover = row;
    poMouseX = e.clientX;
    clearTimeout(poPeekTimer);
    poPeekTimer = setTimeout(() => { if (poHover === row) showPoPeek(row, poMouseX); }, 200);
  });
  body.addEventListener("mouseout", (e) => {
    const row = e.target.closest && e.target.closest(".po-row[data-poid]");
    if (!row || row.contains(e.relatedTarget)) return;
    poHover = null;
    hidePoPeek();
  });
  // Scrolling or leaving the page hides it (and once Inventory has closed, these stop listening)
  const onPoAway = () => {
    if (!root.isConnected) {
      window.removeEventListener("scroll", onPoAway, true);
      window.removeEventListener("hashchange", onPoAway);
    }
    poHover = null;
    hidePoPeek();
  };
  window.addEventListener("scroll", onPoAway, true);
  window.addEventListener("hashchange", onPoAway);

  load();
}