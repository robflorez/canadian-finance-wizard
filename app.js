// Canadian Finance Wizard
// Everything is saved in your browser's localStorage, separately for each user.
// It is sent only to a user's own online account, if they sign in.

// ---------- Settings ----------

// Contributions of this amount or more get a 🔥
const SIGNIFICANT_AMOUNT = 1000;

// Names of the "drawers" we use in localStorage
const ENTRIES_KEY = "cfw.entries";
const GOALS_KEY = "cfw.goals";

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"
];

// Formats numbers as Canadian dollars, e.g. $1,234.50
const money = new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" });
const wholeDollars = new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD", maximumFractionDigits: 0 });

// ---------- Users ----------
//
// Anyone can create a user, and each one has their own data (see specs/009/spec.md).
// The key "cfw.goals" of the user "u1" is saved as "cfw_user.u1.cfw.goals".

const USERS_KEY = "cfw_users_v1"; // { activeId, list: [{ id, name, province, targetAmount, createdDate }] }

// Every key that belongs to one user
const USER_DATA_KEYS = [
  ENTRIES_KEY, GOALS_KEY, "cfw_macro_insights", "cfw_ledger_v1", "cfw_ledger_v1_damaged",
  "cfw_advice_v1", "cfw_profile_v1", "cfw_debts_v1", "cfw_account_details_v1", "cfw_last_update", "cfw_account",
  "cfw_yearly_target_v1",
  "cfw_damaged_v1", // copies of damaged parts, as { key: text }
  "cfw_start_v1" // { province, targetAmount } typed when the user was created
];

// These two are not encrypted: the user's locked key, and the id of their online account
const LOCK_KEY = "cfw_lock_v1";
const LINK_KEY = "cfw_account_link";

function userKey(id, key) {
  return `cfw_user.${id}.${key}`;
}

function newUser(name, province = null, targetAmount = null) {
  const id = `u${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  return { id, name, province, targetAmount, createdDate: todayLocal() };
}

// The saved list of users. If it is missing or damaged, build it again from the data we find.
function readUsers() {
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(USERS_KEY));
  } catch (error) {
    // Damaged: handled below
  }
  if (saved && Array.isArray(saved.list)) {
    const list = saved.list.filter((user) => user && typeof user.id === "string" && typeof user.name === "string");
    if (list.length > 0) return { activeId: saved.activeId, list };
  }
  const ids = new Set(Object.keys(localStorage)
    .filter((key) => key.startsWith("cfw_user."))
    .map((key) => key.split(".")[1]));
  return { activeId: null, list: [...ids].map((id, index) => ({ ...newUser(`Recovered user ${index + 1}`), id })) };
}

// Before users existed, the data was saved without a user id. Give it to a user.
// The old copy is removed only after every new copy was checked.
function moveOldData(users) {
  const old = USER_DATA_KEYS.filter((key) => localStorage.getItem(key) !== null);
  if (old.length === 0) return;

  // This can only happen again if an old copy of the app was left open
  const isFirstTime = users.list.length === 0;
  if (!isFirstTime) {
    const hasOwnData = old.some((key) => !["cfw_macro_insights", "cfw_last_update"].includes(key));
    const oldAccount = JSON.parse(localStorage.getItem("cfw_account") || "null");
    const isLinked = oldAccount && findLinkedUser(oldAccount.uid, users.list);
    if (!hasOwnData || (isLinked && oldAccount.hasChanges === false)) {
      old.forEach((key) => localStorage.removeItem(key)); // nothing personal, or already online
      return;
    }
    if (isLinked) { // one account cannot belong to two users
      localStorage.removeItem("cfw_account");
      old.splice(old.indexOf("cfw_account"), 1);
    }
  }

  const user = newUser(isFirstTime ? "My profile" : "Recovered data");
  try {
    old.forEach((key) => {
      const text = localStorage.getItem(key);
      localStorage.setItem(userKey(user.id, key), text);
      if (localStorage.getItem(userKey(user.id, key)) !== text) throw new Error("The copy is not the same.");
    });
    users.list.push(user);
    if (isFirstTime) users.activeId = user.id;
    localStorage.setItem(USERS_KEY, JSON.stringify(users));
  } catch (error) {
    old.forEach((key) => localStorage.removeItem(userKey(user.id, key)));
    throw error;
  }
  old.forEach((key) => localStorage.removeItem(key));
}

// The user whose online account has this id, or undefined
function findLinkedUser(uid, list) {
  return list.find((user) => {
    if (localStorage.getItem(userKey(user.id, LINK_KEY)) === uid) return true;
    try { // saved before users had passwords
      return JSON.parse(localStorage.getItem(userKey(user.id, "cfw_account"))).uid === uid;
    } catch (error) {
      return false;
    }
  });
}

function startUsers() {
  try {
    const found = readUsers();
    moveOldData(found);
    if (found.list.length === 0) found.list.push(newUser("My profile"));
    if (!found.list.some((user) => user.id === found.activeId)) found.activeId = found.list[0].id;
    localStorage.setItem(USERS_KEY, JSON.stringify(found));
    return found;
  } catch (error) {
    // The browser refuses to save, or has no space for a copy: keep using the old keys
    return { activeId: null, list: [] };
  }
}

let users = startUsers();
// This page always works with this user, even if another tab opens a different one
const activeUser = users.list.find((user) => user.id === users.activeId) ?? null;

// Change the list of users. Reads it again first, because another tab may have changed it.
function changeUsers(change) {
  const latest = readUsers();
  change(latest);
  localStorage.setItem(USERS_KEY, JSON.stringify(latest));
  users = latest;
}

// ---------- Encryption ----------
//
// Each user's data is encrypted (see Privacy in specs/009/spec.md). The browser's own
// "crypto" does the work. A user has one random key, which encrypts all their data.
// That key is saved only in encrypted form: once with the password, once with the recovery code.

const SEALED_START = "enc1."; // encrypted text starts with this
const KEY_ROUNDS = 600000;    // makes guessing a password slow
const CODE_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 signs, without I, O, 0 and 1

function randomBytes(count) {
  return crypto.getRandomValues(new Uint8Array(count));
}

// Bytes can only be saved as text, so they are written as base64
function toBase64(bytes) {
  let text = "";
  bytes.forEach((byte) => { text += String.fromCharCode(byte); });
  return btoa(text);
}

function fromBase64(text) {
  return Uint8Array.from(atob(text), (letter) => letter.charCodeAt(0));
}

function isSealed(text) {
  return typeof text === "string" && text.startsWith(SEALED_START);
}

// Encrypt a text. "place" is where it will be saved: it cannot be opened from another place.
async function seal(key, place, text) {
  const encoder = new TextEncoder();
  const iv = randomBytes(12); // must be new every time
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(place) }, key, encoder.encode(text));
  return `${SEALED_START}${toBase64(iv)}.${toBase64(new Uint8Array(data))}`;
}

// Decrypt a text. Fails if the key is wrong or the text was changed.
async function unseal(key, place, sealed) {
  const [iv, data] = sealed.slice(SEALED_START.length).split(".").map(fromBase64);
  const text = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(place) }, key, data);
  return new TextDecoder().decode(text);
}

// How long the encrypted text will be, to check the space before encrypting
function sealedLength(text) {
  const bytes = new TextEncoder().encode(text).length + 16;
  return SEALED_START.length + 17 + 4 * Math.ceil(bytes / 3);
}

function importKey(bytes) {
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

// Turn a password (or recovery code) into a key
async function keyFromPassword(password, salt, rounds) {
  const typed = await crypto.subtle.importKey("raw", new TextEncoder().encode(password.normalize("NFC")), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: rounds }, typed,
    { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

// Encrypt the user's key with a password
async function lockKeyWith(password, keyBytes, place) {
  const salt = randomBytes(16);
  const key = await keyFromPassword(password, salt, KEY_ROUNDS);
  return { rounds: KEY_ROUNDS, salt: toBase64(salt), sealed: await seal(key, place, toBase64(keyBytes)) };
}

// Get the user's key back. Fails if the password is wrong.
async function unlockKeyWith(password, box, place) {
  const key = await keyFromPassword(password, fromBase64(box.salt), box.rounds);
  return fromBase64(await unseal(key, place, box.sealed));
}

function newRecoveryCode() {
  const letters = [...randomBytes(20)].map((byte) => CODE_LETTERS[byte % 32]).join("");
  return letters.match(/.{4}/g).join("-");
}

// Spaces, dashes and small letters do not matter when typing the code
function cleanCode(text) {
  return text.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

// Save the user's key, locked with a new password and a new recovery code. Returns the code.
async function saveLock(id, keyBytes, password) {
  const code = newRecoveryCode();
  const place = userKey(id, LOCK_KEY);
  const lock = {
    password: await lockKeyWith(password, keyBytes, `${place}.password`),
    recovery: await lockKeyWith(cleanCode(code), keyBytes, `${place}.recovery`)
  };
  localStorage.setItem(place, JSON.stringify(lock));
  return code;
}

// The saved lock of a user: { state: "none" | "locked" | "damaged", lock }
function readLock(id) {
  const text = localStorage.getItem(userKey(id, LOCK_KEY));
  if (text === null) {
    // Encrypted data without its key must never get a new key
    const isBroken = USER_DATA_KEYS.some((key) => isSealed(localStorage.getItem(userKey(id, key))));
    return { state: isBroken ? "damaged" : "none" };
  }
  try {
    const lock = JSON.parse(text);
    const isGood = [lock.password, lock.recovery].every((box) => isSealed(box.sealed) && box.salt && box.rounds > 0);
    return isGood ? { state: "locked", lock } : { state: "damaged" };
  } catch (error) {
    return { state: "damaged" };
  }
}

// ---------- Saving and loading ----------
// These always use the data of the active user.
//
// While a user is open, "vault" has their data as normal text, in memory only.
// The browser's storage only gets the encrypted text.

let vault = new Map();      // key -> text
let vaultKey = null;        // the user's open key, or null while locked
let saveCount = 0;          // how many times something was saved or removed
const waiting = new Map();  // key -> length of the encrypted text that is still to be written
const saveJobs = new Set(); // the encryption work that is still going on

function storageKey(key) {
  return activeUser ? userKey(activeUser.id, key) : key;
}

function readSaved(key) {
  if (!activeUser) return localStorage.getItem(key);
  return vault.get(key) ?? null;
}

function writeSaved(key, text) {
  if (!activeUser) {
    localStorage.setItem(key, text);
    return;
  }
  if (!vaultKey) throw new Error("This user is locked.");
  reserveSpace(key, text);
  if (key === "cfw_account") localStorage.setItem(storageKey(LINK_KEY), JSON.parse(text).uid);
  vault.set(key, text);
  saveCount += 1;

  // Encrypting takes a moment, so the browser's storage is written just after this
  const job = seal(vaultKey, storageKey(key), text)
    .then((sealed) => {
      if (vault.get(key) !== text) return; // changed or removed again meanwhile
      localStorage.setItem(storageKey(key), sealed);
      waiting.delete(key);
    })
    .catch(() => window.alert(SAVE_PROBLEM))
    .finally(() => saveJobs.delete(job));
  saveJobs.add(job);
}

// Fails right away if the browser has no space for the encrypted text
function reserveSpace(key, text) {
  const before = waiting.get(key);
  waiting.set(key, sealedLength(text));
  let extra = 0;
  waiting.forEach((length, name) => { extra += length - (localStorage.getItem(storageKey(name))?.length ?? 0); });
  if (extra <= 0) return;
  try {
    localStorage.setItem("cfw_space_test", "x".repeat(extra));
  } catch (error) {
    if (before === undefined) waiting.delete(key);
    else waiting.set(key, before);
    throw error;
  } finally {
    localStorage.removeItem("cfw_space_test");
  }
}

function removeSaved(key) {
  localStorage.removeItem(storageKey(key));
  if (!activeUser) return;
  if (key === "cfw_account") localStorage.removeItem(storageKey(LINK_KEY));
  vault.delete(key);
  waiting.delete(key);
  saveCount += 1;
}

// Wait until everything is written
async function finishSaving() {
  while (saveJobs.size > 0) await Promise.all(saveJobs);
}

// Open the page again. Always use this instead of location.reload().
async function restart() {
  await finishSaving();
  location.reload();
}

// Read one key from the browser's storage. Text that cannot be decrypted is returned
// as it is, so it counts as damaged.
async function readStored(key) {
  const text = localStorage.getItem(storageKey(key));
  return isSealed(text) ? unseal(vaultKey, storageKey(key), text).catch(() => text) : text;
}

// Read everything again from the browser's storage, because another tab may have changed it
async function readVaultAgain() {
  if (!vaultKey) return;
  await finishSaving();
  const countBefore = saveCount;
  const found = new Map();
  for (const key of USER_DATA_KEYS) {
    const text = await readStored(key);
    if (text !== null) found.set(key, text);
  }
  if (saveCount === countBefore) vault = found; // otherwise something newer was just saved
}

// Another tab saved this key: use it here too
async function readKeyAgain(key) {
  if (!vaultKey) return;
  const place = storageKey(key);
  const before = localStorage.getItem(place);
  const text = await readStored(key);
  if (waiting.has(key) || localStorage.getItem(place) !== before) return; // there is something newer
  if (text === null) vault.delete(key);
  else vault.set(key, text);
}

// Encrypt what was saved as normal text, from before passwords or by an old copy of the app.
// If there is no space, everything is put back as it was.
async function sealOldText() {
  const old = USER_DATA_KEYS
    .map((key) => ({ place: storageKey(key), text: localStorage.getItem(storageKey(key)) }))
    .filter((item) => item.text !== null && !isSealed(item.text));
  for (const item of old) {
    item.sealed = await seal(vaultKey, item.place, item.text);
    if (await unseal(vaultKey, item.place, item.sealed) !== item.text) throw new Error("The encrypted copy is not the same.");
  }
  try {
    old.forEach((item) => localStorage.setItem(item.place, item.sealed));
  } catch (error) {
    old.forEach((item) => localStorage.setItem(item.place, item.text));
    throw error;
  }
}

// Open the active user with their key
async function openVault(keyBytes) {
  vaultKey = await importKey(keyBytes);
  await sealOldText();
  await readVaultAgain();
}

// Give the active user their first password. Returns the recovery code.
async function protectUser(password) {
  const keyBytes = randomBytes(32);
  const code = await saveLock(activeUser.id, keyBytes, password);
  try {
    await openVault(keyBytes);
  } catch (error) {
    localStorage.removeItem(storageKey(LOCK_KEY));
    vaultKey = null;
    throw error;
  }
  // Move what was typed when the user was created out of the open list of users
  const { province, targetAmount } = activeUser;
  const linked = load("cfw_account", null);
  try {
    if (linked) localStorage.setItem(storageKey(LINK_KEY), linked.uid);
    if ((province ?? targetAmount ?? null) !== null) {
      save("cfw_start_v1", { province, targetAmount }, true);
      await finishSaving();
      changeUsers((latest) => latest.list.filter((user) => user.id === activeUser.id)
        .forEach((user) => { user.province = null; user.targetAmount = null; }));
    }
  } catch (error) {
    // No space for these two. The password is set and the data is encrypted.
  }
  return code;
}

// Do not close the page in the moment before the encrypted text is written
window.addEventListener("beforeunload", (event) => {
  if (saveJobs.size > 0) event.preventDefault();
});

// Leaving the page: empty the forms, and lock the user if someone comes back with "Back"
window.addEventListener("pagehide", () => document.querySelectorAll("form").forEach((form) => form.reset()));
window.addEventListener("pageshow", (event) => {
  if (event.persisted) location.reload();
});

// Read a saved value. If there is nothing (or it is damaged), use the fallback.
function load(key, fallback) {
  try {
    const saved = JSON.parse(readSaved(key));
    return saved === null ? fallback : saved;
  } catch (error) {
    return fallback;
  }
}

// The accounts part sets this, to send changes online
let afterSave = null;

const SAVE_PROBLEM = "Your last change was not saved. This browser has no space left, or does not let the app save. " +
  "Make a backup in Tools, then free some space, for example by deleting a user you no longer need.";

// Set further down, once every kind of data is loaded. Puts back what was saved before.
let undoUnsaved = null;

// Saved parts that could not be read when the user was opened. Nothing is saved over them
// or sent online until the person chooses what to do (see "Damaged data" below).
const damagedKeys = new Set();
const DAMAGED_PROBLEM = "Nothing was saved, because this part of your saved data is damaged. " +
  "Use the message at the top of the page to fix it first.";

// If the browser cannot save, the person is told and the screen goes back to the saved data.
// The error also stops the code that called save(), so it never says "saved" by mistake.
//   isQuiet: for things the app saves by itself, which need no message
function save(key, value, isQuiet = false) {
  if (damagedKeys.has(key)) {
    if (!isQuiet) {
      window.alert(DAMAGED_PROBLEM);
      if (undoUnsaved) undoUnsaved();
    }
    throw new Error(DAMAGED_PROBLEM);
  }
  const text = JSON.stringify(value);
  let isNew = false;
  try {
    isNew = readSaved(key) !== text;
    writeSaved(key, text);
  } catch (error) {
    if (!isQuiet) {
      window.alert(SAVE_PROBLEM);
      if (undoUnsaved) undoUnsaved();
    }
    throw new Error(SAVE_PROBLEM);
  }
  if (isNew && afterSave) afterSave(key);
}

// Filled by loadEverything, once the user is open
let entries = [];
let goals = null;

// ---------- Date helpers ----------
// Dates are stored as "YYYY-MM-DD" text, using your LOCAL date (never UTC).

function todayLocal() {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

// Turn "YYYY-MM-DD" into a Date at local midnight
function toLocalDate(text) {
  const [year, month, day] = text.split("-").map(Number);
  return new Date(year, month - 1, day);
}

function daysBetween(startText, endText) {
  const millisecondsPerDay = 24 * 60 * 60 * 1000;
  // Math.round absorbs the 23 or 25 hour days caused by daylight saving time
  return Math.round((toLocalDate(endText) - toLocalDate(startText)) / millisecondsPerDay);
}

// ---------- Page helpers ----------

function byId(id) {
  return document.getElementById(id);
}

// Create an element with some text. Using textContent keeps typed text safe.
function makeElement(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

// Build a table from a list of headings and a list of rows.
// Each heading is plain text or { text, className }.
// Each cell is plain text, { text, className }, or an element such as a button.
function makeTable(headings, rows) {
  const wrapper = makeElement("div", undefined, "table-wrapper");
  const table = makeElement("table");

  const headRow = table.createTHead().insertRow();
  headings.forEach((heading) => {
    const value = typeof heading === "string" ? { text: heading } : heading;
    const cell = makeElement(value.text ? "th" : "td", value.text, value.className);
    if (value.text) cell.scope = "col";
    headRow.appendChild(cell);
  });

  const body = table.createTBody();
  rows.forEach((row) => {
    const tableRow = body.insertRow();
    tableRow.className = row.className || "";
    row.cells.forEach((cell) => {
      if (cell instanceof HTMLElement) {
        tableRow.insertCell().appendChild(cell);
        return;
      }
      const value = typeof cell === "string" ? { text: cell } : cell;
      tableRow.appendChild(makeElement("td", value.text, value.className));
    });
    // The first cell names the row, so screen readers say it with each value
    const first = tableRow.cells[0];
    if (first.textContent && !first.querySelector("input, button")) first.setAttribute("role", "rowheader");
  });

  wrapper.appendChild(table);
  return wrapper;
}

// A table that becomes one block for each row on phones, so nothing is hidden at the side.
// The roles keep it a table for screen readers when the look changes.
function makeCardTable(headings, rows) {
  const wrapper = makeTable(headings, rows);
  const table = wrapper.querySelector("table");
  table.className = "card-table";
  table.setAttribute("role", "table");
  const names = [...table.tHead.rows[0].cells].map((cell) => cell.textContent);
  [...table.rows].forEach((row) => row.setAttribute("role", "row"));
  [...table.tHead.rows[0].cells].filter((cell) => cell.textContent).forEach((cell) => cell.setAttribute("role", "columnheader"));
  [...table.tBodies[0].rows].forEach((row) => [...row.cells].forEach((cell, index) => {
    if (!cell.hasAttribute("role")) cell.setAttribute("role", "cell");
    if (names[index]) cell.dataset.label = names[index];
    if (cell.textContent === "—") cell.classList.add("none");
  }));
  return wrapper;
}

// A table too wide for phones. It scrolls sideways, also with the arrow keys, and says so.
function makeWideTable(name, headings, rows) {
  const wrapper = makeTable(headings, rows);
  wrapper.tabIndex = 0;
  wrapper.setAttribute("role", "region");
  wrapper.setAttribute("aria-label", name);
  const box = makeElement("div");
  box.append(makeElement("p", "Swipe the table sideways to see every column.", "hint swipe-hint"), wrapper);
  return box;
}

// Sort oldest first. Entries on the same date keep the order you added them.
function oldestFirst() {
  return [...entries].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
}

// Group entries by product name, e.g. { TFSA: [...], RRSP: [...] }
function groupByProduct(list = oldestFirst()) {
  const groups = Object.create(null); // an empty list of names, so a label such as "constructor" is safe
  list.forEach((entry) => {
    if (!groups[entry.product]) groups[entry.product] = [];
    groups[entry.product].push(entry);
  });
  return groups;
}

// ---------- Performance ----------
//
// For each product we walk through its entries from oldest to newest:
//   balance = previous balance (if you typed one) + amount added
//   otherwise: balance = last balance + amount added
//
// Growth is the part of the change that did NOT come from your contributions.
// That way, depositing money does not look like "beating inflation".

function summariseProduct(list) {
  const first = list[0];
  const baseline = (first.previousBalance ?? 0) + first.amount;

  let balance = baseline;
  let added = 0;        // contributions made after the first entry
  let measured = null;  // the newest typed-in previous balance: { date, balance, count }

  list.slice(1).forEach((entry, index) => {
    if (entry.previousBalance !== null) {
      balance = entry.previousBalance;
      measured = { date: entry.date, balance, count: index }; // "count" deposits were made before it
    }
    balance += entry.amount;
    added += entry.amount;
  });

  const summary = { baseline, added, newest: balance, growth: null, inflation: null, gain: 0, invested: 0 };

  // Growth can only be measured if a later entry has a previous balance
  // on a later date than the first entry
  const days = measured ? daysBetween(first.date, measured.date) : 0;
  if (days > 0) {
    // Each deposit counts for the part of the period it was in the account
    const deposits = list.slice(1, 1 + measured.count)
      .map((entry) => ({ amount: entry.amount, share: daysBetween(entry.date, measured.date) / days }));
    // Growth is null when withdrawals leave nothing invested, because we cannot divide by that
    Object.assign(summary, timedGrowth(baseline, measured.balance, deposits));

    if (goals && summary.growth !== null) {
      // Shrink (or stretch) the annual inflation rate to match the time period
      summary.inflation = (Math.pow(1 + goals.inflationRate / 100, days / 365) - 1) * 100;
    }
  }

  return summary;
}

function percent(value) {
  return `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;
}

// The answer in words, as { text, className }
function getVerdict({ growth, inflation }) {
  if (growth === null) return { text: "Needs a later previous balance" };
  if (inflation === null) return { text: "Save your inflation rate" };
  return growth > inflation
    ? { text: "✅ Beating inflation", className: "good" }
    : { text: "⚠️ Not beating inflation", className: "bad" };
}

function performanceRow(name, summary, className) {
  return {
    className,
    cells: [
      name,
      getVerdict(summary), // the answer first, then the numbers behind it
      amountCell(summary.growth === null ? "—" : percent(summary.growth)),
      amountCell(summary.inflation === null ? "—" : percent(summary.inflation)),
      amountCell(money.format(summary.newest)),
      amountCell(money.format(summary.baseline)),
      amountCell(money.format(summary.added))
    ]
  };
}

// Every product, and the whole portfolio, as { products: [[name, summary], ...], total }
function getPerformance() {
  const groups = groupByProduct();
  const products = Object.keys(groups).sort().map((name) => [name, summariseProduct(groups[name])]);
  const total = { baseline: 0, added: 0, newest: 0, growth: null, inflation: null };
  let measuredMoney = 0; // money invested in products we can measure
  let totalGain = 0;
  let inflationGain = 0; // gain needed just to keep up with inflation

  products.forEach(([, summary]) => {
    total.baseline += summary.baseline;
    total.added += summary.added;
    total.newest += summary.newest;

    if (summary.growth !== null) {
      measuredMoney += summary.invested;
      totalGain += summary.gain;
      if (summary.inflation !== null) inflationGain += summary.invested * summary.inflation / 100;
    }
  });

  // The overall percentages only include products that can be measured
  if (measuredMoney > 0) {
    total.growth = totalGain / measuredMoney * 100;
    if (goals) total.inflation = inflationGain / measuredMoney * 100;
  }
  return { products, total };
}

function showPerformance() {
  const container = byId("performance");
  container.replaceChildren();

  if (entries.length === 0) {
    container.appendChild(makeElement("p", "Add an entry to see your performance.", "hint"));
    return;
  }

  const { products, total } = getPerformance();
  container.appendChild(makeCardTable(
    ["Product", "Result", ...["Growth", "Inflation for period", "Newest balance", "Starting balance", "Added since"].map(amountHeading)],
    [...products.map(([name, summary]) => performanceRow(name, summary)), performanceRow("Overall portfolio", total, "total")]
  ));
}

// ---------- Opportunities ----------
//
// Each opportunity below is one object in the OPPORTUNITIES list:
//   period   - "month", "quarter" or "year"
//   priority - "High", "Medium" or "Low"
//   when     - a function that decides if it should be shown
//   the rest - the text on the card. Text that changes is a function.
//
// Every function receives "info", which is built in getOpportunityInfo().

// Tax figures for each year. The app is offline, so update these by hand:
// add the new year each December or January, then change TAX_FACTS_CHECKED.
//   rrspDeadline is the deadline that falls IN that year, for the tax year before.
// Sources: canada.ca (CRA) for all figures, compared with taxtips.ca.
const TAX_FACTS_CHECKED = "2026-12-26";
const TAX_FACTS = {
  2026: { tfsaLimit: 7000, rrspLimit: 33810, fhsaLimit: 8000, rrspDeadline: null },
  2027: { tfsaLimit: 7500, rrspLimit: 35390, fhsaLimit: 8000, rrspDeadline: "2027-03-01" }
};

const CRA_TOPICS = "https://www.canada.ca/en/revenue-agency/services/tax/individuals/topics/";
const PRIORITY_ORDER = ["High", "Medium", "Low"];

const OPPORTUNITIES = [
  // ----- Month -----
  {
    period: "month",
    priority: "Medium",
    title: "Make a contribution, or automate one",
    when: (info) => !info.hasEntryThisMonth,
    what: "You have no contributions logged this month.",
    why: "Money that moves on payday, before you can spend it, is easier to save regularly.",
    how: [
      "If you already saved this month, log it in Accounts.",
      "If not, choose an amount that still leaves room for bills and debt payments.",
      "In your bank's app, schedule an automatic transfer for the day after payday."
    ],
    impact: "Regular contributions build a habit and give your money more time to grow.",
    risks: "Keep enough in chequing to avoid overdraft fees. Paying off high-interest debt may matter more.",
    source: { text: "Savings discipline principle, listed in SOURCES.md (The Wealthy Barber Returns)" }
  },
  {
    period: "month",
    priority: "Medium",
    title: "Check for idle cash in chequing",
    when: (info) => info.chequingIsLargest,
    what: (info) => `Chequing is your largest logged balance (${money.format(info.balances.Chequing)}).`,
    why: "Chequing accounts usually pay little or no interest, so inflation slowly reduces what that cash can buy.",
    how: [
      "Work out how much you need for this month's bills, plus a cushion.",
      "Compare the interest rate on your chequing account with savings accounts.",
      "Decide whether any extra cash should move, and log the move here."
    ],
    impact: "Extra interest on cash you were not using.",
    risks: "Keep emergency money easy to reach. Promotional savings rates often end after a few months.",
    source: { text: "Cash drag check, listed in SOURCES.md, section 5" }
  },

  // ----- Quarter -----
  {
    period: "quarter",
    priority: "Medium",
    title: "Review products that are not beating inflation",
    when: (info) => info.behindInflation.length > 0,
    what: (info) => `Growing no faster than inflation: ${info.behindInflation.join(", ")}.`,
    why: "When growth is below inflation, your money buys less over time, even if the balance goes up.",
    how: [
      "Find the interest rate or the fee (called the MER for funds) on your statement.",
      "Compare it with similar products.",
      "Check for transfer fees, penalties or taxes before changing anything."
    ],
    impact: "Lower fees or a better rate add up every year you hold the product.",
    risks: "A few months is a short time to judge an investment. Selling after a drop can lock in a loss.",
    source: { text: "Fee and inflation-adjusted return checks, listed in SOURCES.md, section 5" }
  },
  {
    period: "quarter",
    priority: "Medium",
    title: "Check when your GIC matures",
    when: (info) => info.balances.GIC !== undefined,
    what: "You have a GIC logged.",
    why: "Some GICs renew automatically at maturity, and the new rate may not be the best one available.",
    how: [
      "Find the maturity date and renewal instructions on your GIC statement.",
      "Set a calendar reminder two weeks before that date.",
      "Compare current rates before you renew."
    ],
    impact: "You choose the next rate and term, instead of accepting an automatic renewal.",
    risks: "Cashing a GIC early may not be allowed, or may cost you the interest.",
    source: { text: "General GIC practice. Your own GIC agreement has the exact terms." }
  },
  {
    period: "quarter",
    priority: "Low",
    title: "Record current balances",
    when: (info) => info.notMeasured.length > 0,
    what: (info) => `Growth cannot be measured yet for: ${info.notMeasured.join(", ")}.`,
    why: "Without a later balance, the app cannot tell whether a product is beating inflation.",
    how: [
      "Before your next contribution, look up what the account is worth.",
      "Add the contribution here and type that value in \"Previous balance\"."
    ],
    impact: "The performance table can then compare the product with inflation.",
    risks: "Results over a short period can be misleading.",
    source: { text: "Inflation-adjusted return tracking, listed in SOURCES.md, section 5" }
  },

  // ----- Year -----
  {
    period: "year",
    priority: "High",
    title: "RRSP deadline for last year's tax return",
    when: (info) => info.beforeRrspDeadline,
    what: (info) => info.facts && info.facts.rrspDeadline
      ? `${info.facts.rrspDeadline} is the last day to make an RRSP contribution that counts for the ${info.year - 1} tax year.`
      : `RRSP contributions made in about the first 60 days of ${info.year} can count for the ${info.year - 1} tax year. Check canada.ca for the exact date.`,
    why: "RRSP contributions can lower your taxable income. A deduction is worth more in a year when your tax rate is higher.",
    how: [
      "Find your RRSP deduction limit in CRA My Account or on your latest Notice of Assessment.",
      "Compare your tax rate now with the rate you expect in retirement.",
      "If a contribution makes sense, make it before the deadline and keep the receipt.",
      "If you get a refund, consider saving it instead of spending it."
    ],
    impact: "Tax saved is roughly your contribution multiplied by your marginal tax rate.",
    risks: "Going over your limit can lead to a penalty tax. RRSP withdrawals are taxed as income.",
    source: { text: "CRA: Important dates for RRSPs", link: CRA_TOPICS + "rrsps-related-plans/important-dates-rrsp-rrif-rdsp.html" }
  },
  {
    period: "year",
    priority: "High",
    title: "Get your full employer match",
    when: () => true,
    what: "If your employer matches RRSP or pension contributions, check that you receive the full match.",
    why: "A match is extra pay that you only get if you contribute.",
    how: [
      "Ask HR or check your benefits booklet for the matching rules.",
      "Compare your current contribution with the amount needed for the full match.",
      "If there is a gap, ask payroll how to change your contribution."
    ],
    impact: "For example, a 50% match adds $50 for every $100 you contribute.",
    risks: "Some plans make you wait before the employer's money is fully yours. The match can also use up RRSP room.",
    source: { text: "Employer matching principle, listed in SOURCES.md, section 5" }
  },
  {
    period: "year",
    priority: "Medium",
    title: "Review your TFSA, FHSA and RRSP room",
    when: () => true,
    what: (info) => info.facts
      ? `New room for ${info.year}: TFSA ${money.format(info.facts.tfsaLimit)}. ` +
        `RRSP 18% of last year's earned income, up to ${money.format(info.facts.rrspLimit)}, less any pension adjustment. ` +
        `FHSA ${money.format(info.facts.fhsaLimit)} if you are eligible and have one open.`
      : `Look up the ${info.year} TFSA, RRSP and FHSA limits on canada.ca.`,
    why: "Growth inside these accounts is sheltered from tax. RRSP and FHSA contributions can also be deducted from your income.",
    how: [
      "Sign in to CRA My Account and note your room for each account. Compare it with your own records, because CRA figures can be out of date.",
      "If you may buy a first home, check whether you qualify for an FHSA. Room only starts once you open one.",
      "To claim an FHSA deduction for this year, contribute by December 31. The RRSP's extra 60 days do not apply.",
      "Decide which account fits your goal, then plan your contributions."
    ],
    impact: "Less tax on growth, and possibly a lower tax bill this year.",
    risks: "Your own room may differ from these limits, and this app cannot calculate it. Contributing too much leads to a penalty tax.",
    source: { text: "CRA: RRSP and TFSA limits by year", link: "https://www.canada.ca/en/revenue-agency/services/tax/registered-plans-administrators/pspa/mp-rrsp-dpsp-tfsa-limits-ympe.html" }
  },
  {
    period: "year",
    priority: "Medium",
    title: "Time TFSA withdrawals before year-end",
    when: (info) => info.month >= 10,
    what: "If you already plan to take money out of your TFSA soon, doing it by December 31 gives you the room back sooner.",
    why: (info) => `Room from a withdrawal comes back on January 1 of the next year. Withdraw in ${info.year} and it returns on January 1, ${info.year + 1}. Wait until January, and it returns a year later.`,
    how: [
      "Decide whether you really need the money in the next few months.",
      "If so, ask your bank how long a withdrawal takes, and allow time for holidays.",
      "Do not put the money back this year unless you have unused room."
    ],
    impact: "You could re-contribute the same amount up to a year earlier.",
    risks: "Withdrawing without needing to means losing tax-free growth. Putting the money back too early can lead to a penalty tax.",
    source: { text: "CRA: Withdrawing from a TFSA", link: CRA_TOPICS + "tax-free-savings-account/withdraw.html" }
  }
];

// Collect everything the "when" functions need to know
function getOpportunityInfo() {
  const today = todayLocal();
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7)); // 1 = January, 12 = December
  const facts = TAX_FACTS[year] || null;

  const info = {
    year,
    month,
    facts,
    balances: Object.create(null), // newest balance of each product
    notMeasured: [],     // products without a growth result
    behindInflation: [], // products that are not beating inflation
    hasEntryThisMonth: entries.some((entry) => entry.amount > 0 && entry.date.slice(0, 7) === today.slice(0, 7))
  };

  const groups = groupByProduct();
  Object.keys(groups).sort().forEach((name) => {
    const summary = summariseProduct(groups[name]);
    info.balances[name] = summary.newest;
    if (summary.growth === null) info.notMeasured.push(name);
    if (summary.inflation !== null && summary.growth <= summary.inflation) info.behindInflation.push(name);
  });

  info.chequingIsLargest = info.balances.Chequing > 0 &&
    info.balances.Chequing === Math.max(...Object.values(info.balances));

  // If we do not know the exact date, show the reminder in January and February.
  // "YYYY-MM-DD" text can be compared directly: earlier dates are "smaller".
  info.beforeRrspDeadline = facts && facts.rrspDeadline
    ? today <= facts.rrspDeadline
    : month <= 2;

  return info;
}

function makeOpportunityCard(opportunity, info) {
  // Some texts are functions, because they include amounts or names
  const read = (text) => (typeof text === "function" ? text(info) : text);

  const card = makeElement("details", undefined, "opportunity");
  const summary = makeElement("summary", opportunity.title);
  summary.appendChild(makeElement("span", opportunity.priority, `priority ${opportunity.priority.toLowerCase()}`));
  card.appendChild(summary);

  function addPart(heading, content) {
    card.appendChild(makeElement("h4", heading));
    card.appendChild(content);
  }

  const steps = makeElement("ol");
  opportunity.how.forEach((step) => steps.appendChild(makeElement("li", step)));

  const source = makeElement("p");
  if (opportunity.source.link) {
    const link = makeElement("a", opportunity.source.text);
    link.href = opportunity.source.link;
    link.target = "_blank";
    link.rel = "noopener";
    source.appendChild(link);
  } else {
    source.textContent = opportunity.source.text;
  }

  addPart("What", makeElement("p", read(opportunity.what)));
  addPart("Why", makeElement("p", read(opportunity.why)));
  addPart("How", steps);
  addPart("Impact", makeElement("p", opportunity.impact));
  addPart("Risks and limitations", makeElement("p", opportunity.risks));
  addPart("Source", source);
  return card;
}

function showOpportunities() {
  const container = byId("opportunities");
  container.replaceChildren();

  const info = getOpportunityInfo();

  byId("tax-facts-note").textContent = info.facts
    ? `Tax figures for ${info.year}, last checked on ${TAX_FACTS_CHECKED}.`
    : `⚠️ The app has no tax figures for ${info.year} yet, so amounts are hidden. Update TAX_FACTS in app.js.`;

  const periods = [
    ["month", `This month: ${MONTH_NAMES[info.month - 1]} ${info.year}`],
    ["quarter", `This quarter: Q${Math.ceil(info.month / 3)} ${info.year}`],
    ["year", `This year: ${info.year}`]
  ];

  periods.forEach(([period, title]) => {
    container.appendChild(makeElement("h3", title));

    const matches = OPPORTUNITIES
      .filter((opportunity) => opportunity.period === period && opportunity.when(info))
      .sort((a, b) => PRIORITY_ORDER.indexOf(a.priority) - PRIORITY_ORDER.indexOf(b.priority));

    if (matches.length === 0) {
      container.appendChild(makeElement("p", "Nothing to flag from your entries.", "hint"));
    }
    matches.forEach((opportunity) => container.appendChild(makeOpportunityCard(opportunity, info)));
  });
}

// ---------- Peak periods ----------

// Add up contributions per period and return the biggest one.
// getLabel turns a date into a period name, such as "Q1 2026".
function findPeak(getLabel) {
  const totals = {};
  let best = null;

  // Oldest first, so that in a tie the most recent period wins.
  // Withdrawals and balance-only entries are not contributions.
  oldestFirst().filter((entry) => entry.amount > 0).forEach((entry) => {
    const label = getLabel(toLocalDate(entry.date));
    totals[label] = (totals[label] || 0) + entry.amount;
  });

  Object.entries(totals).forEach(([label, total]) => {
    if (!best || total >= best.total) best = { label, total };
  });

  return best;
}

function showPeaks() {
  const container = byId("peaks");
  container.replaceChildren();

  const periods = [
    ["Best month", (date) => `${MONTH_NAMES[date.getMonth()]} ${date.getFullYear()}`],
    ["Best quarter", (date) => `Q${Math.floor(date.getMonth() / 3) + 1} ${date.getFullYear()}`],
    ["Best year", (date) => String(date.getFullYear())]
  ];

  periods.forEach(([title, getLabel]) => {
    const peak = findPeak(getLabel);
    const box = makeElement("div", undefined, "peak");
    box.appendChild(makeElement("h3", title));
    box.appendChild(makeElement("p", peak ? peak.label : "No data yet", "big"));
    if (peak) box.appendChild(makeElement("p", `${wholeDollars.format(peak.total)} contributed`));
    container.appendChild(box);
  });
}

// ---------- History ----------

// Remove one entry, after asking first because it cannot be undone
function deleteEntry(entry) {
  const question = `Delete the ${entry.product} entry of ${money.format(entry.amount)} on ${entry.date}?`;
  if (!confirm(question)) return;

  entries = entries.filter((other) => other.id !== entry.id);
  save(ENTRIES_KEY, entries);
  if (editingEntryId === entry.id) stopEditingEntry();
  byId("entry-message").textContent = "";
  showEverything();
}

// The Edit and Delete buttons of one row
function makeEntryButtons(entry) {
  const buttons = makeElement("div", undefined, "row-buttons");
  const edit = makeElement("button", "Edit", "secondary small");
  edit.type = "button";
  edit.setAttribute("aria-label", `Edit ${entry.product} entry from ${entry.date}`);
  edit.addEventListener("click", () => startEditingEntry(entry));
  buttons.append(edit, makeDeleteButton(entry));
  return buttons;
}

function makeDeleteButton(entry) {
  const button = makeElement("button", "Delete", "delete");
  button.type = "button";
  button.setAttribute("aria-label", `Delete ${entry.product} entry from ${entry.date}`);
  button.addEventListener("click", () => deleteEntry(entry));
  return button;
}

const HISTORY_ROWS = 10;     // the newest entries, until someone asks for all of them
let showsAllHistory = false; // never saved

function showHistory() {
  const container = byId("history");
  container.replaceChildren();

  if (entries.length === 0) {
    container.appendChild(makeElement("p", "No entries yet. Use \"Add a contribution\" or \"Import a statement\" above to add your first one.", "hint"));
    return;
  }

  const newest = oldestFirst().reverse();
  const shown = showsAllHistory ? newest : newest.slice(0, HISTORY_ROWS);
  const rows = shown.map((entry) => ({
    cells: [
      entry.date,
      entry.product,
      entry.amount === 0 ? "Balance only" : (entry.amount >= SIGNIFICANT_AMOUNT ? "🔥 " : "") + money.format(entry.amount),
      entry.previousBalance === null ? "—" : money.format(entry.previousBalance),
      makeEntryButtons(entry)
    ]
  }));

  container.appendChild(makeTable(["Date", "Product", "Amount added", "Previous balance", "Action"], rows));
  if (newest.length > HISTORY_ROWS) {
    const button = makeButton(showsAllHistory ? `Show only the newest ${HISTORY_ROWS}` : `Show all ${newest.length} entries`, () => {
      showsAllHistory = !showsAllHistory;
      showHistory();
      byId("history-more").focus();
    });
    button.id = "history-more";
    container.appendChild(button);
  }
}

// ---------- Balance heatmap ----------
//
// One row per product and one square per month (see specs/011/spec.md).
// The balances and colour levels are calculated in simulator.js.

let heatmapYear = null; // the year chosen in the menu, or null for the current one. Never saved.

function heatmapText(product, year, month, { balance, count, lastDate }) {
  const start = `${product}, ${MONTH_NAMES[month]} ${year}: ${money.format(balance)}.`;
  return count > 0
    ? `${start} ${count} ${count === 1 ? "entry" : "entries"}.`
    : `${start} No entry this month. Last logged on ${longDate(lastDate)}.`;
}

// A part of the grid. The role tells screen readers what it is.
function makeGridPart(role, className, text) {
  const part = makeElement("div", text, className);
  part.setAttribute("role", role);
  return part;
}

// Show the details of one square, and mark it
function selectSquare(square) {
  byId("heatmap").querySelectorAll("button").forEach((other) => {
    other.setAttribute("aria-pressed", String(other === square));
    other.tabIndex = other === square ? 0 : -1; // Tab comes back to this square
  });
  byId("heatmap-details").textContent = square.getAttribute("aria-label");
}

function makeSquare(product, year, month, data) {
  const cell = makeGridPart("gridcell", "heat-cell");
  if (data === null) {
    cell.setAttribute("aria-label", `${MONTH_NAMES[month]}: no balance`);
    return cell;
  }
  const square = makeButton("", () => selectSquare(square), `heat level-${balanceLevel(data.balance)}${data.count === 0 ? " carried" : ""}`);
  square.setAttribute("aria-label", heatmapText(product, year, month, data));
  square.setAttribute("aria-pressed", "false");
  square.dataset.month = month;
  square.tabIndex = -1;
  cell.appendChild(square);
  return cell;
}

function showHeatmap() {
  const today = todayLocal();
  const currentYear = Number(today.slice(0, 4));

  // Skip damaged entries, and those dated in the future
  const usable = oldestFirst().filter((entry) => isRealDate(entry.date) && entry.date <= today &&
    Number.isFinite(entry.amount) && Number.isFinite(entry.previousBalance ?? 0));
  byId("heatmap-content").hidden = usable.length === 0;
  byId("heatmap-empty").hidden = usable.length > 0;
  byId("heatmap").replaceChildren();
  byId("heatmap-details").textContent = "";
  if (usable.length === 0) return;

  // The year menu, newest first
  const firstYear = Number(usable[0].date.slice(0, 4));
  if (heatmapYear !== null && (heatmapYear < firstYear || heatmapYear >= currentYear)) heatmapYear = null;
  const year = heatmapYear ?? currentYear;
  const menu = byId("heatmap-year");
  menu.replaceChildren();
  for (let option = currentYear; option >= firstYear; option--) menu.add(new Option(option, option));
  menu.value = year;

  // One row for each product that had started by this year, highest balance first
  const rows = Object.entries(groupByProduct(usable))
    .map(([product, list]) => ({ product, months: monthBalances(list, year, today) }))
    .filter((row) => row.months.some((month) => month !== null));
  const latest = (row) => row.months.findLast((month) => month !== null).balance;
  rows.sort((a, b) => latest(b) - latest(a) || a.product.localeCompare(b.product));

  const heading = makeGridPart("row", "heat-row heat-heading");
  heading.appendChild(makeGridPart("columnheader", "heat-name", "Product"));
  MONTH_NAMES.forEach((name) => {
    const cell = makeGridPart("columnheader", "", name[0]);
    cell.setAttribute("aria-label", name);
    heading.appendChild(cell);
  });
  byId("heatmap").appendChild(heading);

  rows.forEach(({ product, months }) => {
    const row = makeGridPart("row", "heat-row");
    const name = makeGridPart("rowheader", "heat-name", product);
    name.title = product; // long names are shortened on screen
    row.append(name, ...months.map((data, month) => makeSquare(product, year, month, data)));
    byId("heatmap").appendChild(row);
  });
  byId("heatmap").querySelector("button").tabIndex = 0; // Tab enters the grid here
  showHeatmapLegend();
}

function showHeatmapLegend() {
  // Whole dollars stay short, and limits such as $4,999.99 stay exact
  const short = (value) => Number.isInteger(value) ? wholeDollars.format(value) : money.format(value);
  const labels = ["$0 or less", ...HEATMAP_LIMITS.map((limit, index) => {
    const end = HEATMAP_LIMITS[index + 1];
    return end ? `${short(limit)} to ${short(end - 0.01)}` : `${short(limit)} or more`;
  })];
  const items = labels.map((label, level) => ({ label, className: `heat level-${level}` }));
  items.push({ label: "Dot: no entry that month, last known balance", className: "heat level-1 carried" });
  byId("heatmap-legend").replaceChildren(...items.map(({ label, className }) => {
    const item = makeElement("span", undefined, "heat-key");
    item.append(makeElement("span", "", className), label);
    return item;
  }));
}

byId("heatmap-year").addEventListener("change", (event) => {
  heatmapYear = Number(event.target.value);
  showHeatmap();
});

// Arrow keys move between squares, and skip the blank ones
byId("heatmap").addEventListener("keydown", (event) => {
  const square = event.target.closest("button");
  if (!square) return;
  const inRow = [...square.closest(".heat-row").querySelectorAll("button")];
  const inColumn = [...byId("heatmap").querySelectorAll(`button[data-month="${square.dataset.month}"]`)];
  const next = {
    ArrowRight: inRow[inRow.indexOf(square) + 1],
    ArrowLeft: inRow[inRow.indexOf(square) - 1],
    ArrowDown: inColumn[inColumn.indexOf(square) + 1],
    ArrowUp: inColumn[inColumn.indexOf(square) - 1],
    Home: inRow[0],
    End: inRow[inRow.length - 1]
  };
  if (!(event.key in next)) return;
  event.preventDefault(); // do not scroll the page
  if (!next[event.key]) return;
  selectSquare(next[event.key]);
  next[event.key].focus();
});

// ---------- Overview ----------

// What a new user does first. Each step is { text, note, isDone, view, partId }.
function getFirstSteps() {
  return [
    { text: "Fill in your profile", note: "Province, pay, monthly expenses and employer match.", isDone: profile !== null, view: "profile", partId: "profile-form" },
    { text: "Set your retirement goals", note: "Your age, target amount and inflation rate.", isDone: goals !== null, view: "profile", partId: "goal-form" },
    { text: "Add your first account", note: "One contribution or balance, or a statement.", isDone: entries.length > 0, view: "accounts", partId: "entry-form" }
  ];
}

function makeFirstSteps(steps) {
  const card = makeElement("div", undefined, "macro-card first-steps");
  const doneCount = steps.filter((step) => step.isDone).length;
  const list = makeElement("ol");
  const next = steps.find((step) => !step.isDone);
  steps.forEach((step) => {
    const item = makeElement("li", undefined, step.isDone ? "done" : "");
    const text = makeElement("div");
    text.append(makeElement("strong", `${step.isDone ? "✓ " : ""}${step.text}`), makeElement("p", step.isDone ? "Done" : step.note, "hint"));
    item.appendChild(text);
    if (step === next) item.appendChild(makeButton("Start", () => goTo(step.view, step.partId), "small"));
    list.appendChild(item);
  });
  card.append(makeElement("h3", doneCount === 0 ? "Start here" : `Getting started: ${doneCount} of ${steps.length} done`), list);
  return card;
}

// Things to look at, in the same order as the advice. Each one is [text, button, view, partId].
function getAlerts(picture) {
  if (!picture) return [];
  const { deficits, essentials, plan, match, highDebts } = picture;
  const alerts = [];
  if (deficits.length > 0) alerts.push([`${deficits.length} of the next 36 months are short of money, starting in ${monthLabel(deficits[0].month)}.`, "See cash flow", "cash-flow"]);
  if (plan.startingCash < essentials) alerts.push([`Your cash covers less than one month of essentials (${wholeDollars.format(essentials)}).`, "Update accounts", "accounts"]);
  if (match.missed >= 1) alerts.push([`You are missing ${wholeDollars.format(match.missed)} a year of employer match.`, "See match", "profile", "profile-summary"]);
  if (highDebts.length > 0) alerts.push([`${highDebts.length === 1 ? "1 debt has" : `${highDebts.length} debts have`} high interest: ${highDebts.map((debt) => `${debt.label} (${debt.apr}%)`).join(", ")}.`, "See debts", "profile", "debts"]);
  if (profile.monthlyExpenses <= 0) alerts.push(["Your monthly living expenses are $0, so the app cannot tell how much you need for emergencies.", "Fill them in", "profile", "profile-form"]);
  return alerts;
}

// The numbers people look for first (see specs/016/spec.md)
function makeKeyNumbers(picture) {
  // Whole dollars, rounded first so that the three amounts always add up. "|| 0" avoids "-$0".
  const logged = Math.round(getPerformance().total.newest) || 0;
  const owed = Math.round(debts.reduce((total, debt) => total + debt.balance, 0));
  const grid = makeElement("div", undefined, "macro-grid six");
  const addCard = (title, value, note, className = "") => grid.appendChild(makeMacroCard(
    makeElement("h3", title), ...[value].flat().map((text) => makeElement("p", text, `big ${className}`)), makeElement("p", note, "hint")));

  // Cash flow: a shortfall must not look like money left over
  if (!picture) addCard("Left over each month", "—", "Fill in your profile to see this.");
  else {
    const lowest = Math.floor(Math.min(...picture.months.map((item) => item.net - item.bonus)));
    const count = picture.deficits.length;
    addCard(lowest < 0 ? "Short of money" : "Left over each month",
      lowest < 0 ? `⚠ ${wholeDollars.format(-lowest)} a month` : wholeDollars.format(lowest),
      count > 0 ? `In the tightest month. ${count} of the next 36 are short.` : "In the tightest of the next 36 months.", lowest < 0 ? "bad" : "");
  }

  // Growth against inflation
  const { total } = getPerformance();
  if (total.growth === null) {
    addCard("Growth vs. inflation", "—", entries.length > 0 ? "Add a newer balance to measure your growth." : "Add an account to see this.");
  } else {
    const verdict = getVerdict(total);
    addCard("Growth vs. inflation", percent(total.growth), total.inflation === null ? "Save your goals to compare it with inflation."
      : `${verdict.text}. Prices: ${percent(total.inflation)} in the same time.`, verdict.className);
  }

  // Room, one line for each account
  const room = Object.entries(getRoom(todayLocal()));
  addCard("Contribution room left", room.length === 0 ? "—" : room.map(([type, { left, over }]) =>
    over > 0 ? `⚠ ${type} ${wholeDollars.format(over)} over` : `${type} ${wholeDollars.format(Math.floor(left))}`),
  room.length === 0 ? "Add your room in your profile to see this." : "After the deposits you logged.", room.length === 0 ? "" : "line");

  // Debts, and when the last one ends
  const open = picture ? picture.payoffs.filter(({ debt }) => debt.balance > 0) : [];
  const countText = debts.length === 0 ? "No debts added." : `${debts.length} ${debts.length === 1 ? "debt" : "debts"}.`;
  const last = open.map((item) => item.month).sort().pop();
  addCard("Debts", wholeDollars.format(owed), open.length === 0 ? countText
    : open.some((item) => item.count === null) ? `${countText} ⚠ Not every debt gets paid off at today's payments.`
    : `${countText} Paid off by ${monthLabel(last)} at today's payments.`);

  addCard("Accounts", wholeDollars.format(logged), entries.length > 0 ? "Latest balances you logged." : "Nothing logged yet.");
  addCard("Accounts minus debts", wholeDollars.format(logged - owed), "Your home and other property are not included.");
  return grid;
}

function showOverview() {
  const box = byId("overview");
  byId("overview-title").textContent = activeUser && activeUser.name !== "My profile" ? `Overview for ${activeUser.name}` : "Overview";
  const picture = getPicture(todayLocal());
  const steps = getFirstSteps();
  const parts = [];
  if (steps.some((step) => !step.isDone)) parts.push(makeFirstSteps(steps));

  const { steps: planSteps } = getPlan(todayLocal());
  if (planSteps.length > 0) {
    parts.push(makeMacroCard(makeElement("h3", `Your next step, of ${planSteps.length}`),
      makeElement("p", planSteps[0].title, "big"), makeElement("p", planSteps[0].benefit), makeButton("See the full plan", () => goTo("advice"))));
  }

  if (entries.length > 0 || debts.length > 0 || picture) parts.push(makeKeyNumbers(picture));

  const alerts = getAlerts(picture);
  if (picture) {
    parts.push(makeElement("h3", "Things to look at"));
    if (alerts.length === 0) parts.push(makeElement("p", "✅ Nothing urgent in your cash flow, match or debts.", "good"));
    else {
      const list = makeElement("ul", undefined, "alerts");
      alerts.forEach(([text, label, view, partId]) => {
        const item = makeElement("li");
        item.append(makeElement("span", `⚠ ${text}`), makeButton(label, () => goTo(view, partId)));
        list.appendChild(item);
      });
      parts.push(list);
    }
  }

  const targetCard = makeTargetCard();
  if (targetCard) {
    targetCard.append(makeButton("See every year", () => goTo("profile", "yearly-target")));
    parts.push(makeElement("h3", "Yearly target"), targetCard);
  }

  const actions = makeElement("div", undefined, "macro-buttons");
  actions.append(
    makeButton("Add a contribution", () => goTo("accounts", "entry-form"), "secondary"),
    makeButton("Import a statement", () => goTo("accounts", "import"), "secondary"),
    makeButton("Add a debt", () => goTo("profile", "debt-form"), "secondary"));
  parts.push(makeElement("h3", "Quick actions"), actions);
  box.replaceChildren(...parts);
}

function showEverything() {
  // Empty tables would only be clutter for a new user
  byId("performance-card").hidden = entries.length === 0;
  byId("peaks-card").hidden = entries.length === 0;
  if (entries.length === 0) openForm("entry-part"); // the first thing to do in Accounts
  showOpportunities();
  showPerformance();
  showPeaks();
  showHistory();
  showHeatmap();
  showProfileResults();
  showPlan();
  showTarget();
  showRoad();
  showOverview();
}

// ---------- Retirement goals form ----------

// Make sure the retirement age is after the current age
function checkAges() {
  const current = Number(byId("current-age").value);
  const retirement = Number(byId("retirement-age").value);
  byId("retirement-age").setCustomValidity(
    retirement > current ? "" : "Retirement age must be higher than your current age."
  );
}

// Your age today. It was typed on "ageDate", and goes up one each year after that.
// The birthday is not asked, so it can be up to a year behind.
function ageNow(today = todayLocal()) {
  const { currentAge, ageDate } = goals;
  if (!ageDate) return currentAge;
  const years = Number(today.slice(0, 4)) - Number(ageDate.slice(0, 4)) - (today.slice(5) < ageDate.slice(5) ? 1 : 0);
  return currentAge + Math.max(0, years);
}

// Goals saved before 2026-12-31 have no date for the age: start counting today
function dateTheAge() {
  if (!goals || goals.ageDate || damagedKeys.has(GOALS_KEY)) return;
  goals = { ...goals, ageDate: todayLocal() };
  try {
    save(GOALS_KEY, goals, true);
  } catch (error) {
    // No space. It is tried again the next time.
  }
}

byId("current-age").addEventListener("input", checkAges);
byId("retirement-age").addEventListener("input", checkAges);

byId("goal-form").addEventListener("submit", (event) => {
  event.preventDefault(); // stop the page from reloading

  const typedAge = Number(byId("current-age").value);
  // The same age as today keeps its old date, so saving again does not make you younger
  const isSameAge = goals !== null && goals.ageDate && ageNow() === typedAge;
  goals = {
    currentAge: isSameAge ? goals.currentAge : typedAge,
    ageDate: isSameAge ? goals.ageDate : todayLocal(),
    retirementAge: Number(byId("retirement-age").value),
    targetAmount: Number(byId("target-amount").value),
    inflationRate: Number(byId("inflation-rate").value),
    cppMonthly: readNumber("cpp-monthly"),
    canadaYears: readNumber("canada-years")
  };
  save(GOALS_KEY, goals);

  fillGoalsForm(); // closes the form and shows the result below it
  byId("goal-message").textContent = "Goals saved.";
  showEverything(); // the inflation rate may have changed, and the plan uses the goals
  showTargetSuggestion();
  showProfileHints(); // the ages
});

// ---------- Yearly target ----------
//
// An amount to add each year, and how much of it was reached (see specs/013/spec.md).
// The math is in simulator.js.

const TARGET_KEY = "cfw_yearly_target_v1";
const OLD_BALANCE_DAYS = 90; // after this, a balance may no longer be right

// The saved target, or null:
// { goal, name, amount, endYear, startYear, yearlyAmount, growthPct, startBalance, excluded }
let yearlyTarget = null;

function checkTarget(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return ["The yearly target is not valid."];
  const problems = checkFields(value, {
    "goal": ["retirement", "main"],
    "name": optional("text"),
    "amount": optional(numberFrom(0.01, MOST_MONEY)),
    "endYear": numberFrom(1950, 2200),
    "startYear": numberFrom(1950, 2200),
    "yearlyAmount": numberFrom(0.01, MOST_MONEY),
    "growthPct": numberFrom(0, 30),
    "startBalance": optional(numberFrom(-MOST_MONEY, MOST_MONEY)),
    "excluded": (list) => (Array.isArray(list) && list.every((name) => typeof name === "string") ? "" : "must be a list of names")
  }, "Yearly target: ");
  if (problems.length > 0) return problems;
  if (![value.endYear, value.startYear].every(Number.isInteger)) problems.push("Yearly target: the years must be whole numbers.");
  if (value.endYear < value.startYear) problems.push("Yearly target: the goal year is before the first year.");
  if (value.goal === "main" && !value.amount) problems.push("Yearly target: the main goal has no amount.");
  return problems;
}

function thisYear() {
  return Number(todayLocal().slice(0, 4));
}

// The entries of each account, as { product: list }, without damaged or future ones
function getTargetGroups() {
  const today = todayLocal();
  return groupByProduct(oldestFirst().filter((entry) => isRealDate(entry.date) && entry.date <= today &&
    Number.isFinite(entry.amount) && Number.isFinite(entry.previousBalance ?? 0)));
}

function getCountedLists(target) {
  return Object.entries(getTargetGroups()).filter(([product]) => !target.excluded.includes(product)).map(([, list]) => list);
}

// The goal in today's dollars, or null if it is not known yet
function goalAmount(target) {
  return target.goal === "main" ? target.amount : goals?.targetAmount ?? null;
}

// What must be added each year from now on, or null if it cannot be worked out
function getNeeded(target) {
  const amount = goalAmount(target);
  const firstYear = Math.max(target.startYear, thisYear());
  const years = target.endYear - firstYear + 1;
  if (!amount || years < 1) return null;

  const today = todayLocal();
  const lists = getCountedLists(target);
  const results = yearlyResults(lists, target, today);
  // The current year counts from its start. If the first year has not come yet, start from today's balance.
  const opening = results.length > 0 ? lastOf(results).opening
    : target.startBalance ?? toCents(lists.reduce((total, list) => total + yearBalance(list, thisYear(), today), 0));
  // Prices rise until then, so the goal needs more dollars
  const inflation = goals ? goals.inflationRate : DEFAULT_INFLATION;
  const rise = Math.pow(1 + inflation / 100, target.endYear - thisYear());
  return {
    yearly: neededEachYear(opening, amount * rise, target.growthPct, years),
    // In today's dollars, like the goal
    expected: toCents(balanceAfterYears(opening, target.yearlyAmount, target.growthPct, years) / rise),
    inflation, firstYear
  };
}

function goalName(target) {
  return target.goal === "main" ? target.name || "Main goal" : "Retirement goal";
}

// This year's result, with a bar. Null without a target.
function makeTargetCard() {
  if (!yearlyTarget) return null;
  const card = makeElement("div", undefined, "macro-card target-card");
  const results = yearlyResults(getCountedLists(yearlyTarget), yearlyTarget, todayLocal());
  if (results.length === 0) {
    card.append(makeElement("h3", goalName(yearlyTarget)),
      makeElement("p", `Starts on January 1, ${yearlyTarget.startYear}: ${money.format(yearlyTarget.yearlyAmount)} a year.`));
    return card;
  }
  const { year, opening, goal, final, change, reachedPct } = lastOf(results);
  const bar = makeElement("progress");
  bar.max = 100;
  bar.value = Math.min(100, Math.max(0, reachedPct));
  bar.setAttribute("aria-label", `Yearly target for ${year}`);

  let text = `${money.format(final)} now. The target is ${money.format(goal)} by December 31: ${money.format(toCents(goal - final))} to go.`;
  if (reachedPct >= 100) text = `✅ ${money.format(final)} now. This year's target of ${money.format(goal)} is reached.`;
  else if (change < 0) text = `⚠ The balance is ${money.format(-change)} lower than the ${money.format(opening)} the year started with. ` + text;
  card.append(makeElement("h3", `${goalName(yearlyTarget)}: ${year}`),
    makeElement("p", `${Math.max(0, reachedPct)}% reached so far`, "big"), bar, makeElement("p", text));

  const amount = goalAmount(yearlyTarget);
  if (amount) card.append(makeElement("p", `${Math.floor(Math.max(0, final) / amount * 100 + 1e-9)}% of the whole goal of ${money.format(amount)}.`));
  return card;
}

// Everything under "Yearly target" in the Profile
function showTarget() {
  const box = byId("target-result");
  showTargetAccounts();
  showTargetSuggestion();
  if (!yearlyTarget) {
    box.replaceChildren(makeElement("p", "No target yet. Set one below."));
    return;
  }
  const today = todayLocal();
  const parts = [makeTargetCard()];

  // Will this amount be enough?
  const needed = getNeeded(yearlyTarget);
  const amount = goalAmount(yearlyTarget);
  if (!amount) parts.push(makeElement("p", "⚠ Save your retirement goals above to compare this with the amount you need."));
  else if (!needed) parts.push(makeElement("p", `The goal year, ${yearlyTarget.endYear}, has passed. Change the target to plan the next years.`));
  else {
    const isEnough = yearlyTarget.yearlyAmount >= needed.yearly;
    parts.push(makeElement("p", `${isEnough ? "✅" : "⚠"} At ${money.format(yearlyTarget.yearlyAmount)} a year, you could have about ${wholeDollars.format(needed.expected)} by the end of ${yearlyTarget.endYear}, in today's dollars. ` +
      (isEnough ? "That reaches your goal." : `To reach your goal, you need about ${wholeDollars.format(Math.ceil(needed.yearly))} a year from ${needed.firstYear}.`)));
  }

  const groups = getTargetGroups();
  const old = Object.entries(groups).filter(([product, list]) =>
    !yearlyTarget.excluded.includes(product) && daysBetween(lastOf(list).date, today) > OLD_BALANCE_DAYS);
  if (old.length > 0) parts.push(makeElement("p", `⚠ These balances may be old: ${old.map(([product, list]) => `${product} (last logged ${lastOf(list).date})`).join(", ")}. Add today's balance in Accounts for a correct percentage.`));
  if (Object.keys(groups).every((product) => yearlyTarget.excluded.includes(product))) parts.push(makeElement("p", "⚠ No account counts yet. Add a balance in Accounts, or tick an account below."));

  const rows = yearlyResults(getCountedLists(yearlyTarget), yearlyTarget, today).reverse().map((item) => ({ cells: [
    item.isCurrent ? `${item.year} so far` : String(item.year),
    amountCell(`${item.reachedPct >= 100 ? "✅ " : ""}${Math.max(0, item.reachedPct)}%`), // beside the year, so phones show it
    amountCell(money.format(item.final)), amountCell(money.format(item.goal)), amountCell(money.format(item.opening))
  ] }));
  if (rows.length > 0) parts.push(makeTable(["Year", amountHeading("Reached"), amountHeading("Final balance"), amountHeading("Target"), amountHeading("Started with")], rows));
  parts.push(makeElement("p", `Uses ${yearlyTarget.growthPct}% growth a year${needed ? ` and ${needed.inflation}% inflation` : ""}. An estimate, not financial advice.`, "hint"));
  box.replaceChildren(...parts);
}

// ----- The form -----

// One tick for each account. Ticks already changed on screen are kept.
function showTargetAccounts(isNew = false) {
  const box = byId("t-accounts");
  const ticks = new Map(isNew ? [] : [...box.querySelectorAll("input")].map((input) => [input.value, input.checked]));
  const products = Object.keys(getTargetGroups());
  const labels = products.map((product) => {
    const input = makeElement("input");
    input.type = "checkbox";
    input.value = product;
    input.checked = ticks.get(product) ?? (yearlyTarget ? !yearlyTarget.excluded.includes(product) : typeOf(product) !== "Chequing");
    const label = makeElement("label", undefined, "check");
    label.append(input, product);
    return label;
  });
  box.replaceChildren(makeElement("legend", "Accounts that count"),
    ...(labels.length > 0 ? labels : [makeElement("p", "Your accounts appear here after you log a balance.", "hint")]));
}

function fillTargetForm() {
  const target = yearlyTarget;
  const year = thisYear();
  const firstEntry = Object.values(getTargetGroups()).map((list) => Number(list[0].date.slice(0, 4)));
  byId("t-goal").value = target?.goal ?? "retirement";
  byId("t-name").value = target?.name ?? "";
  byId("t-amount").value = target?.amount ?? "";
  byId("t-end").value = target?.endYear ?? (goals ? year + goals.retirementAge - ageNow() : "");
  byId("t-end").max = year + 90;
  byId("t-start").value = target?.startYear ?? year;
  byId("t-start").min = Math.min(year, target?.startYear ?? year, ...firstEntry);
  byId("t-start").max = year + 1;
  byId("t-growth").value = target?.growthPct ?? Math.min(30, Math.max(0, profile?.assumptions.returnPct ?? 5));
  byId("t-opening").value = target?.startBalance ?? "";
  byId("t-yearly").value = target?.yearlyAmount ?? "";
  byId("t-remove").hidden = !target;
  showTargetAccounts(true);
  showTargetSuggestion();
}

// The target as typed in the form. Empty numbers are null.
function readTargetForm() {
  const number = (id) => (byId(id).value === "" ? null : Number(byId(id).value));
  const isMain = byId("t-goal").value === "main";
  const ticks = [...byId("t-accounts").querySelectorAll("input")];
  const shown = ticks.map((input) => input.value);
  return {
    goal: byId("t-goal").value,
    name: isMain ? byId("t-name").value.trim() || null : null,
    amount: isMain ? number("t-amount") : null,
    endYear: number("t-end"),
    startYear: number("t-start"),
    yearlyAmount: number("t-yearly"),
    growthPct: number("t-growth"),
    startBalance: number("t-opening"),
    // Accounts that have no entries now stay left out, in case they come back
    excluded: [...(yearlyTarget?.excluded ?? []).filter((name) => !shown.includes(name)),
      ...ticks.filter((input) => !input.checked).map((input) => input.value)]
  };
}

// The amount to add each year that reaches the goal, for what is typed now
function showTargetSuggestion() {
  const target = readTargetForm();
  const isMain = target.goal === "main";
  document.querySelectorAll(".t-main").forEach((label) => { label.hidden = !isMain; });
  byId("t-amount").required = isMain;
  byId("t-end").min = Math.max(thisYear(), target.startYear ?? 0);

  const box = byId("t-suggest");
  const canStart = Number.isInteger(target.startYear) && target.startYear >= 1950 && target.startYear <= thisYear() + 1;
  byId("t-opening-hint").textContent = canStart && target.startYear <= thisYear()
    ? `Leave blank to use ${money.format(openingBalance(getCountedLists(target), target.startYear, todayLocal(), true))}, from your entries.`
    : "Leave blank to use your entries.";

  if (!goalAmount(target)) {
    box.replaceChildren(makeElement("p", isMain ? "Type the amount of your goal to see how much you need each year." : "Save your retirement goals above to see how much you need each year.", "hint"));
    return;
  }
  const isComplete = canStart && Number.isInteger(target.endYear) && target.endYear <= thisYear() + 90 && target.growthPct !== null && target.growthPct >= 0 && target.growthPct <= 30;
  const needed = isComplete ? getNeeded({ ...target, yearlyAmount: 0 }) : null;
  if (!needed) {
    box.replaceChildren(makeElement("p", "Fill in the years and the growth to see how much you need each year.", "hint"));
    return;
  }
  if (needed.yearly === 0) {
    box.replaceChildren(makeElement("p", "Your balance could reach this goal with growth alone. You can still choose an amount."));
    return;
  }
  const amount = Math.ceil(needed.yearly);
  box.replaceChildren(
    makeElement("p", `To reach ${money.format(goalAmount(target))} in today's dollars by the end of ${target.endYear}, you need about ${wholeDollars.format(amount)} a year (${wholeDollars.format(Math.ceil(amount / 12))} a month).`),
    makeButton(`Use ${wholeDollars.format(amount)}`, () => { byId("t-yearly").value = amount; }));
}

byId("target-form").addEventListener("input", showTargetSuggestion);

byId("target-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const target = readTargetForm();
  const message = byId("target-message");
  const problems = checkTarget(target);
  if (target.goal === "retirement" && !goals) problems.unshift("Save your retirement goals above first, or choose Main goal.");
  if (problems.length > 0) {
    message.textContent = `⚠ ${problems[0]}`;
    return;
  }
  save(TARGET_KEY, target);
  yearlyTarget = target;
  fillTargetForm();
  showEverything();
  byId("target-edit").open = false;
  message.textContent = "Yearly target saved.";
});

byId("t-remove").addEventListener("click", () => {
  if (!window.confirm("Remove the yearly target? Your entries and goals are not changed.")) return;
  save(TARGET_KEY, null);
  yearlyTarget = null;
  fillTargetForm();
  showEverything();
  byId("target-message").textContent = "Yearly target removed.";
});

// ---------- Contribution form ----------

let editingEntryId = null; // the entry being edited, or null when adding a new one

// Show the custom label box only when "Other" is selected
function showCustomLabel() {
  const isCustom = byId("entry-product").value === "custom";
  byId("custom-label").hidden = !isCustom;
  byId("custom-product").required = isCustom;
}
byId("entry-product").addEventListener("change", showCustomLabel);

// Put an entry in the form, so it can be changed
function startEditingEntry(entry) {
  openForm("entry-part");
  editingEntryId = entry.id;
  const options = [...byId("entry-product").options].map((option) => option.value);
  const isCustom = entry.product === "custom" || !options.includes(entry.product);
  byId("entry-product").value = isCustom ? "custom" : entry.product;
  byId("custom-product").value = isCustom ? entry.product : "";
  showCustomLabel();
  byId("entry-date").value = entry.date;
  byId("entry-amount").value = entry.amount;
  byId("entry-balance").value = entry.previousBalance ?? "";

  // Imported withdrawals are negative, and "Balance only" entries are 0
  if (entry.amount <= 0) byId("entry-amount").removeAttribute("min");
  else byId("entry-amount").min = "0.01";
  byId("amount-hint").hidden = entry.amount > 0;
  if (entry.previousBalance < 0) byId("entry-balance").removeAttribute("min"); // an overdraft
  else byId("entry-balance").min = "0";

  byId("entry-title").textContent = "Edit entry";
  byId("entry-submit").textContent = "Save changes";
  byId("entry-cancel").hidden = false;
  byId("entry-message").textContent = "";
  byId("entry-title").scrollIntoView({ block: "center" });
  byId("entry-date").focus({ preventScroll: true });
}

// Go back to adding new entries
function stopEditingEntry() {
  editingEntryId = null;
  byId("entry-form").reset();
  byId("entry-date").value = todayLocal();
  showCustomLabel();
  byId("entry-amount").min = "0.01";
  byId("entry-balance").min = "0";
  byId("amount-hint").hidden = true;
  byId("entry-title").textContent = "Add a contribution";
  byId("entry-submit").textContent = "Add entry";
  byId("entry-cancel").hidden = true;
}

// The two forms in Accounts are hidden until they are needed. Closing one hides it again.
function openForm(id) {
  byId(id).closest(".on-demand").hidden = false;
  byId(id).open = true;
}

["entry-part", "import"].forEach((id) => byId(id).addEventListener("toggle", (event) => {
  if (!event.target.open) event.target.closest(".on-demand").hidden = true;
}));
byId("entry-open").addEventListener("click", () => goTo("accounts", "entry-form"));
byId("import-open").addEventListener("click", () => goTo("accounts", "import"));

byId("entry-cancel").addEventListener("click", () => {
  stopEditingEntry();
  byId("entry-message").textContent = "Nothing was changed.";
});

// "rrsp", "RRSP" and "Rrsp" should all count as the same product
function matchExistingName(name) {
  const options = [...byId("entry-product").options].map((option) => option.value);
  // Skip the entry being edited, so the capitals in its own label can be corrected
  const known = options.concat(entries.filter((entry) => entry.id !== editingEntryId).map((entry) => entry.product));
  return known.find((other) => other !== "custom" && other.toLowerCase() === name.toLowerCase()) || name;
}

byId("entry-form").addEventListener("submit", (event) => {
  event.preventDefault();

  let product = byId("entry-product").value;
  if (product === "custom") {
    product = byId("custom-product").value.trim();
    if (!product) {
      byId("entry-message").textContent = "Please type a custom label.";
      return;
    }
    product = matchExistingName(product);
  }

  const balanceText = byId("entry-balance").value;
  const values = {
    date: byId("entry-date").value,
    product: product,
    amount: Number(byId("entry-amount").value),
    previousBalance: balanceText === "" ? null : Number(balanceText)
  };
  if (values.amount === 0 && values.previousBalance === null) {
    byId("entry-message").textContent = "An amount of 0 needs a previous balance.";
    return;
  }

  if (editingEntryId !== null) {
    const id = editingEntryId;
    // The entry may have been deleted on another device while the form was open
    const wasFound = entries.some((entry) => entry.id === id);
    if (wasFound) {
      entries = entries.map((entry) => (entry.id === id ? { ...entry, ...values } : entry));
      save(ENTRIES_KEY, entries);
    }
    stopEditingEntry();
    byId("entry-message").textContent = wasFound ? "Changes saved." : "This entry no longer exists, so nothing was changed.";
    showEverything();
    return;
  }

  entries.push({ id: Date.now(), ...values });
  save(ENTRIES_KEY, entries);

  // Clear the amounts but keep the date and product for the next entry
  byId("entry-amount").value = "";
  byId("entry-balance").value = "";
  byId("entry-message").textContent = "Entry added.";
  showEverything();
});

// ---------- Import: small helpers ----------
//
// How an import works (see specs/001/spec.md):
//   1. A file or pasted text is turned into "found" rows:
//      { date, text, amount, sign, balance, product, isBalance, isSummary }
//      sign is 1 (money in), -1 (money out) or 0 (not sure yet)
//      balance is what the account was worth AFTER the transaction
//      isSummary marks a closing balance, or an account in a list
//   2. prepareRows() turns those into rows that look like entries.
//   3. You check them in a table, and only then are they saved.

const PRODUCT_WORDS = [
  ["TFSA", /\btfsa\b|tax[- ]free savings/i],
  ["RRSP", /\brr?sp\b|retirement savings plan/i],
  ["FHSA", /\bfhsa\b|first home savings/i],
  ["GIC", /\bgics?\b|guaranteed investment/i],
  ["Chequing", /\bchequing\b|\bchecking\b/i],
  ["Savings", /\bsavings\b/i]
];

const MONEY_IN = /\b(deposit(ed)?|contribut(ion|ed)|added|put|invested|saved|payroll|salary|received|transfer (in|from)|e-?transfer from|credit|refund)\b/i;
const MONEY_OUT = /\b(withdrawal|withdrew|withdrawn|took|spent|purchase|payment|paid|debit|bill|sent|transfer (out|to)|e-?transfer to|cheque|atm)\b/i;
const GROWTH_WORDS = /\b(interest|dividends?|distribution|fees?|service charge)\b/i;
const TRADE_WORDS = /^\W*(buy|sell)\b|\b(bought|sold)\b/i;
const OPENING_WORDS = /\b(opening|previous|starting|beginning|brought forward|balance forward)\b/i;
const BALANCE_WORDS = /\b(balance|(total|market|account|portfolio) value|closing|ending)\b/i;
const IGNORED_WORDS = /\b(total (deposits|withdrawals|credits|debits|fees|assets)|subtotal|limit|minimum|average|year[- ]to[- ]date|net worth|book (value|cost)|contribution room)\b/i;

// Find the product named in some text. Returns "" if there is none.
function guessProduct(text) {
  const found = PRODUCT_WORDS.find(([, pattern]) => pattern.test(text));
  return found ? found[0] : "";
}

// Avoid results such as 0.30000000000000004
function roundCents(value) {
  return Math.round(value * 100) / 100;
}

// ---------- Import: dates and amounts ----------

const MONTH = "(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";
const YEAR = "((?:19|20)\\d{2})";

// The four ways a date can be written
const DATE_PATTERN = new RegExp([
  `\\b${YEAR}[-/.](\\d{1,2})[-/.](\\d{1,2})\\b`,                                          // 2026-12-01
  `\\b${MONTH}\\.?\\s*(\\d{1,2})(?!\\d|[.,]\\d)(?:,?\\s+${YEAR}(?!\\d|[.,]\\d))?`,        // Dec 1, 2026 or Dec 1
  `(?<![\\d.,])(\\d{1,2})[ -]?${MONTH}\\b\\.?(?:[ ,-]+${YEAR}(?!\\d|[.,]\\d))?`,          // 1 Dec 2026 or 01 Dec
  `\\b(\\d{1,2})[-/](\\d{1,2})[-/]${YEAR}\\b`                                             // 12/01/2026
].join("|"), "gi");

// Build "YYYY-MM-DD", or return null if there is no such day
function makeDate(year, month, day) {
  const date = new Date(year, month - 1, day);
  if (date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

// Take the dates out of a line. Returns the dates and the rest of the text.
//   dayFirst   - true if 03/04/2026 means 3 April
//   latestDate - used to work out the year when a date has none
function takeDates(line, dayFirst, latestDate) {
  const dates = [];
  const rest = line.replace(DATE_PATTERN, (match, y1, m1, d1, name2, d2, y2, d3, name3, y3, a4, b4, y4) => {
    let year = Number(y1 || y2 || y3 || y4);
    let month = Number(m1 || (dayFirst ? b4 : a4));
    const day = Number(d1 || d2 || d3 || (dayFirst ? a4 : b4));
    const name = name2 || name3;
    if (name) month = MONTH_NAMES.findIndex((full) => full.slice(0, 3).toLowerCase() === name.slice(0, 3).toLowerCase()) + 1;

    const hasYear = Boolean(year);
    if (!hasYear) {
      // "Dec 20" on a statement that ends in January belongs to the year before
      year = Number(latestDate.slice(0, 4));
      const guess = makeDate(year, month, day);
      if (guess === null || guess > latestDate) year -= 1;
    }

    const date = makeDate(year, month, day);
    if (date === null) return match;
    dates.push({ date, hasYear });
    return " ";
  });
  return { dates, rest };
}

// Look through all the text once, to learn how its dates work
function learnDates(text) {
  const numeric = [...text.matchAll(new RegExp(`\\b(\\d{1,2})[-/](\\d{1,2})[-/]${YEAR}\\b`, "g"))];
  const dayFirst = numeric.some((match) => Number(match[1]) > 12);
  const monthFirst = numeric.some((match) => Number(match[2]) > 12);

  const today = todayLocal();
  const known = takeDates(text, dayFirst, today).dates
    .filter((found) => found.hasYear && found.date <= today)
    .map((found) => found.date)
    .sort();

  return {
    dayFirst,
    unclear: numeric.length > 0 && !dayFirst && !monthFirst,
    latestDate: known.length > 0 ? known[known.length - 1] : today
  };
}

// Finds 1,234.56  -$45.10  ($45.10)  45.10-  $500  but not 4.50% or 100.0000
const AMOUNT_PATTERN = /(?<![\d.,])([-+−]?\(?[-+−]?)(?:\$\s?([-−]?)(\d{1,3}(?:,\d{3})+|\d+)(\.\d{2})?|(\d{1,3}(?:,\d{3})+|\d+)(\.\d{2}))(?!\.?\d|,\d|\s?%)(\)|-(?!\w)|\s?(?:CR|DR|OD)\b)?/g;

// Take the amounts out of some text. sign is 0 when no sign is written.
function takeAmounts(text) {
  const amounts = [];
  const rest = text.replace(AMOUNT_PATTERN, (match, before, inner, a, aCents, b, bCents, after = "") => {
    const value = Number((a || b).replaceAll(",", "") + (aCents || bCents || ""));
    const marks = before + (inner || "") + after;
    let sign = 0;
    if (/[-−(]|DR|OD/.test(marks)) sign = -1;
    else if (/\+|CR/.test(marks)) sign = 1;
    amounts.push({ value, sign });
    return " ";
  });
  return { amounts, rest };
}

// An amount with its sign, for balances. No sign means positive.
function signedValue(amount) {
  return amount.sign === -1 ? -amount.value : amount.value;
}

// ---------- Import: tables (CSV files and Excel cells) ----------

// Split CSV text into rows of cells. Cells in "quotes" may contain the separator.
function splitTable(text, separator) {
  const rows = [[]];
  let cell = "";
  let quoted = false;

  for (let i = 0; i < text.length; i++) {
    const letter = text[i];
    if (quoted) {
      if (letter === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (letter === '"') quoted = false;
      else cell += letter;
    } else if (letter === '"') {
      quoted = true;
    } else if (letter === separator || letter === "\n") {
      rows[rows.length - 1].push(cell.trim());
      cell = "";
      if (letter === "\n") rows.push([]);
    } else {
      cell += letter;
    }
  }
  rows[rows.length - 1].push(cell.trim());
  return rows.filter((row) => row.some((value) => value !== ""));
}

// Read a cell that should be an amount, such as "1,234.5", "-20" or "$5.00"
function cellAmount(text) {
  const clean = (text || "").replace(/[$,\s]/g, "").replace("−", "-");
  if (!/^[-+]?\(?-?\d*\.?\d+\)?-?$/.test(clean)) return null;
  const value = Number(clean.replace(/[-+()]/g, ""));
  return { value, sign: /[-(]/.test(clean) ? -1 : clean.startsWith("+") ? 1 : 0 };
}

// Work out which column holds what. Returns null if there are no headings.
function findColumns(row) {
  const find = (pattern, not) => row.findIndex((cell) => pattern.test(cell) && !(not && not.test(cell)));
  const columns = {
    date: find(/date/i),
    balance: find(/balance|(market|total|account) value/i, /date/i),
    moneyOut: find(/debit|withdraw|money out|funds out|paid out/i),
    moneyIn: find(/credit|deposit|money in|funds in|paid in/i),
    amount: find(/amount|^cad/i),
    account: find(/account type/i)
  };
  const hasMoney = [columns.balance, columns.moneyOut, columns.moneyIn, columns.amount].some((index) => index !== -1);
  return columns.date !== -1 && hasMoney ? columns : null;
}

// Without headings, Canadian banks usually use one of these orders:
//   date, description, amount
//   date, description, money out, money in, (balance)
function guessColumns(row, how) {
  const date = row.findIndex((cell) => takeDates(cell, how.dayFirst, how.latestDate).dates.length > 0);
  if (date === -1) return null;
  let start = row.length;
  while (start > date + 1 && (row[start - 1] === "" || cellAmount(row[start - 1]))) start--;
  const count = row.length - start;
  if (count === 0) return null;
  if (count === 1) return { date, amount: start, moneyOut: -1, moneyIn: -1, balance: -1 };
  return { date, amount: -1, moneyOut: start, moneyIn: start + 1, balance: count > 2 ? start + 2 : -1 };
}

function readTable(text, separator) {
  const how = learnDates(text);
  const rows = splitTable(text, separator);
  const headingAt = rows.findIndex((row) => findColumns(row));
  let columns = headingAt === -1 ? null : findColumns(rows[headingAt]);
  const found = [];

  rows.slice(headingAt + 1).forEach((row) => {
    if (!columns) columns = guessColumns(row, how);
    if (!columns) return;

    const date = takeDates(row[columns.date] || "", how.dayFirst, how.latestDate).dates[0];
    if (!date) return;

    const moneyOut = cellAmount(row[columns.moneyOut]);
    const moneyIn = cellAmount(row[columns.moneyIn]);
    let amount = cellAmount(row[columns.amount]);
    if (moneyOut && moneyOut.value > 0) amount = { value: moneyOut.value, sign: -1 };
    else if (moneyIn && moneyIn.value > 0) amount = { value: moneyIn.value, sign: 1 };
    const balance = cellAmount(row[columns.balance]);
    if (!amount && !balance) return;

    // The description is every cell that is not a date or an amount
    const used = Object.values(columns);
    found.push({
      date: date.date,
      text: row.filter((cell, index) => cell && !used.includes(index)).join(" "),
      amount: amount ? amount.value : 0,
      sign: amount ? amount.sign : 0,
      balance: balance ? signedValue(balance) : null,
      product: guessProduct(row[columns.account] || ""),
      isBalance: !amount || amount.value === 0
    });
  });

  return { found, opening: null, product: "", unclearDates: how.unclear };
}

// ---------- Import: tidying text from phones ----------

const HEADING_WORDS = /^(date|description|details|transactions?|amount|balance|accounts?|type)s?$/i;

// Write a date a number of days before today, such as "Yesterday"
function daysAgo(days) {
  const [year, month, day] = todayLocal().split("-").map(Number);
  const date = new Date(year, month - 1, day - days);
  return makeDate(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

// "I deposited 500 in my TFSA" has no $ sign. Add one, but only if the line is
// clearly about money, so an account number is not read as an amount.
function markPlainAmount(line) {
  const { dates, rest } = takeDates(line, false, todayLocal());
  if (takeAmounts(rest).amounts.length > 0) return line;
  const isAboutMoney = MONEY_IN.test(rest) || MONEY_OUT.test(rest) || BALANCE_WORDS.test(rest) ||
    /\bdollars?\b/i.test(rest) || (dates.length > 0 && guessProduct(rest));
  if (!isAboutMoney) return line;
  const marked = rest.replace(/(?<![\w.,(#*-])(\d{1,3}(?:,\d{3})+|\d+)(?![\w,)]|\.\d|\s?%)(\s*dollars?\b)?/i, " $$$1 ");
  return marked === rest ? line : [...dates.map((found) => found.date), marked].join(" ");
}

// Copied tables often lose their rows: first every date, then every name, then every
// amount. If the counts match, put the rows back together.
function joinColumns(lines) {
  const kindOf = (line) => {
    const { dates, rest } = takeDates(line, false, todayLocal());
    const { amounts, rest: words } = takeAmounts(rest);
    if (/[a-z]/i.test(words)) return amounts.length > 0 || dates.length > 0 ? "mixed" : "label";
    if (amounts.length === 1 && dates.length === 0) return "amount";
    return dates.length === 1 && amounts.length === 0 ? "date" : "mixed";
  };
  // Group neighbouring lines of the same kind, without column headings
  const groups = [];
  lines.filter((line) => !HEADING_WORDS.test(line)).forEach((line) => {
    const kind = kindOf(line);
    const group = groups[groups.length - 1];
    if (group && group.kind === kind) group.lines.push(line);
    else groups.push({ kind, lines: [line] });
  });

  let isJoined = false;
  const result = [];
  groups.forEach((group, index) => {
    const labels = groups[index - 1];
    const dates = groups[index - 2];
    const isAfterLabels = group.kind === "amount" && labels && labels.kind === "label";
    const hasDates = isAfterLabels && dates && dates.kind === "date" && dates.lines.length > 1;
    const count = hasDates ? dates.lines.length : group.lines.length;
    const names = isAfterLabels ? labels.lines.slice(-count) : [];
    // The amounts may be followed by the same number of balances
    const isMatch = names.length === count && count > 1 && (hasDates
      ? [count, count * 2].includes(group.lines.length)
      : names.every((name) => guessProduct(name)) || (count > 2 && labels.lines.length === count));
    if (!isMatch) {
      result.push(...group.lines);
      return;
    }
    // Replace the separate dates and names with complete rows
    result.splice(result.length - (hasDates ? labels.lines.length + count : count));
    if (hasDates) result.push(...labels.lines.slice(0, -count));
    names.forEach((name, row) => result.push([hasDates ? dates.lines[row] : "", name, group.lines[row], group.lines[row + count] ?? ""].join(" ").trim()));
    isJoined = true;
  });
  return isJoined ? result : lines;
}

// Some apps show the date under each transaction, not above it. Returns the lines
// with every date moved above its transaction, and whether the order is unclear.
function moveDatesUp(lines) {
  const isDate = (line) => {
    const { dates, rest } = takeDates(line, false, todayLocal());
    return dates.length === 1 && !/[a-z\d]/i.test(rest);
  };
  const hasAmount = (line) => takeAmounts(takeDates(line, false, todayLocal()).rest).amounts.length > 0;
  // The balance at the top of the screen is not a transaction
  const isMovement = (line, index) => hasAmount(line) && !BALANCE_WORDS.test(`${lines[index - 1] ?? ""} ${line}`);

  const firstDate = lines.findIndex(isDate);
  const firstMovement = lines.findIndex(isMovement);
  if (firstDate === -1 || firstMovement === -1 || firstMovement > firstDate) return { lines, isUnclear: false };

  // An amount comes before the first date. Cut the text after each date.
  const blocks = [[]];
  lines.forEach((line) => {
    blocks[blocks.length - 1].push(line);
    if (isDate(line)) blocks.push([]);
  });
  const isDateLast = blocks.pop().length === 0;
  if (!isDateLast || !blocks.every((block) => block.some(hasAmount))) return { lines, isUnclear: true };
  return { lines: blocks.flatMap((block) => [block[block.length - 1], ...block.slice(0, -1)]), isUnclear: false };
}

function tidyLines(text) {
  const tidy = text.split("\n").map((line) => line
    .replace(/\bCA?\$/g, "$")
    .replace(/([a-z]{3}\.? \d{1,2}),(?=(19|20)\d\d\b)/gi, "$1, ") // "Dec 12,2026"
    .replace(/(\d)\s*CAD\b/g, "$1").replace(/\bCAD\s*(?=[-+]?\$?\s*\d)/g, "")
    .replace(/([-+−])\s+(?=\$)/g, "$1")
    .replace(/^\s*(mon|tues?|wed(nes)?|thu(rs)?|fri|sat(ur)?|sun)(day)?\b[,.]?\s*/i, "")
    .replace(/^\s*today\b/i, todayLocal()).replace(/^\s*yesterday\b/i, daysAgo(1))
    .trim()).filter(Boolean);
  const { lines, isUnclear } = moveDatesUp(tidy.map(markPlainAmount));
  return { lines: joinColumns(lines), isUnclear };
}

// ---------- Import: lines of text (PDF files and screenshots) ----------

function readLines(original) {
  const { lines, isUnclear: hasUnclearOrder } = tidyLines(original);
  const how = learnDates(lines.join("\n"));
  const found = [];
  const products = new Set(); // products named outside the transactions
  let opening = null;
  let currentDate = null; // many statements print the date once for several rows
  let waiting = [];       // lines without an amount, which may describe the next one
  let last = null;        // the row just read, if its balance may be on the next line

  lines.forEach((line) => {
    const { dates, rest } = takeDates(line, how.dayFirst, how.latestDate);
    const { amounts, rest: words } = takeAmounts(rest);
    const ownLabel = /[a-z]/i.test(words) ? words.replace(/\s+/g, " ").trim() : "";

    // Two dates and no amount is a statement period, not a transaction
    if (dates.length === 1 || (dates.length > 1 && amounts.length > 0)) currentDate = dates[0].date;

    if (amounts.length === 0) {
      if (ownLabel) {
        waiting = [...waiting, ownLabel].slice(-3);
        // "Transfer to savings" names another account, not this one
        const isMovement = MONEY_IN.test(ownLabel) || MONEY_OUT.test(ownLabel);
        if (guessProduct(ownLabel) && !isMovement) products.add(guessProduct(ownLabel));
        last = null;
      }
      return;
    }

    const newest = amounts[amounts.length - 1];
    if (!ownLabel && dates.length === 0 && last) {
      last.balance = signedValue(newest);
      last = null;
      return;
    }

    const label = ownLabel || waiting.join(" ");
    waiting = [];
    last = null;
    if (!label || IGNORED_WORDS.test(label)) return;

    const product = guessProduct(label);
    const isMovement = MONEY_IN.test(label) || MONEY_OUT.test(label);

    if (OPENING_WORDS.test(label) && !isMovement) {
      if (opening === null) opening = signedValue(newest);
    } else if (BALANCE_WORDS.test(label) || (product && dates.length === 0 && !isMovement && !GROWTH_WORDS.test(label))) {
      // "Closing balance $900.00", or an account in a list: "TFSA $12,000.00"
      if (product) products.add(product);
      found.push({
        date: dates.length > 0 ? dates[0].date : how.latestDate,
        text: label, amount: 0, sign: 0, balance: signedValue(newest), product, isBalance: true, isSummary: true
      });
    } else if (currentDate || isMovement) {
      const hasBalance = amounts.length > 1;
      const amount = hasBalance ? amounts[amounts.length - 2] : newest;
      const row = {
        date: currentDate || todayLocal(), hasNoDate: !currentDate, hasUnclearOrder,
        text: label, amount: amount.value, sign: amount.sign,
        balance: hasBalance ? signedValue(newest) : null, isBalance: false,
        product: /transfer/i.test(ownLabel) ? "" : guessProduct(ownLabel)
      };
      found.push(row);
      if (!hasBalance) last = row;
    }
  });

  return {
    found: removeExtraBalances(found),
    opening,
    product: products.size === 1 ? [...products][0] : "",
    unclearDates: how.unclear
  };
}

// Statements often repeat the same balance. Keep one per product,
// and none if the transactions already show their own balances.
function removeExtraBalances(found) {
  const moves = found.filter((row) => !row.isBalance);
  const balances = found.filter((row) => row.isBalance);
  const hasNamed = balances.some((row) => row.product);
  const kept = [];

  // Prefer a closing balance over any other kind
  const isClosing = (row) => /closing|ending/i.test(row.text);
  balances.sort((a, b) => isClosing(b) - isClosing(a)).forEach((row) => {
    if (moves.some((move) => move.balance !== null)) return;
    if (hasNamed && !row.product && moves.length === 0) return; // a total of several accounts
    if (!kept.some((other) => other.product === row.product)) kept.push(row);
  });
  return [...moves, ...kept];
}

// ---------- Import: from "found" rows to entries ----------

function prepareRows(result) {
  // Closing balances and account lists go last, after the transactions
  const moves = result.found.filter((row) => !row.isSummary);
  const summaries = result.found.filter((row) => row.isSummary);

  // Put the oldest first. Many banks list the newest first.
  if (moves.length > 1 && moves[0].date > moves[moves.length - 1].date) moves.reverse();
  moves.sort((a, b) => a.date.localeCompare(b.date)); // keeps the order within a day

  // If some amounts have a minus sign, the ones without it are money in
  const usesMinus = moves.some((row) => row.sign === -1);
  let lastBalance = result.opening;

  return [...moves, ...summaries].map((row, index) => {
    const notes = [];
    let include = true;
    let sign = row.sign;
    let amount = 0;
    let previousBalance = row.balance;

    if (!row.isBalance) {
      // The change in the balance is the best proof of the direction
      const change = row.balance !== null && lastBalance !== null ? roundCents(row.balance - lastBalance) : null;
      if (change !== null && Math.abs(change) === row.amount) sign = Math.sign(change);
      else if (sign === 0 && usesMinus) sign = 1;
      else if (sign === 0 && MONEY_IN.test(row.text) !== MONEY_OUT.test(row.text)) sign = MONEY_IN.test(row.text) ? 1 : -1;

      if (GROWTH_WORDS.test(row.text)) {
        // Interest is growth, so save only the new balance
        notes.push("Interest, dividend or fee: counted as growth.");
        if (row.balance === null) {
          include = false;
          notes.push("No balance shown, so there is nothing to save.");
        }
      } else {
        amount = sign === -1 ? -row.amount : row.amount;
        if (row.balance !== null) previousBalance = roundCents(row.balance - amount);
        else if (index === 0) previousBalance = result.opening;

        if (sign === 0) {
          include = false;
          notes.push("Money in or out? Add a minus sign for money out, then tick it.");
        }
        if (TRADE_WORDS.test(row.text)) {
          include = false;
          notes.push("Looks like a trade inside the account, not a contribution.");
        }
      }
      if (row.balance !== null) lastBalance = row.balance;
      else if (lastBalance !== null && sign !== 0) lastBalance = roundCents(lastBalance + sign * row.amount);
    }

    if (row.hasNoDate) {
      include = false;
      notes.push("No date found, so today is used. Check it, then tick the row.");
    }

    if (row.hasUnclearOrder && !row.hasNoDate) {
      include = false;
      notes.push("The date may belong to another row. Check it, then tick the row.");
    }

    if (/\bUSD\b|US\$/.test(row.text)) {
      include = false;
      notes.push("Looks like US dollars. Convert it to CAD first.");
    }

    return { include, date: row.date, product: row.product || result.product, amount, previousBalance, text: row.text, notes };
  });
}

function isAlreadySaved(row) {
  return entries.some((entry) =>
    entry.date === row.date && entry.amount === row.amount &&
    entry.product.toLowerCase() === row.product.toLowerCase() &&
    (row.amount !== 0 || entry.previousBalance === row.previousBalance));
}

// ---------- Import: reading PDF files ----------
//
// A PDF is a list of numbered "objects". Pages point to their drawing
// instructions, such as "move to x, y" and "show this text". We follow the
// instructions, remember where each piece of text lands, and then join the
// pieces that sit on the same line.

// One character per byte, so positions in the text match positions in the file
function bytesToText(bytes) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return text;
}

// Unzip data. The browser has this built in.
async function unzip(bytes) {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
  let text = "";
  try {
    for (let part = await reader.read(); !part.done; part = await reader.read()) text += bytesToText(part.value);
  } catch (error) {
    // Some PDFs have extra bytes at the end. Keep what was read.
  }
  return text;
}

async function readPdf(bytes) {
  const file = bytesToText(bytes);
  if (/\/Encrypt\b/.test(file)) throw new Error("This PDF is protected.");
  const objects = await findPdfObjects(file, bytes);
  const fonts = {}; // fonts already read, by object number

  // Get the value written after a /Key. Follows references such as "12 0 R".
  function valueOf(source, key) {
    const match = new RegExp(`/${key}(?![A-Za-z0-9])\\s*`).exec(source || "");
    if (!match) return "";
    const rest = source.slice(match.index + match[0].length);
    const reference = /^(\d+)\s+\d+\s+R\b/.exec(rest);
    if (reference) return objects[reference[1]] ? objects[reference[1]].info : "";
    const [open, close] = rest.startsWith("<<") ? ["<<", ">>"] : ["[", "]"];
    if (!rest.startsWith(open)) return (/^\/?[^\s/<>[\]()]+/.exec(rest) || [""])[0];

    let depth = 0;
    for (let i = 0; i < rest.length; i++) {
      if (rest.startsWith(open, i)) { depth++; i += open.length - 1; }
      else if (rest.startsWith(close, i)) {
        depth--;
        i += close.length - 1;
        if (depth === 0) return rest.slice(0, i + 1);
      }
    }
    return rest;
  }

  const numbersIn = (text) => [...text.matchAll(/(\d+)\s+\d+\s+R\b/g)].map((match) => match[1]);

  // The object number after a /Key, or null
  function referenceOf(source, key) {
    const match = new RegExp(`/${key}\\s+(\\d+)\\s+\\d+\\s+R\\b`).exec(source);
    return match ? match[1] : null;
  }

  // A font tells us which letter each code stands for, and how wide it is
  async function readFont(number) {
    if (fonts[number]) return fonts[number];
    const info = objects[number] ? objects[number].info : "";
    const font = { twoBytes: /\/Subtype\s*\/Type0/.test(info), letters: null, widths: {}, usualWidth: 500 };
    fonts[number] = font;

    const map = objects[referenceOf(info, "ToUnicode")];
    if (map) font.letters = readLetterMap(await map.read());

    if (font.twoBytes) {
      const child = valueOf(info, "DescendantFonts");
      const childNumber = numbersIn(child)[0];
      const childInfo = childNumber ? objects[childNumber].info : child;
      font.usualWidth = Number(valueOf(childInfo, "DW")) || 1000;
      // Written as "first [w w w]" or "first last w"
      for (const match of valueOf(childInfo, "W").slice(1).matchAll(/(\d+)\s*\[([^\]]*)\]|(\d+)\s+(\d+)\s+([\d.]+)/g)) {
        if (match[1]) match[2].trim().split(/\s+/).forEach((width, i) => { font.widths[Number(match[1]) + i] = Number(width); });
        else for (let code = Number(match[3]); code <= Number(match[4]); code++) font.widths[code] = Number(match[5]);
      }
    } else {
      const first = Number(valueOf(info, "FirstChar")) || 0;
      (valueOf(info, "Widths").match(/[\d.]+/g) || []).forEach((width, i) => { font.widths[first + i] = Number(width); });
    }
    return font;
  }

  // Follow drawing instructions and collect pieces of text with their position
  async function collectText(content, resources, startMatrix, pieces, depth) {
    const fontList = valueOf(resources, "Font");
    const saved = [];
    let page = startMatrix;            // position of the page
    let line = [1, 0, 0, 1, 0, 0];     // start of the current line
    let cursor = line;                 // where the next letter goes
    let font = null;
    let size = 1, leading = 0, letterGap = 0, wordGap = 0, stretch = 1;
    let values = [];                   // values waiting for their instruction

    const moveLine = (x, y) => { line = combine([1, 0, 0, 1, x, y], line); cursor = line; };

    function show(codes) {
      if (!font) return;
      const step = font.twoBytes ? 2 : 1;
      let text = "", width = 0;
      for (let i = 0; i + step <= codes.length; i += step) {
        const code = step === 2 ? codes.charCodeAt(i) * 256 + codes.charCodeAt(i + 1) : codes.charCodeAt(i);
        if (font.letters && font.letters[code] !== undefined) text += font.letters[code];
        else if (step === 1) text += new TextDecoder("windows-1252").decode(new Uint8Array([code]));
        width += (font.widths[code] ?? font.usualWidth) / 1000 * size + letterGap + (step === 1 && code === 32 ? wordGap : 0);
      }
      const start = combine(cursor, page);
      cursor = combine([1, 0, 0, 1, width * stretch, 0], cursor);
      const end = combine(cursor, page);
      pieces.push({ x: start[4], y: start[5], endX: end[4], size: Math.hypot(start[0], start[1]) * size, text });
    }

    const tokens = content.match(/\((?:\\[\s\S]|[^\\()]|\((?:\\[\s\S]|[^\\()])*\))*\)|<<|>>|<[0-9A-Fa-f\s]*>|\[|\]|\/[^\s/[\]()<>]*|[-+]?\d*\.?\d+|[A-Za-z'"][A-Za-z0-9*'"]*/g) || [];
    for (const token of tokens) {
      if (/^[-+.\d]/.test(token)) { values.push(Number(token)); continue; }
      if (token[0] === "/" ) { values.push(token.slice(1)); continue; }
      if (token[0] === "(" || (token[0] === "<" && token !== "<<")) { values.push({ codes: readPdfString(token) }); continue; }
      if (/^[[\]<>]/.test(token)) continue;

      if (token === "q") saved.push([page, font, size, leading, letterGap, wordGap, stretch]);
      else if (token === "Q" && saved.length > 0) [page, font, size, leading, letterGap, wordGap, stretch] = saved.pop();
      else if (token === "cm") page = combine(values.slice(-6), page);
      else if (token === "BT") line = cursor = [1, 0, 0, 1, 0, 0];
      else if (token === "Tf") {
        const number = referenceOf(fontList, values[0]);
        font = number ? await readFont(number) : null;
        size = values[1];
      }
      else if (token === "Tm") line = cursor = values.slice(-6);
      else if (token === "Td") moveLine(values[0], values[1]);
      else if (token === "TD") { leading = -values[1]; moveLine(values[0], values[1]); }
      else if (token === "T*") moveLine(0, -leading);
      else if (token === "TL") leading = values[0];
      else if (token === "Tc") letterGap = values[0];
      else if (token === "Tw") wordGap = values[0];
      else if (token === "Tz") stretch = values[0] / 100;
      else if (token === "Tj" || token === "TJ" || token === "'" || token === '"') {
        if (token === '"') { wordGap = values[0]; letterGap = values[1]; values = values.slice(2); }
        if (token === "'" || token === '"') moveLine(0, -leading);
        values.forEach((value) => {
          if (typeof value === "number") cursor = combine([1, 0, 0, 1, -value / 1000 * size * stretch, 0], cursor);
          else if (value.codes !== undefined) show(value.codes);
        });
      }
      else if (token === "Do" && depth < 5) {
        // A drawing inside the drawing
        const inner = objects[referenceOf(valueOf(resources, "XObject"), values[0])];
        if (inner && /\/Subtype\s*\/Form/.test(inner.info)) {
          const matrix = (valueOf(inner.info, "Matrix").match(/[-\d.]+/g) || [1, 0, 0, 1, 0, 0]).map(Number);
          await collectText(await inner.read(), valueOf(inner.info, "Resources") || resources, combine(matrix, page), pieces, depth + 1);
        }
      }
      values = [];
    }
  }

  // Walk through the page tree, so that pages come out in reading order
  const lines = [];
  async function readPages(number, parentResources, depth) {
    const info = objects[number] ? objects[number].info : "";
    const resources = valueOf(info, "Resources") || parentResources;
    if (/\/Type\s*\/Pages\b/.test(info) && depth < 20) {
      for (const child of numbersIn(valueOf(info, "Kids"))) await readPages(child, resources, depth + 1);
      return;
    }
    const direct = referenceOf(info, "Contents");
    // Contents is one drawing, or a list of drawings
    const parts = direct && objects[direct] && objects[direct].read ? [direct] : numbersIn(valueOf(info, "Contents"));
    let content = "";
    for (const part of parts) if (objects[part] && objects[part].read) content += await objects[part].read() + "\n";
    const pieces = [];
    await collectText(content, resources, [1, 0, 0, 1, 0, 0], pieces, 0);
    lines.push(...joinPieces(pieces));
  }

  const catalog = Object.values(objects).filter((object) => /\/Type\s*\/Catalog\b/.test(object.info)).pop();
  const root = catalog && referenceOf(catalog.info, "Pages");
  if (root) await readPages(root, "", 0);
  return lines.join("\n");
}

// Combine two positions (each one is a PDF "matrix" of six numbers)
function combine(a, b) {
  return [
    a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3],
    a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
    a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]
  ];
}

// Find every object: { info: its description, read(): its unzipped content }
async function findPdfObjects(file, bytes) {
  const objects = {};
  const finder = /(\d+)\s+\d+\s+obj\b/g;

  for (let match = finder.exec(file); match; match = finder.exec(file)) {
    const start = finder.lastIndex;
    let end = file.indexOf("endobj", start);
    if (end === -1) end = file.length;
    const streamAt = file.indexOf("stream", start);
    if (streamAt === -1 || streamAt > end) {
      objects[match[1]] = { info: file.slice(start, end) };
      finder.lastIndex = end;
      continue;
    }

    const info = file.slice(start, streamAt);
    let dataStart = streamAt + "stream".length;
    if (file[dataStart] === "\r") dataStart++;
    if (file[dataStart] === "\n") dataStart++;
    const length = /\/Length\s+(\d+)(?!\s+\d+\s+R)\b/.exec(info);
    let dataEnd = length ? dataStart + Number(length[1]) : -1;
    if (dataEnd === -1 || !file.slice(dataEnd, dataEnd + 12).includes("endstream")) dataEnd = file.indexOf("endstream", dataStart);
    if (dataEnd === -1) dataEnd = file.length;

    objects[match[1]] = {
      info,
      read: async () => {
        if (/\/FlateDecode/.test(info)) return unzip(bytes.subarray(dataStart, dataEnd));
        return /\/Filter/.test(info) ? "" : file.slice(dataStart, dataEnd);
      }
    };
    finder.lastIndex = dataEnd;
  }

  // Newer PDFs pack many small objects inside one zipped object
  for (const pack of Object.values(objects).filter((object) => /\/Type\s*\/ObjStm\b/.test(object.info))) {
    const content = await pack.read();
    const first = Number((/\/First\s+(\d+)/.exec(pack.info) || [])[1]);
    const index = (content.slice(0, first).match(/\d+/g) || []).map(Number); // number, position, number, position...
    for (let i = 0; i < index.length; i += 2) {
      const next = index[i + 3] === undefined ? content.length : first + index[i + 3];
      if (!objects[index[i]]) objects[index[i]] = { info: content.slice(first + index[i + 1], next) };
    }
  }
  return objects;
}

// Read a "ToUnicode" map: which code stands for which letter
function readLetterMap(text) {
  const letters = {};
  const decode = (hex) => (hex.match(/.{4}/g) || []).map((part) => String.fromCharCode(parseInt(part, 16))).join("");

  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const [, code, letter] of block[1].matchAll(/<([^>]+)>\s*<([^>]*)>/g)) letters[parseInt(code, 16)] = decode(letter);
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const [, from, to, start, list] of block[1].matchAll(/<([^>]+)>\s*<([^>]+)>\s*(?:<([^>]*)>|\[([^\]]*)\])/g)) {
      const first = parseInt(from, 16);
      const listed = list === undefined ? null : [...list.matchAll(/<([^>]*)>/g)].map((match) => decode(match[1]));
      for (let code = first; code <= Math.min(parseInt(to, 16), first + 65535); code++) {
        const step = code - first;
        letters[code] = listed ? listed[step] || "" : decode(start.slice(0, -4)) + String.fromCharCode(parseInt(start.slice(-4), 16) + step);
      }
    }
  }
  return letters;
}

// Text is written as (letters) or <hexadecimal codes>
function readPdfString(token) {
  if (token[0] === "<") {
    const hex = token.replace(/[^0-9A-Fa-f]/g, "");
    return (hex.match(/.{1,2}/g) || []).map((part) => String.fromCharCode(parseInt(part.padEnd(2, "0"), 16))).join("");
  }
  const special = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" };
  return token.slice(1, -1).replace(/\\([0-7]{1,3}|\r?\n|[\s\S])/g, (match, code) => {
    if (/^[0-7]/.test(code)) return String.fromCharCode(parseInt(code, 8) & 255);
    if (/^\r?\n$/.test(code)) return "";
    return special[code] || code;
  });
}

// Join pieces at the same height into lines, from top to bottom
function joinPieces(pieces) {
  const rows = [];
  pieces.filter((piece) => piece.text.trim()).sort((a, b) => b.y - a.y).forEach((piece) => {
    const row = rows[rows.length - 1];
    if (row && row[0].y - piece.y < piece.size * 0.4) row.push(piece);
    else rows.push([piece]);
  });

  return rows.map((row) => {
    row.sort((a, b) => a.x - b.x);
    return row.reduce((text, piece, i) => {
      const gap = i > 0 && piece.x - row[i - 1].endX > piece.size * 0.15;
      return text + (gap ? " " : "") + piece.text;
    }, "");
  });
}

// ---------- Import: reading pictures ----------
//
// Browsers cannot read text in pictures, so this uses Tesseract, the free library
// in the ocr folder. It runs on this device: the picture is never sent anywhere.

let pictureReader = null; // loaded the first time it is needed

function loadPictureReader(showProgress) {
  pictureReader ??= (async () => {
    await new Promise((resolve, reject) => {
      const script = makeElement("script");
      script.src = "ocr/tesseract.min.js";
      script.onload = resolve;
      script.onerror = reject;
      document.head.appendChild(script);
    });
    const folder = new URL("ocr", document.baseURI).href;
    const reader = await Tesseract.createWorker("eng", 1, {
      workerPath: `${folder}/worker.min.js`,
      corePath: `${folder}/tesseract-core-simd-lstm.wasm.js`,
      langPath: folder,
      workerBlobURL: false,
      logger: (step) => showProgress(step)
    });
    // 6 means "one block of text", which keeps a name and its amount on the same line
    await reader.setParameters({ tessedit_pageseg_mode: "6", preserve_interword_spaces: "1" });
    return reader;
  })();
  pictureReader.catch(() => { pictureReader = null; }); // allow another try
  return pictureReader;
}

// Make the picture easier to read: large, grey, and dark text on white
async function preparePicture(file) {
  const picture = await createImageBitmap(file);
  const scale = Math.min(3, Math.max(0.5, 1600 / picture.width), Math.sqrt(16000000 / (picture.width * picture.height)));
  const canvas = makeElement("canvas");
  canvas.width = Math.round(picture.width * scale);
  canvas.height = Math.round(picture.height * scale);
  const pen = canvas.getContext("2d");
  pen.fillStyle = "#fff";
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.drawImage(picture, 0, 0, canvas.width, canvas.height);

  const image = pen.getImageData(0, 0, canvas.width, canvas.height);
  const dots = image.data;
  let total = 0;
  for (let i = 0; i < dots.length; i += 4) {
    const grey = 0.3 * dots[i] + 0.59 * dots[i + 1] + 0.11 * dots[i + 2];
    dots[i] = dots[i + 1] = dots[i + 2] = grey;
    total += grey;
  }
  if (total / (dots.length / 4) < 110) { // dark mode: reverse it
    for (let i = 0; i < dots.length; i += 4) dots[i] = dots[i + 1] = dots[i + 2] = 255 - dots[i];
  }
  pen.putImageData(image, 0, 0);
  return canvas;
}

async function readPicture(file, showText) {
  const reader = await loadPictureReader((step) => {
    const part = `${Math.round((step.progress || 0) * 100)}%`;
    showText(step.status === "recognizing text" ? `Reading the picture… ${part}` : "Getting the text reader ready. The first time can take a minute…");
  });
  const { data } = await reader.recognize(await preparePicture(file));
  // Correct the usual misreadings
  return data.text
    .replace(/\bT[EF]SA\b/g, "TFSA")
    .replace(/§\s*(?=\d)|\bS(?=\d[\d,]*\.\d\d\b)/g, "$");
}

// ---------- Import: form and review table ----------

const PASTE_HELP = "On an iPhone, open it in Photos, hold your finger on the text, tap Select All, then Copy. " +
  "On a Mac, open it in Preview, select the text and copy it. Then paste it in the box below.";
let reviewRows = []; // the rows being checked, with their input fields

function readText(text, fileName) {
  const clean = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").replace(/\u00A0/g, " ");
  const lines = clean.split("\n").filter((line) => line.trim());
  const tabs = lines.filter((line) => line.includes("\t")).length;

  let result = { found: [] };
  if (/\.csv$/i.test(fileName)) {
    const separator = [",", ";", "\t"].find((mark) => lines.length > 0 && lines[lines.length - 1].includes(mark)) || ",";
    result = readTable(clean, separator);
  } else if (tabs >= lines.length / 2) {
    result = readTable(clean, "\t");
  }
  if (result.found.length === 0) result = readLines(clean);
  if (!result.product) result.product = guessProduct(fileName.replace(/[_.]/g, " "));
  showReview(result);
}

function makeInput(type, value, label) {
  const input = makeElement("input");
  input.type = type;
  if (type === "number") input.step = "0.01";
  if (type === "checkbox") input.checked = value;
  else input.value = value ?? "";
  input.setAttribute("aria-label", label);
  return input;
}

function showReview(result) {
  const rows = prepareRows(result);
  if (rows.length === 0) {
    closeReview();
    byId("import-message").textContent = "No amounts were found. Each line needs an amount and what it is for, such as: Deposited $500 in my TFSA on Dec 1, 2026.";
    return;
  }

  reviewRows = rows.map((row, index) => {
    const saved = isAlreadySaved(row);
    if (saved) row.notes.push("Looks already saved.");
    const name = `row ${index + 1}`;
    const fields = {
      include: makeInput("checkbox", row.include && !saved, `Save ${name}`),
      date: makeInput("date", row.date, `Date, ${name}`),
      product: makeInput("text", row.product, `Product, ${name}`),
      amount: makeInput("number", row.amount, `Amount, ${name}`),
      balance: makeInput("number", row.previousBalance, `Previous balance, ${name}`)
    };
    fields.date.max = todayLocal();
    fields.product.setAttribute("list", "product-names");
    fields.product.maxLength = 40;
    return { fields, description: [row.text, ...row.notes].filter(Boolean).join(" — ") };
  });

  // Suggest the usual products, and any custom ones already used
  const names = [...byId("entry-product").options].map((option) => option.value).filter((name) => name !== "custom");
  const uniqueNames = [...new Set([...names, ...entries.map((entry) => entry.product)])];
  byId("product-names").replaceChildren(...uniqueNames.map((name) => {
    const option = makeElement("option");
    option.value = name;
    return option;
  }));

  byId("import-product").value = result.product;
  byId("review-rows").replaceChildren(makeTable(
    ["Save", "Date", "Product", "Amount", "Previous balance", "Found in your file"],
    reviewRows.map(({ fields, description }) => ({
      cells: [fields.include, fields.date, fields.product, fields.amount, fields.balance, description]
    }))
  ));
  byId("review-message").textContent = "";
  byId("import-message").textContent = `${rows.length} ${rows.length === 1 ? "row" : "rows"} found. Nothing is saved yet.` +
    (result.unclearDates ? " Check the dates: they were read as month/day/year." : "");
  byId("review-form").hidden = false;
}

function closeReview() {
  reviewRows = [];
  byId("review-rows").replaceChildren();
  byId("review-form").hidden = true;
  byId("import-file").value = "";
}

byId("import-file").addEventListener("change", async () => {
  const file = byId("import-file").files[0];
  if (!file) return;
  closeReview();

  const message = byId("import-message");
  if (file.type.startsWith("image/")) {
    if (!/^https?:$/.test(location.protocol)) {
      message.textContent = "Pictures can only be read on the website. " + PASTE_HELP;
      return;
    }
    try {
      const text = await readPicture(file, (step) => { message.textContent = step; });
      byId("import-text").value = text.trim(); // so it can be corrected and read again
      readText(text, file.name);
      if (reviewRows.length > 0) message.textContent += " Compare every amount with your picture: some may be misread.";
    } catch (error) {
      message.textContent = "This picture could not be read. " + PASTE_HELP;
    }
    return;
  }
  if (/\.xlsx?$/i.test(file.name)) {
    message.textContent = "Open it in Excel or Numbers, copy the cells and paste them in the box below, or save it as CSV.";
    return;
  }

  message.textContent = "Reading…";
  try {
    const isPdf = /\.pdf$/i.test(file.name);
    readText(isPdf ? await readPdf(new Uint8Array(await file.arrayBuffer())) : await file.text(), file.name);
  } catch (error) {
    message.textContent = "This file could not be read. It may be protected or damaged. " + PASTE_HELP;
  }
});

byId("import-form").addEventListener("submit", (event) => {
  event.preventDefault();
  readText(byId("import-text").value, "");
});

// Changing the product at the top changes every row
byId("import-product").addEventListener("input", () => {
  reviewRows.forEach(({ fields }) => { fields.product.value = byId("import-product").value; });
});

byId("import-cancel").addEventListener("click", () => {
  closeReview();
  byId("import-message").textContent = "Import cancelled. Nothing was saved.";
});

byId("review-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const ticked = reviewRows.filter(({ fields }) => fields.include.checked);
  const message = byId("review-message");
  if (ticked.length === 0) {
    message.textContent = "Tick at least one row to save.";
    return;
  }

  // Each entry needs its own id. Ids also keep the order within one day.
  const firstId = Math.max(Date.now(), ...entries.map((entry) => entry.id + 1));
  const newEntries = ticked.map(({ fields }, index) => ({
    id: firstId + index,
    date: fields.date.value,
    product: matchExistingName(fields.product.value.trim()),
    amount: Number(fields.amount.value),
    previousBalance: fields.balance.value === "" ? null : Number(fields.balance.value)
  }));

  // Save nothing until every ticked row is complete
  const wrong = newEntries.findIndex((entry) =>
    !entry.date || entry.date > todayLocal() || !entry.product || (entry.amount === 0 && entry.previousBalance === null));
  if (wrong !== -1) {
    message.textContent = `Row ${reviewRows.indexOf(ticked[wrong]) + 1} needs a date that is not in the future, a product, and an amount or a balance.`;
    return;
  }

  entries.push(...newEntries);
  save(ENTRIES_KEY, entries);
  closeReview();
  byId("import-text").value = "";
  byId("import-message").textContent = `${newEntries.length} ${newEntries.length === 1 ? "entry" : "entries"} saved.`;
  showEverything();
});

// ---------- Macro & Affordability ----------
//
// Shows the file made by the canadian-macro-affordability skill
// (see specs/002/spec.md). It is information only: nothing here changes
// your entries, goals or growth results.

const INSIGHTS_KEY = "cfw_macro_insights";
const INSIGHTS_FILE = "./data/macro-insights.json";
const INSIGHTS_MAX_DAYS = 45; // older than this shows a warning

const SIGNAL_CATEGORIES = ["Affordability", "Macro", "Stock Market", "Labour"];
const TRENDS = { up: "▲ Up", flat: "▬ Flat", down: "▼ Down" };

// What the file must contain. Each value is a check from the list below,
// or a list of the words that are allowed.
const INSIGHTS_FIELDS = {
  "generatedAt": "date",
  "asOfLabel": "text",
  "overallSignal": ["Defensive", "Balanced", "Growth"],
  "metrics.bocPolicyRate.value": "text",
  "metrics.bocPolicyRate.trend": Object.keys(TRENDS),
  "metrics.bocPolicyRate.nextDecisionDate": "date or Unverified",
  "metrics.bocPolicyRate.t4Impact": "text",
  "metrics.headlineCPI.value": "text",
  "metrics.headlineCPI.trend": Object.keys(TRENDS),
  "metrics.headlineCPI.shelterNote": "text",
  "metrics.realWageSignal.status": ["Lagging", "Keeping Pace", "Outpacing"],
  "metrics.realWageSignal.note": "text",
  "disclaimer": "text"
};
const SIGNAL_FIELDS = {
  "category": SIGNAL_CATEGORIES,
  "headline": "text",
  "impactLevel": PRIORITY_ORDER,
  "t4Decision": "text",
  "sourceName": "text",
  "sourceUrl": "link"
};
const ACTION_FIELDS = {
  "priority": "number",
  "action": "text",
  "account": ["Emergency Fund", "FHSA", "RRSP", "TFSA", "Budget"],
  "reason": "text"
};

// Invented numbers, only for previewing the section. Never saved.
const SAMPLE_INSIGHTS = {
  generatedAt: todayLocal(),
  asOfLabel: "Sample month",
  overallSignal: "Balanced",
  metrics: {
    bocPolicyRate: { value: "9.99%", trend: "up", nextDecisionDate: "Unverified", t4Impact: "Sample: a higher rate makes variable-rate loans cost more." },
    headlineCPI: { value: "8.88%", trend: "down", shelterNote: "Sample: a note about rent, mortgages and groceries." },
    realWageSignal: { status: "Keeping Pace", note: "Sample: wages compared with prices." }
  },
  keySignals: [
    { category: "Affordability", headline: "Sample: groceries cost more", impactLevel: "Medium", t4Decision: "Sample: review your food budget.", sourceName: "Statistics Canada", sourceUrl: "https://www.statcan.gc.ca/en/start" },
    { category: "Macro", headline: "Sample: the policy rate changed", impactLevel: "High", t4Decision: "Sample: check your mortgage renewal date.", sourceName: "Bank of Canada", sourceUrl: "https://www.bankofcanada.ca/" },
    { category: "Stock Market", headline: "Sample: markets moved", impactLevel: "Low", t4Decision: "Sample: keep your long-term plan.", sourceName: "BNN Bloomberg", sourceUrl: "https://www.bnnbloomberg.ca/" },
    { category: "Labour", headline: "Sample: hiring slowed", impactLevel: "Medium", t4Decision: "Sample: check your emergency fund.", sourceName: "Statistics Canada", sourceUrl: "https://www.statcan.gc.ca/en/start" }
  ],
  recommendedActions: [
    { priority: 1, action: "Sample: build your cushion", account: "Emergency Fund", reason: "Sample: it covers surprises." },
    { priority: 2, action: "Sample: get your employer match", account: "RRSP", reason: "Sample: a match is extra pay." }
  ],
  disclaimer: "Sample data with invented numbers. Not financial advice."
};

let insights = null;          // the insights on screen
let insightsAreSample = false;
let signalFilter = "All";

// ----- Checking the file -----

function isRealDate(text) {
  if (typeof text !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const [year, month, day] = text.split("-").map(Number);
  return makeDate(year, month, day) === text;
}

// Returns what is wrong with a value, or "" if it is fine.
// A rule is a word, a list of allowed words, or a function that does the check.
function findProblem(value, rule) {
  if (typeof rule === "function") return rule(value);
  if (value === undefined || value === null || value === "") return "is missing";
  if (Array.isArray(rule)) return rule.includes(value) ? "" : `must be one of: ${rule.join(", ")}`;
  if (rule === "number") return Number.isFinite(value) ? "" : "must be a number";
  if (typeof value !== "string") return "must be text in quotes";
  if (rule === "link") return /^https?:\/\/\S+$/i.test(value) ? "" : "must be a link that starts with https://";
  if (rule === "date") return isRealDate(value) ? "" : "must be a date like 2026-12-30";
  if (rule === "date or Unverified") return isRealDate(value) || value === "Unverified" ? "" : "must be a date like 2026-12-30, or \"Unverified\"";
  return "";
}

// Check a group of fields. "metrics.headlineCPI.value" means value, inside headlineCPI, inside metrics.
function checkFields(data, fields, place) {
  return Object.entries(fields).flatMap(([path, rule]) => {
    const value = path.split(".").reduce((part, key) => (part ? part[key] : undefined), data);
    const problem = findProblem(value, rule);
    return problem ? [`${place}"${path}" ${problem}.`] : [];
  });
}

// Returns a list of problems. An empty list means the file is good.
function checkInsights(data) {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return ["This is not an insights file. It should start with { and contain \"generatedAt\"."];
  }
  const problems = checkFields(data, INSIGHTS_FIELDS, "");
  [["keySignals", SIGNAL_FIELDS], ["recommendedActions", ACTION_FIELDS]].forEach(([name, fields]) => {
    if (!Array.isArray(data[name]) || data[name].length === 0) {
      problems.push(`"${name}" is missing or empty.`);
      return;
    }
    data[name].forEach((item, index) => problems.push(...checkFields(item, fields, `${name}, item ${index + 1}: `)));
  });
  return problems;
}

// Turn text into insights: { data, problems }
function readInsights(text) {
  if (!text.trim()) return { data: null, problems: ["Choose a file or paste the JSON first."] };
  try {
    const data = JSON.parse(text.replace(/^\uFEFF/, ""));
    return { data, problems: checkInsights(data) };
  } catch (error) {
    return { data: null, problems: ["This is not valid JSON. Check that the whole file was copied, from the first { to the last }."] };
  }
}

// ----- Showing the insights -----

function makeMacroCard(...children) {
  const card = makeElement("div", undefined, "macro-card");
  card.append(...children);
  return card;
}

function showInsightsHeading() {
  const heading = byId("macro-heading");
  heading.replaceChildren();
  byId("macro-open").textContent = insights ? "Update news file" : "Import news file";
  if (!insights) return;

  heading.appendChild(makeElement("strong", `${insights.asOfLabel} `));
  heading.appendChild(makeElement("span", `Overall signal: ${insights.overallSignal}`, "tag strong"));
  heading.appendChild(makeElement("p", `Generated on ${insights.generatedAt}`, "hint"));

  const next = insights.metrics.bocPolicyRate.nextDecisionDate;
  const today = todayLocal();
  const isOld = daysBetween(insights.generatedAt, today) > INSIGHTS_MAX_DAYS || (isRealDate(next) && next < today);
  if (insightsAreSample) {
    heading.appendChild(makeElement("p", "⚠️ Sample data: these numbers are invented and are not saved.", "hint"));
  } else if (isOld) {
    heading.appendChild(makeElement("p", "⚠️ These insights may be out of date. Run the skill again and import the new file.", "hint"));
  }
}

function makeMetricCards() {
  const { bocPolicyRate: rate, headlineCPI: cpi, realWageSignal: wage } = insights.metrics;
  const wageClass = { Lagging: "bad", Outpacing: "good" }[wage.status] || "";

  const grid = makeElement("div", undefined, "macro-grid");
  grid.append(
    makeMacroCard(
      makeElement("h4", "Bank of Canada policy rate"),
      makeElement("p", rate.value, "big"),
      makeElement("p", TRENDS[rate.trend]),
      makeElement("p", `Next decision: ${rate.nextDecisionDate}`, "hint"),
      makeElement("p", rate.t4Impact)
    ),
    makeMacroCard(
      makeElement("h4", "Headline CPI and shelter pressure"),
      makeElement("p", cpi.value, "big"),
      makeElement("p", TRENDS[cpi.trend]),
      makeElement("p", cpi.shelterNote)
    ),
    makeMacroCard(
      makeElement("h4", "Real wage signal"),
      makeElement("span", wage.status, `tag large ${wageClass}`),
      makeElement("p", wage.note)
    )
  );
  return grid;
}

function makeSignalCard(signal) {
  const link = makeElement("a", signal.sourceName);
  link.href = signal.sourceUrl;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  const source = makeElement("p", "Source: ", "hint");
  source.appendChild(link);

  return makeMacroCard(
    makeElement("span", signal.category, "tag"),
    makeElement("span", `${signal.impactLevel} impact`, `priority ${signal.impactLevel.toLowerCase()}`),
    makeElement("h4", signal.headline),
    makeElement("p", signal.t4Decision),
    source
  );
}

function makeSignals() {
  const box = makeElement("div");
  const pills = makeElement("div", undefined, "pills");
  const grid = makeElement("div", undefined, "macro-grid two");
  pills.setAttribute("role", "group");
  pills.setAttribute("aria-label", "Filter key signals by category");

  function showSignals() {
    [...pills.children].forEach((pill) => pill.setAttribute("aria-pressed", String(pill.textContent === signalFilter)));
    const matches = insights.keySignals.filter((signal) => signalFilter === "All" || signal.category === signalFilter);
    grid.replaceChildren(...matches.map(makeSignalCard));
    if (matches.length === 0) grid.appendChild(makeElement("p", "No signals in this category.", "hint"));
  }

  ["All", ...SIGNAL_CATEGORIES].forEach((category) => {
    const pill = makeElement("button", category);
    pill.type = "button";
    pill.addEventListener("click", () => {
      signalFilter = category;
      showSignals();
    });
    pills.appendChild(pill);
  });

  showSignals();
  box.append(makeElement("h3", "Key signals"), pills, grid);
  return box;
}

function makeActions() {
  const box = makeElement("div");
  const grid = makeElement("div", undefined, "macro-grid");
  [...insights.recommendedActions].sort((a, b) => a.priority - b.priority).forEach((action) => {
    grid.appendChild(makeMacroCard(
      makeElement("span", action.account, "tag"),
      makeElement("h4", `${action.priority}. ${action.action}`),
      makeElement("p", action.reason)
    ));
  });
  box.append(makeElement("h3", "Recommended T4 actions"), grid);
  return box;
}

function showInsights() {
  const content = byId("macro-content");
  showInsightsHeading();

  if (insights) {
    content.replaceChildren(makeMetricCards(), makeSignals(), makeActions(), makeElement("p", insights.disclaimer, "hint"));
    return;
  }

  const sampleButton = makeElement("button", "Try with sample data", "secondary");
  sampleButton.type = "button";
  sampleButton.addEventListener("click", () => {
    insightsAreSample = true;
    insights = SAMPLE_INSIGHTS;
    byId("macro-message").textContent = "";
    showInsights();
  });
  content.replaceChildren(
    makeElement("p", "Run the canadian-macro-affordability skill to generate data/macro-insights.json, then import it here."),
    sampleButton
  );
}

// Save good insights and show them
function useInsights(data, isQuiet = false) {
  save(INSIGHTS_KEY, data, isQuiet);
  insights = data;
  insightsAreSample = false;
  signalFilter = "All";
  showInsights();
}

// ----- Import window -----

// Show a title and a list of problems, up to 8
function showProblems(target, title, problems) {
  const list = makeElement("ul");
  problems.slice(0, 8).forEach((problem) => list.appendChild(makeElement("li", problem)));
  if (problems.length > 8) list.appendChild(makeElement("li", `And ${problems.length - 8} more.`));
  target.replaceChildren(makeElement("p", title, "bad"), list);
}

// Check the text in the window and explain the result. Returns the data if it is good.
function checkInsightsText() {
  const { data, problems } = readInsights(byId("macro-text").value);
  const result = byId("macro-check");
  if (problems.length === 0) {
    result.replaceChildren(makeElement("p", `✅ This file is valid (${data.asOfLabel}).`, "good"));
    return data;
  }
  showProblems(result, "Please fix this before importing:", problems);
  return null;
}

byId("macro-open").addEventListener("click", () => {
  byId("macro-form").reset();
  byId("macro-check").replaceChildren();
  byId("macro-dialog").showModal();
});

byId("macro-cancel").addEventListener("click", () => byId("macro-dialog").close());
byId("macro-validate").addEventListener("click", checkInsightsText);
byId("macro-text").addEventListener("input", () => byId("macro-check").replaceChildren());

// Choosing a file puts its text in the box, and checks it right away
byId("macro-file").addEventListener("change", async () => {
  const file = byId("macro-file").files[0];
  if (!file) return;
  try {
    byId("macro-text").value = await file.text();
    checkInsightsText();
  } catch (error) {
    byId("macro-check").replaceChildren(makeElement("p", "This file could not be read. Try pasting its text instead.", "bad"));
  }
});

byId("macro-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const data = checkInsightsText();
  if (!data) return;
  useInsights(data);
  byId("macro-dialog").close();
  byId("macro-message").textContent = "Insights imported.";
});

// ----- Starting up -----

// On a web server, look for the file next to the app. Browsers do not allow
// this when the page is opened by double-click, so we do not try it there.
// Returns a short note for the Update button if the file could not be used.
async function fetchInsights() {
  if (!/^https?:$/.test(location.protocol)) return "";
  try {
    const response = await fetch(INSIGHTS_FILE, { cache: "no-store", signal: AbortSignal.timeout(UPDATE_WAIT) });
    if (response.status === 404) return ""; // this site has no insights file
    if (!response.ok) return "New insights could not be loaded, so the saved ones are shown.";
    const { data, problems } = readInsights(await response.text());
    if (problems.length > 0) return "The new insights file has problems, so the saved ones are shown.";
    // Do not replace newer insights, or a sample or import made while waiting
    if (insightsAreSample || (insights && insights.generatedAt > data.generatedAt)) return "";
    useInsights(data, true);
    return "";
  } catch (error) {
    // No internet or no server: keep what is already on screen
    return "New insights could not be loaded, so the saved ones are shown.";
  }
}

function loadInsights() {
  const saved = load(INSIGHTS_KEY, null);
  return saved && checkInsights(saved).length === 0 ? saved : null;
}

// ---------- Simulator & Ledger: data ----------
//
// See specs/003/spec.md. The calculations are in simulator.js.
// The ledger is separate from the entries in History.

const LEDGER_KEY = "cfw_ledger_v1";
const LEDGER_TABLES = ["dim_tax_rules", "dim_accounts", "dim_products", "fact_transactions", "dim_scenarios"];
const TRANSACTION_TYPES = ["contribution", "withdrawal", "buy", "sell", "dividend"];
const ASSET_CLASSES = ["ETF", "Mutual Fund", "Stock", "Bond", "GIC", "Cash", "Other"];
const TAX_TREATMENTS = {
  "TFSA": "tax_free",
  "RRSP": "tax_deferred",
  "FHSA": "deductible_tax_free",
  "Non-Registered": "taxable",
  "GIC": "taxable",
  "Savings": "taxable"
};

// Room built up since 2009 by someone who was eligible every year (taxtips.ca)
const TFSA_CUMULATIVE = { 2026: 109000, 2027: 116500 };

// U.S. tax on dividends cannot be recovered in these accounts
const US_TAX_TYPES = ["TFSA", "FHSA"];

// The default rules come from TAX_FACTS, so there is only one list of limits to update
function defaultTaxRules() {
  return Object.entries(TAX_FACTS).flatMap(([yearText, facts]) => {
    const year = Number(yearText);
    const rule = (account_type, annual_limit, cumulative_or_lifetime_cap, carryforward_rule) =>
      ({ year, account_type, annual_limit, cumulative_or_lifetime_cap, carryforward_rule, overcontribution_penalty_pct: 1 });
    return [
      rule("TFSA", facts.tfsaLimit, TFSA_CUMULATIVE[year] ?? null, "Unused room carries forward with no time limit."),
      rule("RRSP", facts.rrspLimit, null, "18% of last year's earned income, up to the annual limit. Unused room carries forward."),
      rule("FHSA", facts.fhsaLimit, 40000, "Up to 8000 of unused room carries forward.")
    ];
  });
}

// Keep the saved rules, and add any default year that is missing
function addMissingRules(rules) {
  const missing = defaultTaxRules().filter((rule) =>
    !rules.some((saved) => saved.year === rule.year && saved.account_type === rule.account_type));
  return [...rules, ...missing];
}

function emptyLedger() {
  return { dim_tax_rules: defaultTaxRules(), dim_accounts: [], dim_products: [], fact_transactions: [], dim_scenarios: [] };
}

function isLedgerEmpty() {
  return LEDGER_TABLES.every((table) => table === "dim_tax_rules" || ledger[table].length === 0);
}

// Contribution years start in January, so a plan made later in the year starts next year
function defaultStartYear() {
  const [year, month] = todayLocal().split("-").map(Number);
  return month === 1 ? year : year + 1;
}

// ----- Checking ledger data -----

function numberFrom(min, max) {
  return (value) => (Number.isFinite(value) && value >= min && value <= max ? "" : `must be a number from ${min} to ${max}`);
}

function optional(rule) {
  return (value) => (value === undefined || value === null || value === "" ? "" : findProblem(value, rule));
}

function yesOrNo(value) {
  return typeof value === "boolean" ? "" : "must be true or false";
}

const MOST_MONEY = 1000000000;

const LEDGER_FIELDS = {
  dim_tax_rules: {
    "year": numberFrom(2009, 2100),
    "account_type": ACCOUNT_TYPES,
    "annual_limit": optional(numberFrom(0, MOST_MONEY)),
    "cumulative_or_lifetime_cap": optional(numberFrom(0, MOST_MONEY)),
    "carryforward_rule": optional("text"),
    "overcontribution_penalty_pct": numberFrom(0, 100)
  },
  dim_accounts: {
    "account_id": "text",
    "name": "text",
    "type": ACCOUNT_TYPES,
    "institution": optional("text"),
    "carryforward_room": numberFrom(0, 10000000)
  },
  dim_products: {
    "product_id": "text",
    "ticker": optional("text"),
    "name": "text",
    "asset_class": "text",
    "mer_pct": numberFrom(0, 20),
    "yield_pct": optional(numberFrom(0, 100)),
    "currency": ["CAD", "USD"],
    "us_withholding_risk": yesOrNo
  },
  fact_transactions: {
    "tx_id": "text",
    "account_id": "text",
    "product_id": optional("text"),
    "date": "date",
    "type": TRANSACTION_TYPES,
    "amount": numberFrom(0.01, MOST_MONEY),
    "units": optional(numberFrom(0, MOST_MONEY))
  },
  dim_scenarios: {
    "scenario_id": "text",
    "name": "text",
    "account_id": optional("text"),
    "product_id": optional("text"),
    "overflow_account_type": optional(["Non-Registered"])
  }
};

const LEDGER_IDS = {
  dim_accounts: "account_id",
  dim_products: "product_id",
  fact_transactions: "tx_id",
  dim_scenarios: "scenario_id"
};

function findById(table, id) {
  return ledger[table].find((item) => item[LEDGER_IDS[table]] === id);
}

// Fill in what a scenario left out. Older or shorter files stay usable this way.
function completeScenario(scenario, accounts) {
  const account = accounts.find((item) => item.account_id === scenario.account_id);
  return {
    ...scenario,
    account_id: account ? account.account_id : null,
    product_id: scenario.product_id ?? null,
    account_type: account ? account.type : scenario.account_type,
    carryforward_room: account ? account.carryforward_room : scenario.carryforward_room ?? 0,
    start_year: scenario.start_year ?? defaultStartYear(),
    enforce_room_limits: scenario.enforce_room_limits ?? true
  };
}

// Problems in a list of scenarios. "accounts" are the ones they may point to.
function checkScenarioList(scenarios, accounts) {
  return scenarios.flatMap((scenario, index) => {
    const place = `dim_scenarios, item ${index + 1}: `;
    if (typeof scenario !== "object" || scenario === null) return [`${place}must be an object with { }.`];
    const problems = checkFields(scenario, LEDGER_FIELDS.dim_scenarios, place);
    if (scenario.account_id && !scenario.account_type && !accounts.some((item) => item.account_id === scenario.account_id)) {
      return [...problems, `${place}account "${scenario.account_id}" is not in your ledger. Add the account first, or add "account_type" to the scenario.`];
    }
    if (scenario.enforce_room_limits !== undefined && typeof scenario.enforce_room_limits !== "boolean") {
      problems.push(`${place}"enforce_room_limits" must be true or false.`);
    }
    return [...problems, ...checkScenario(completeScenario(scenario, accounts)).map((problem) => place + problem)];
  });
}

// Returns a list of problems in a complete store. An empty list means it is good.
function checkStore(data) {
  const problems = [];
  LEDGER_TABLES.forEach((table) => {
    if (!Array.isArray(data[table])) problems.push(`"${table}" is missing or is not a list.`);
  });
  if (problems.length > 0) return problems;

  LEDGER_TABLES.filter((table) => table !== "dim_scenarios").forEach((table) => {
    data[table].forEach((item, index) => {
      problems.push(...checkFields(item, LEDGER_FIELDS[table], `${table}, item ${index + 1}: `));
    });
  });
  if (problems.length > 0) return problems;
  problems.push(...checkScenarioList(data.dim_scenarios, data.dim_accounts));
  if (problems.length > 0) return problems;

  // Nothing may appear twice
  Object.entries(LEDGER_IDS).forEach(([table, idName]) => {
    const ids = data[table].map((item) => item[idName]);
    const repeated = ids.find((id, index) => ids.indexOf(id) !== index);
    if (repeated) problems.push(`${table}: "${idName}" ${repeated} is used more than once.`);
  });
  const years = data.dim_tax_rules.map((rule) => `${rule.year} ${rule.account_type}`);
  const repeatedYear = years.find((label, index) => years.indexOf(label) !== index);
  if (repeatedYear) problems.push(`dim_tax_rules: ${repeatedYear} is there more than once.`);
  data.dim_tax_rules.forEach((rule) => {
    if (LIMITED_TYPES.includes(rule.account_type) && !Number.isFinite(rule.annual_limit)) {
      problems.push(`dim_tax_rules: ${rule.year} ${rule.account_type} needs an "annual_limit".`);
    }
  });

  // Links must point to something that exists
  const accountIds = data.dim_accounts.map((item) => item.account_id);
  const productIds = data.dim_products.map((item) => item.product_id);
  data.fact_transactions.forEach((item, index) => {
    const place = `fact_transactions, item ${index + 1}: `;
    if (!accountIds.includes(item.account_id)) problems.push(`${place}account "${item.account_id}" does not exist.`);
    if (item.product_id && !productIds.includes(item.product_id)) problems.push(`${place}product "${item.product_id}" does not exist.`);
    if (["buy", "sell"].includes(item.type) && !item.product_id) problems.push(`${place}a ${item.type} needs a product.`);
  });
  return problems;
}

// ----- Loading and saving -----

function loadLedger() {
  const saved = load(LEDGER_KEY, null);
  if (!saved) return emptyLedger();
  if (typeof saved !== "object" || checkStore({ ...saved }).length > 0) {
    // Keep a copy, so the next save does not wipe data that might be repaired
    try {
      save(`${LEDGER_KEY}_damaged`, saved, true);
    } catch (error) {
      // No space for a copy. The app must still open.
    }
    return emptyLedger();
  }
  return { ...saved, dim_tax_rules: addMissingRules(saved.dim_tax_rules) };
}

let ledger = emptyLedger();

function saveLedger() {
  save(LEDGER_KEY, ledger);
  showLedger();
}

// Make an ID that is not used yet, such as acc_3
function newId(table, prefix) {
  let number = ledger[table].length + 1;
  while (findById(table, `${prefix}_${number}`)) number++;
  return `${prefix}_${number}`;
}

// Invented examples. Their IDs start with "sample_", so they can be removed together.
function sampleLedger() {
  const year = defaultStartYear();
  const date = todayLocal();
  const scenario = (id, name, product_id, mer_pct, monthly_pmt, years) => ({
    scenario_id: id, name, account_id: "sample_tfsa", product_id, initial_pv: 10000, monthly_pmt, years,
    nominal_return_pct: 7, mer_pct, inflation_pct: 2.5, overflow_account_type: "Non-Registered",
    account_type: "TFSA", carryforward_room: 0, start_year: year, enforce_room_limits: true
  });
  return {
    ...emptyLedger(),
    dim_accounts: [
      { account_id: "sample_tfsa", name: "Sample TFSA", type: "TFSA", institution: "Sample Bank", carryforward_room: 0, tax_treatment: "tax_free" },
      { account_id: "sample_rrsp", name: "Sample RRSP", type: "RRSP", institution: "Sample Bank", carryforward_room: 12000, tax_treatment: "tax_deferred" }
    ],
    dim_products: [
      { product_id: "sample_etf", ticker: "SAMPLE-A", name: "Sample low-fee ETF", asset_class: "ETF", mer_pct: 0.2, yield_pct: 1.8, currency: "CAD", us_withholding_risk: false },
      { product_id: "sample_fund", ticker: "SAMPLE-B", name: "Sample mutual fund", asset_class: "Mutual Fund", mer_pct: 2, yield_pct: 1.5, currency: "CAD", us_withholding_risk: false },
      { product_id: "sample_us", ticker: "SAMPLE-C", name: "Sample U.S. dividend ETF", asset_class: "ETF", mer_pct: 0.3, yield_pct: 3, currency: "USD", us_withholding_risk: true }
    ],
    fact_transactions: [
      { tx_id: "sample_tx_1", account_id: "sample_tfsa", product_id: null, date, type: "contribution", amount: 5000, units: null },
      { tx_id: "sample_tx_2", account_id: "sample_tfsa", product_id: "sample_etf", date, type: "buy", amount: 3000, units: 100 },
      { tx_id: "sample_tx_3", account_id: "sample_tfsa", product_id: "sample_us", date, type: "buy", amount: 2000, units: 40 }
    ],
    dim_scenarios: [
      scenario("sample_scn_etf", "Sample: ETF, 0.20% MER", "sample_etf", 0.2, 500, 25),
      scenario("sample_scn_fund", "Sample: mutual fund, 2.00% MER", "sample_fund", 2, 500, 25),
      scenario("sample_scn_over", "Sample: over the TFSA limit", "sample_etf", 0.2, 1000, 10)
    ]
  };
}

function isSample(id) {
  return typeof id === "string" && id.startsWith("sample_");
}

// Remove the samples, but keep a sample account or product that your own transactions use
function removeSampleData() {
  ledger.fact_transactions = ledger.fact_transactions.filter((item) => !isSample(item.tx_id));
  ledger.dim_scenarios = ledger.dim_scenarios.filter((item) => !isSample(item.scenario_id));
  ["dim_accounts", "dim_products"].forEach((table) => {
    const idName = LEDGER_IDS[table];
    ledger[table]
      .filter((item) => isSample(item[idName]) && !ledger.fact_transactions.some((tx) => tx[idName] === item[idName]))
      .forEach((item) => removeLinkedItem(table, item));
  });
}

// Remove an account or product. Scenarios that used it keep a copy of its settings.
function removeLinkedItem(table, item) {
  const idName = LEDGER_IDS[table];
  ledger.dim_scenarios = ledger.dim_scenarios.map((scenario) =>
    (scenario[idName] === item[idName] ? { ...completeScenario(scenario, ledger.dim_accounts), [idName]: null } : scenario));
  ledger[table] = ledger[table].filter((other) => other !== item);
}

// ---------- Simulator & Ledger: accounts, products and transactions ----------

function makeButton(text, onClick, className = "secondary small") {
  const button = makeElement("button", text, className);
  button.type = "button";
  button.addEventListener("click", onClick);
  return button;
}

function amountCell(text) {
  return { text, className: "number" };
}

function amountHeading(text) {
  return { text, className: "number" };
}

function choices(list) {
  return list.map((value) => ({ value, text: value }));
}

function productLabel(product) {
  return product.ticker ? `${product.ticker} (${product.name})` : product.name;
}

// The fields shown when adding or editing. "key" is the name used in the saved data.
const LEDGER_FORMS = {
  dim_accounts: {
    title: "account",
    prefix: "acc",
    fields: () => [
      { key: "name", label: "Name", type: "text" },
      { key: "type", label: "Type", type: "select", options: choices(ACCOUNT_TYPES) },
      { key: "institution", label: "Institution (optional)", type: "text", optional: true },
      { key: "carryforward_room", label: "Unused contribution room ($)", type: "number", start: 0,
        hint: "Unused room from earlier years, from CRA My Account. Do not include the new room for the first year you simulate." }
    ]
  },
  dim_products: {
    title: "product",
    prefix: "prd",
    fields: () => [
      { key: "ticker", label: "Ticker (optional)", type: "text", optional: true },
      { key: "name", label: "Name", type: "text" },
      { key: "asset_class", label: "Asset class", type: "select", options: choices(ASSET_CLASSES) },
      { key: "mer_pct", label: "MER (%)", type: "number", start: 0 },
      { key: "yield_pct", label: "Yield (%, optional)", type: "number", optional: true },
      { key: "currency", label: "Currency", type: "select", options: choices(["CAD", "USD"]) },
      { key: "us_withholding_risk", label: "Pays U.S. dividends (withholding tax risk)", type: "checkbox" }
    ]
  },
  fact_transactions: {
    title: "transaction",
    prefix: "tx",
    fields: () => [
      { key: "date", label: "Date", type: "date", start: todayLocal() },
      { key: "type", label: "Type", type: "select", options: choices(TRANSACTION_TYPES) },
      { key: "account_id", label: "Account", type: "select",
        options: ledger.dim_accounts.map((item) => ({ value: item.account_id, text: item.name })) },
      { key: "product_id", label: "Product (needed to buy or sell)", type: "select", optional: true,
        options: [{ value: "", text: "None (cash)" }, ...ledger.dim_products.map((item) => ({ value: item.product_id, text: productLabel(item) }))] },
      { key: "amount", label: "Amount (CAD)", type: "number" },
      { key: "units", label: "Units (optional)", type: "number", optional: true }
    ]
  }
};

let editing = null; // what the drawer is changing: { table, item, inputs }

function makeSelect(options, value) {
  const select = makeElement("select");
  options.forEach((option) => select.add(new Option(option.text, option.value)));
  if (value !== undefined && value !== null) select.value = value;
  return select;
}

function openDrawer(table, item) {
  const form = LEDGER_FORMS[table];
  const inputs = {};
  const labels = form.fields().map((field) => {
    const value = item ? item[field.key] : field.start;
    let input;
    if (field.type === "select") {
      // Keep an unusual choice that came from an imported file
      const options = value && !field.options.some((option) => option.value === value)
        ? [...field.options, { value, text: value }] : field.options;
      input = makeSelect(options, value);
    } else {
      input = makeElement("input");
      input.type = field.type;
      if (field.type === "number") input.step = "any";
      if (field.type === "checkbox") input.checked = Boolean(value);
      else input.value = value ?? "";
    }
    if (field.type !== "checkbox") input.required = !field.optional;
    inputs[field.key] = input;

    const label = makeElement("label", field.type === "checkbox" ? undefined : field.label, field.type === "checkbox" ? "check" : "");
    label.appendChild(input);
    if (field.type === "checkbox") label.append(field.label);
    if (field.hint) label.appendChild(makeElement("small", field.hint));
    return label;
  });

  editing = { table, item, inputs };
  byId("drawer-title").textContent = `${item ? "Edit" : "Add"} ${form.title}`;
  byId("drawer-fields").replaceChildren(...labels);
  byId("drawer-check").replaceChildren();
  byId("drawer").showModal();
}

byId("drawer-cancel").addEventListener("click", () => byId("drawer").close());

byId("drawer-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const { table, item, inputs } = editing;
  const form = LEDGER_FORMS[table];
  const idName = LEDGER_IDS[table];
  const record = { ...item, [idName]: item ? item[idName] : newId(table, form.prefix) };

  form.fields().forEach((field) => {
    const input = inputs[field.key];
    if (field.type === "checkbox") record[field.key] = input.checked;
    else if (input.value.trim() === "") record[field.key] = null;
    else record[field.key] = field.type === "number" ? Number(input.value) : input.value.trim();
  });
  if (table === "dim_accounts") record.tax_treatment = TAX_TREATMENTS[record.type];

  const problems = checkFields(record, LEDGER_FIELDS[table], "");
  if (["buy", "sell"].includes(record.type) && !record.product_id) problems.push(`Choose the product you want to ${record.type}.`);
  if (table === "fact_transactions" && record.date > todayLocal()) problems.push("The date cannot be in the future.");
  if (problems.length > 0) {
    showProblems(byId("drawer-check"), "Please fix this before saving:", problems);
    return;
  }

  if (item) ledger[table] = ledger[table].map((other) => (other === item ? record : other));
  else ledger[table].push(record);
  byId("drawer").close();
  byId("ledger-message").textContent = `Saved the ${form.title}.`;
  saveLedger();
});

function deleteLedgerItem(table, item, name) {
  const idName = LEDGER_IDS[table];
  const title = LEDGER_FORMS[table].title;
  const linked = table === "fact_transactions" ? 0 : ledger.fact_transactions.filter((tx) => tx[idName] === item[idName]).length;
  if (linked > 0) {
    byId("ledger-message").textContent = `${name} is used by ${linked} transaction${linked === 1 ? "" : "s"}. Delete or change those first.`;
    return;
  }
  if (!window.confirm(`Delete this ${title}: ${name}? This cannot be undone.`)) return;
  removeLinkedItem(table, item);
  byId("ledger-message").textContent = `Deleted the ${title}.`;
  saveLedger();
}

function makeRowButtons(table, item, name) {
  const buttons = makeElement("div", undefined, "row-buttons");
  const edit = makeButton("Edit", () => openDrawer(table, item));
  const remove = makeButton("Delete", () => deleteLedgerItem(table, item, name), "delete");
  edit.setAttribute("aria-label", `Edit ${name}`);
  remove.setAttribute("aria-label", `Delete ${name}`);
  buttons.append(edit, remove);
  return buttons;
}

// Is a product that pays U.S. dividends used in a TFSA or FHSA? Returns the account types.
function findUsTaxAccounts(product) {
  if (!product.us_withholding_risk) return [];
  const types = ledger.fact_transactions
    .filter((tx) => tx.product_id === product.product_id)
    .map((tx) => findById("dim_accounts", tx.account_id).type);
  return US_TAX_TYPES.filter((type) => types.includes(type));
}

function makeNameWithBadge(name, badge) {
  const box = makeElement("div", name);
  if (badge) {
    const line = makeElement("div");
    line.append(makeElement("span", `⚠ ${badge}`, "tag warning"));
    box.append(line);
  }
  return box;
}

// One heading, "Add" button and table
function makeLedgerTable(table, title, headings, rows, emptyText) {
  const section = makeElement("div");
  const bar = makeElement("div", undefined, "macro-bar");
  const add = makeButton(`Add ${LEDGER_FORMS[table].title}`, () => openDrawer(table, null));
  if (table === "fact_transactions") add.disabled = ledger.dim_accounts.length === 0;
  bar.append(makeElement("h3", title), add);
  section.append(bar, rows.length > 0 ? makeTable(headings, rows) : makeElement("p", emptyText, "hint"));
  return section;
}

function showAccountsAndProducts() {
  const accounts = ledger.dim_accounts.map((item) => ({
    cells: [item.name, item.type, item.institution || "—",
      amountCell(LIMITED_TYPES.includes(item.type) ? money.format(item.carryforward_room) : "No limit"),
      makeRowButtons("dim_accounts", item, item.name)]
  }));

  const products = ledger.dim_products.map((item) => {
    const places = findUsTaxAccounts(item);
    return {
      cells: [item.ticker || "—",
        makeNameWithBadge(item.name, places.length > 0 && `15% U.S. tax in ${places.join(" and ")}`),
        item.asset_class, amountCell(`${item.mer_pct.toFixed(2)}%`),
        amountCell(Number.isFinite(item.yield_pct) ? `${item.yield_pct.toFixed(2)}%` : "—"),
        item.currency, item.us_withholding_risk ? "Yes" : "No",
        makeRowButtons("dim_products", item, item.name)]
    };
  });

  const transactions = [...ledger.fact_transactions].sort((a, b) => b.date.localeCompare(a.date)).map((item) => {
    const account = findById("dim_accounts", item.account_id);
    const product = item.product_id ? findById("dim_products", item.product_id) : null;
    const hasRisk = product && product.us_withholding_risk && US_TAX_TYPES.includes(account.type);
    return {
      cells: [item.date, item.type, account.name,
        makeNameWithBadge(product ? productLabel(product) : "—", hasRisk && "U.S. tax"),
        amountCell(money.format(item.amount)), amountCell(Number.isFinite(item.units) ? String(item.units) : "—"),
        makeRowButtons("fact_transactions", item, `${item.type} on ${item.date}`)]
    };
  });

  byId("ledger-tables").replaceChildren(
    makeLedgerTable("dim_accounts", "Accounts",
      ["Name", "Type", "Institution", amountHeading("Unused room"), ""], accounts, "No accounts yet."),
    makeLedgerTable("dim_products", "Products",
      ["Ticker", "Name", "Asset class", amountHeading("MER"), amountHeading("Yield"), "Currency", "U.S. dividends", ""], products, "No products yet."),
    makeLedgerTable("fact_transactions", "Transactions",
      ["Date", "Type", "Account", "Product", amountHeading("Amount"), amountHeading("Units"), ""], transactions,
      ledger.dim_accounts.length === 0 ? "Add an account first, then its transactions." : "No transactions yet.")
  );
}

// ---------- Simulator & Ledger: tax rules window ----------

let ruleInputs = []; // the rules being edited, with their input fields

function showRules(rules) {
  const smallInput = (value, label, max) => {
    const input = makeInput("number", value ?? "", label);
    input.min = 0;
    input.max = max;
    input.step = "any";
    return input;
  };
  ruleInputs = [...rules].sort((a, b) => a.year - b.year).map((rule) => {
    const name = `${rule.year} ${rule.account_type}`;
    const isLimited = LIMITED_TYPES.includes(rule.account_type);
    const limit = smallInput(rule.annual_limit, `${name} annual limit`, MOST_MONEY);
    limit.required = isLimited;
    return {
      rule, limit,
      cap: smallInput(rule.cumulative_or_lifetime_cap, `${name} total cap`, MOST_MONEY),
      penalty: smallInput(rule.overcontribution_penalty_pct, `${name} penalty`, 100)
    };
  });
  byId("rules-table").replaceChildren(makeTable(
    ["Year", "Account", "Annual limit ($)", "Total cap ($)", "Penalty (% a month)"],
    ruleInputs.map((row) => ({ cells: [String(row.rule.year), row.rule.account_type, row.limit, row.cap, row.penalty] }))
  ));
}

byId("rules-open").addEventListener("click", () => {
  showRules(ledger.dim_tax_rules);
  byId("rules-dialog").showModal();
});
byId("rules-reset").addEventListener("click", () => showRules(defaultTaxRules()));
byId("rules-cancel").addEventListener("click", () => byId("rules-dialog").close());

byId("rules-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const numberOrNull = (input) => (input.value === "" ? null : Number(input.value));
  ledger.dim_tax_rules = ruleInputs.map((row) => ({
    ...row.rule,
    annual_limit: numberOrNull(row.limit),
    cumulative_or_lifetime_cap: numberOrNull(row.cap),
    overcontribution_penalty_pct: Number(row.penalty.value)
  }));
  byId("rules-dialog").close();
  byId("ledger-message").textContent = "Tax rules saved.";
  saveLedger();
});

// ---------- Simulator & Ledger: export and import ----------

byId("ledger-export").addEventListener("click", async () => {
  const isGiven = await giveFile("store.json", ledger);
  byId("ledger-message").textContent = isGiven
    ? "store.json was created. It contains your financial data, so keep it private."
    : "Export cancelled.";
});

// Turn text into ledger data: { kind: "store" or "scenarios", data, problems }
function readLedgerFile(text) {
  if (!text.trim()) return { problems: ["Choose a file or paste the JSON first."] };
  let data;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (error) {
    return { problems: ["This is not valid JSON. Check that the whole file was copied, from the first { to the last }."] };
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return { problems: ["This is not a ledger file. It should start with { and contain \"dim_scenarios\"."] };
  }
  if (data.scenario_id) data = { dim_scenarios: [data] }; // one scenario on its own

  const found = LEDGER_TABLES.filter((table) => table in data);
  if (found.length === 1 && found[0] === "dim_scenarios") {
    if (!Array.isArray(data.dim_scenarios) || data.dim_scenarios.length === 0) return { problems: ["\"dim_scenarios\" is empty or is not a list."] };
    return { kind: "scenarios", data, problems: checkScenarioList(data.dim_scenarios, ledger.dim_accounts) };
  }
  return { kind: "store", data, problems: checkStore(data) };
}

function checkLedgerText() {
  const result = readLedgerFile(byId("ledger-text").value);
  if (result.problems.length > 0) {
    showProblems(byId("ledger-check"), "Please fix this before importing:", result.problems);
    return null;
  }
  const count = result.data.dim_scenarios.length;
  byId("ledger-check").replaceChildren(makeElement("p", result.kind === "store"
    ? `✅ Valid store: ${result.data.dim_accounts.length} accounts, ${result.data.dim_products.length} products, ${result.data.fact_transactions.length} transactions, ${count} scenarios.`
    : `✅ Valid: ${count} scenario${count === 1 ? "" : "s"} to add.`, "good"));
  return result;
}

byId("ledger-import").addEventListener("click", () => {
  byId("ledger-form").reset();
  byId("ledger-check").replaceChildren();
  byId("ledger-dialog").showModal();
});
byId("ledger-cancel").addEventListener("click", () => byId("ledger-dialog").close());
byId("ledger-validate").addEventListener("click", checkLedgerText);
byId("ledger-text").addEventListener("input", () => byId("ledger-check").replaceChildren());

byId("ledger-file").addEventListener("change", async () => {
  const file = byId("ledger-file").files[0];
  if (!file) return;
  try {
    byId("ledger-text").value = await file.text();
    checkLedgerText();
  } catch (error) {
    byId("ledger-check").replaceChildren(makeElement("p", "This file could not be read. Try pasting its text instead.", "bad"));
  }
});

byId("ledger-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const result = checkLedgerText();
  if (!result) return;

  if (result.kind === "store") {
    if (!isLedgerEmpty() && !window.confirm("Replace your whole ledger with this file? Export it first if you want to keep it.")) return;
    ledger = {
      dim_tax_rules: addMissingRules(result.data.dim_tax_rules),
      dim_accounts: result.data.dim_accounts,
      dim_products: result.data.dim_products,
      fact_transactions: result.data.fact_transactions,
      dim_scenarios: result.data.dim_scenarios.map((item) => completeScenario(item, result.data.dim_accounts))
    };
    byId("ledger-message").textContent = "Ledger imported.";
  } else {
    result.data.dim_scenarios.forEach((item) => {
      const scenario = completeScenario(item, ledger.dim_accounts);
      if (!findById("dim_products", scenario.product_id)) scenario.product_id = null;
      if (findById("dim_scenarios", scenario.scenario_id)) scenario.scenario_id = newId("dim_scenarios", "scn");
      ledger.dim_scenarios.push(scenario);
    });
    byId("ledger-message").textContent = "Scenarios added. Find them under Saved scenarios.";
  }
  byId("ledger-dialog").close();
  saveLedger();
});

// ---------- Simulator & Ledger: simulator form ----------

// Each number field in the form, and its name in the scenario
const SIM_NUMBERS = {
  "sim-pv": "initial_pv",
  "sim-pmt": "monthly_pmt",
  "sim-years": "years",
  "sim-return": "nominal_return_pct",
  "sim-mer": "mer_pct",
  "sim-inflation": "inflation_pct",
  "sim-start": "start_year"
};

// Read the form as a scenario. A blank field becomes NaN, so it is reported.
function readSimulatorForm() {
  const numberIn = (id) => (byId(id).value === "" ? NaN : Number(byId(id).value));
  const scenario = {
    account_id: byId("sim-account").value || null,
    product_id: byId("sim-product").value || null,
    account_type: byId("sim-type").value,
    carryforward_room: LIMITED_TYPES.includes(byId("sim-type").value) ? numberIn("sim-room") : 0,
    enforce_room_limits: byId("sim-enforce").checked
  };
  Object.entries(SIM_NUMBERS).forEach(([id, name]) => { scenario[name] = numberIn(id); });
  const complete = completeScenario(scenario, ledger.dim_accounts);
  complete.overflow_account_type = LIMITED_TYPES.includes(complete.account_type) ? "Non-Registered" : null;
  return complete;
}

function fillSimulatorForm(scenario) {
  byId("sim-account").value = scenario.account_id ?? "";
  byId("sim-product").value = scenario.product_id ?? "";
  byId("sim-type").value = scenario.account_type;
  byId("sim-room").value = scenario.carryforward_room;
  byId("sim-enforce").checked = scenario.enforce_room_limits;
  Object.entries(SIM_NUMBERS).forEach(([id, name]) => { byId(id).value = scenario[name]; });
  byId("sim-name").value = scenario.name ?? "";
}

// Refill a list of choices, and keep the current choice if it still exists
function refillSelect(id, options) {
  const select = byId(id);
  const current = select.value;
  select.replaceChildren(...options.map((option) => new Option(option.text, option.value)));
  select.value = options.some((option) => option.value === current) ? current : options[0].value;
}

// Friendly names for the messages from checkScenario
const SIM_LABELS = {
  initial_pv: "Starting balance",
  monthly_pmt: "Monthly contribution",
  years: "Number of years",
  nominal_return_pct: "Return",
  mer_pct: "Fund fee",
  inflation_pct: "Inflation",
  carryforward_room: "Unused contribution room",
  start_year: "First year"
};

// Run a scenario: { result } or { problems }
function simulate(scenario) {
  const problems = checkScenario(scenario);
  if (problems.length > 0) {
    return { problems: problems.map((text) => text.replace(/^"(\w+)"/, (all, name) => SIM_LABELS[name] ?? all)) };
  }
  try {
    return { result: runSimulation(scenario, ledger.dim_tax_rules) };
  } catch (error) {
    return { problems: [error.message] };
  }
}

function lastOf(list) {
  return list[list.length - 1];
}

// What the reader should know about these results
function getSimulatorNotes(scenario, result) {
  const type = scenario.account_type;
  const isLimited = LIMITED_TYPES.includes(type);
  const notes = [];
  if (isLimited && !scenario.enforce_room_limits) {
    notes.push(`Room limits are off, so this plan may put more in the ${type} than the CRA allows. The penalty is usually 1% a month on the excess.`);
  }
  if (isLimited && scenario.enforce_room_limits) {
    if (type === "RRSP") {
      notes.push("This uses the highest RRSP limit. Your own limit is 18% of last year's earned income, less any pension adjustment. If it is lower, enter it in Tax rules.");
    }
    if (type === "FHSA") {
      notes.push("The starting balance is counted as past contributions toward the FHSA lifetime cap.");
    }
    const lastRuleYear = Math.max(...ledger.dim_tax_rules.filter((rule) => rule.account_type === type).map((rule) => rule.year));
    if (lastOf(result.yearly).year > lastRuleYear) {
      notes.push(`Limits after ${lastRuleYear} are not known, so the ${lastRuleYear} limit is repeated.`);
    }
  }
  if (type === "FHSA" && scenario.years > 15) notes.push("An FHSA can usually stay open for about 15 years, so check a shorter plan.");
  if (type === "RRSP") notes.push("RRSP results are before the tax you pay on withdrawals, and do not include a refund.");
  if (!isLimited || result.overflowTotal > 0) notes.push("Money outside registered accounts is shown before tax on its growth.");

  const product = findById("dim_products", scenario.product_id);
  if (product && product.us_withholding_risk && US_TAX_TYPES.includes(type)) {
    notes.push(`⚠ ${product.name} pays U.S. dividends. In a ${type}, 15% U.S. tax is usually withheld from them and cannot be recovered. This is not included in the results.`);
  }
  notes.push("Estimates for education only, not financial advice. Real returns change every year.");
  return notes;
}

function showSummary(result) {
  const end = lastOf(result.yearly);
  const overflowCard = makeMacroCard(
    makeElement("h4", "Over your room"),
    makeElement("p", wholeDollars.format(result.overflowTotal), "big")
  );
  if (result.overflowTotal > 0) {
    overflowCard.classList.add("warning");
    overflowCard.append(
      makeElement("span", "⚠ Over the limit", "tag warning"),
      makeElement("p", `Starts in ${result.overflowStartYear}. Goes to a taxable account.`, "message")
    );
  }
  byId("sim-summary").replaceChildren(
    ...[
      ["Total contributed", end.totalContributed, "Includes the starting balance"],
      ["Future balance", end.totalNominalFV, `At the end of ${end.year}`],
      ["In today's dollars", end.totalRealFV, "After inflation"],
      ["Lost to fees", end.cumulativeMerDrag, "Compared with no fee"]
    ].map(([title, value, note]) => makeMacroCard(
      makeElement("h4", title), makeElement("p", wholeDollars.format(value), "big"), makeElement("p", note, "message"))),
    overflowCard
  );
}

function showYearlyTable(result) {
  byId("sim-table").replaceChildren(makeTable(
    ["Year", amountHeading("In the account"), amountHeading("Over your room"), amountHeading("Future balance"),
      amountHeading("In today's dollars"), amountHeading("Contributed so far")],
    result.yearly.map((row) => ({
      className: row.year === result.overflowStartYear ? "total" : "",
      cells: [String(row.year), ...[row.shelteredNominalFV, row.overflowNominalFV, row.totalNominalFV, row.totalRealFV, row.totalContributed]
        .map((value) => amountCell(money.format(value)))]
    }))
  ));
}

function showSimulator() {
  const scenario = readSimulatorForm();
  const isCustom = !scenario.account_id;
  byId("sim-type-label").hidden = !isCustom;
  byId("sim-room-label").hidden = !isCustom || !LIMITED_TYPES.includes(scenario.account_type);
  byId("sim-account-hint").textContent = isCustom ? ""
    : `${scenario.account_type}${LIMITED_TYPES.includes(scenario.account_type) ? `, ${money.format(scenario.carryforward_room)} of unused room` : ", no contribution limit"}`;

  const { result, problems } = simulate(scenario);
  byId("sim-results").hidden = !result;
  byId("sim-problems").replaceChildren();
  if (result) {
    showSummary(result);
    showYearlyTable(result);
    chartData = {
      labels: ["Start", ...result.yearly.map((row) => String(row.year))],
      series: [
        { name: "Future balance", short: "Future", colour: "var(--chart-1)", values: [scenario.initial_pv, ...result.yearly.map((row) => row.totalNominalFV)] },
        { name: "In today's dollars", short: "Today's $", colour: "var(--chart-2)", values: [scenario.initial_pv, ...result.yearly.map((row) => row.totalRealFV)] },
        { name: "Total contributed", short: "Contributed", colour: "var(--chart-3)", values: [scenario.initial_pv, ...result.yearly.map((row) => row.totalContributed)] }
      ]
    };
    drawChart();
    const notes = makeElement("ul", undefined, "hint");
    getSimulatorNotes(scenario, result).forEach((note) => notes.appendChild(makeElement("li", note)));
    byId("sim-notes").replaceChildren(notes);
  } else {
    showProblems(byId("sim-problems"), "Please check these fields:", problems);
  }
  showComparison();
}

// ---------- Simulator & Ledger: chart ----------

let chartData = null;
const shortMoney = new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD", notation: "compact", maximumFractionDigits: 1 });

function makeSvg(tag, attributes, text) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
  Object.entries(attributes).forEach(([name, value]) => element.setAttribute(name, value));
  if (text !== undefined) element.textContent = text;
  return element;
}

// Round steps for the axis, such as 0, 50K, 100K
function niceStep(highest) {
  const rough = highest / 4;
  const power = Math.pow(10, Math.floor(Math.log10(rough)));
  return [1, 2, 2.5, 5, 10].map((times) => times * power).find((step) => step >= rough);
}

function drawChart() {
  const box = byId("sim-chart");
  const width = box.clientWidth;
  if (!chartData || width === 0) return; // hidden: drawn when it becomes visible

  const { labels, series } = chartData;
  const height = 300;
  const highest = Math.max(1, ...series.flatMap((line) => line.values));
  const step = niceStep(highest);
  const top = Math.ceil(highest / step) * step;
  const last = labels.length - 1;

  // Name each line at its end, if the ends are far enough apart
  const edge = { left: 60, top: 12, bottom: 28 };
  const y = (value) => edge.top + (1 - Math.max(0, value) / top) * (height - edge.top - edge.bottom);
  const ends = series.map((line) => y(lastOf(line.values))).sort((a, b) => a - b);
  const hasEndLabels = width > 600 && ends.every((end, index) => index === 0 || end - ends[index - 1] >= 16);
  edge.right = hasEndLabels ? 92 : 12;
  const x = (index) => edge.left + (index / last) * (width - edge.left - edge.right);

  const svg = makeSvg("svg", {
    width, height, viewBox: `0 0 ${width} ${height}`, role: "img", tabindex: 0,
    "aria-label": `Line chart. ${series.map((line) => `${line.name}: ${money.format(lastOf(line.values))}`).join(", ")} by ${labels[last]}. Use the arrow keys to read each year.`
  });

  for (let value = 0; value <= top + step / 2; value += step) {
    svg.append(
      makeSvg("line", { x1: edge.left, x2: width - edge.right, y1: y(value), y2: y(value), class: "grid" }),
      makeSvg("text", { x: edge.left - 8, y: y(value) + 4, "text-anchor": "end" }, shortMoney.format(value))
    );
  }
  const labelEvery = Math.ceil(labels.length / Math.max(2, Math.floor((width - edge.left - edge.right) / 56)));
  labels.forEach((label, index) => {
    if (index % labelEvery === 0) svg.append(makeSvg("text", { x: x(index), y: height - 8, "text-anchor": "middle" }, label));
  });

  const pathOf = (values) => values.map((value, index) => `${index === 0 ? "M" : "L"}${x(index).toFixed(1)},${y(value).toFixed(1)}`).join("");
  svg.append(makeSvg("path", { d: `${pathOf(series[0].values)}L${x(last)},${y(0)}L${x(0)},${y(0)}Z`, fill: series[0].colour, "fill-opacity": 0.1 }));
  series.forEach((line) => {
    svg.append(makeSvg("path", { d: pathOf(line.values), class: "line", stroke: line.colour }));
    if (hasEndLabels) svg.append(makeSvg("text", { x: x(last) + 10, y: y(lastOf(line.values)) + 4 }, line.short));
  });

  // Tooltip: a vertical line, a dot on each line, and a box with the amounts
  const pointer = makeSvg("g", { visibility: "hidden" });
  const pointerLine = makeSvg("line", { y1: edge.top, y2: height - edge.bottom, class: "pointer" });
  const dots = series.map((line) => makeSvg("circle", { r: 5, class: "dot", fill: line.colour }));
  pointer.append(pointerLine, ...dots);
  svg.append(pointer);
  const tooltip = makeElement("div", undefined, "tooltip");
  tooltip.hidden = true;

  let shown = last;
  const showPoint = (index) => {
    shown = Math.min(last, Math.max(0, index));
    pointerLine.setAttribute("x1", x(shown));
    pointerLine.setAttribute("x2", x(shown));
    dots.forEach((dot, lineIndex) => {
      dot.setAttribute("cx", x(shown));
      dot.setAttribute("cy", y(series[lineIndex].values[shown]));
    });
    pointer.setAttribute("visibility", "visible");
    tooltip.replaceChildren(makeElement("strong", labels[shown]), ...series.map((line) => {
      const row = makeElement("div");
      row.append(makeKey(line.colour), `${line.name}: `, makeElement("strong", money.format(line.values[shown])));
      return row;
    }));
    tooltip.hidden = false;
    // Put the box beside the line, on the side with more space
    const left = x(shown) < width / 2 ? x(shown) + 12 : x(shown) - tooltip.offsetWidth - 12;
    tooltip.style.left = `${Math.min(Math.max(0, left), Math.max(0, width - tooltip.offsetWidth))}px`;
  };
  const hidePoint = () => {
    pointer.setAttribute("visibility", "hidden");
    tooltip.hidden = true;
  };
  const showNearest = (event) => {
    const position = event.clientX - svg.getBoundingClientRect().left;
    showPoint(Math.round(((position - edge.left) / (width - edge.left - edge.right)) * last));
  };
  svg.addEventListener("pointermove", showNearest);
  svg.addEventListener("pointerdown", showNearest);
  svg.addEventListener("pointerleave", hidePoint);
  svg.addEventListener("focus", () => { if (svg.matches(":focus-visible")) showPoint(shown); });
  svg.addEventListener("blur", hidePoint);
  svg.addEventListener("keydown", (event) => {
    const moves = { ArrowLeft: shown - 1, ArrowRight: shown + 1, Home: 0, End: last };
    if (event.key === "Escape") hidePoint();
    if (!(event.key in moves)) return;
    event.preventDefault();
    showPoint(moves[event.key]);
  });

  const legend = makeElement("div", undefined, "legend");
  series.forEach((line) => {
    const item = makeElement("span");
    item.append(makeKey(line.colour), line.name);
    legend.append(item);
  });
  box.replaceChildren(legend, svg, tooltip);
}

// A short coloured line that shows which chart line is meant
function makeKey(colour) {
  const key = makeElement("span", undefined, "key");
  key.style.background = colour;
  return key;
}

// ---------- Simulator & Ledger: saved scenarios and comparison ----------

function showScenarios() {
  const rows = ledger.dim_scenarios.map((item) => {
    const scenario = completeScenario(item, ledger.dim_accounts);
    const buttons = makeElement("div", undefined, "row-buttons");
    const loadButton = makeButton("Load", () => {
      fillSimulatorForm(scenario);
      byId("sim-message").textContent = `Loaded "${item.name}".`;
      showSimulator();
    });
    const copyButton = makeButton("Duplicate", () => {
      ledger.dim_scenarios.push({ ...item, scenario_id: newId("dim_scenarios", "scn"), name: unusedScenarioName(`${item.name} (copy)`) });
      byId("sim-message").textContent = "Scenario duplicated.";
      saveLedger();
    });
    const deleteButton = makeButton("Delete", () => {
      if (!window.confirm(`Delete the scenario "${item.name}"? This cannot be undone.`)) return;
      ledger.dim_scenarios = ledger.dim_scenarios.filter((other) => other !== item);
      byId("sim-message").textContent = "Scenario deleted.";
      saveLedger();
    }, "delete");
    buttons.append(loadButton, copyButton, deleteButton);
    return {
      cells: [item.name, scenario.account_type, amountCell(money.format(item.monthly_pmt)), amountCell(String(item.years)),
        amountCell(`${item.mer_pct.toFixed(2)}%`), buttons]
    };
  });
  byId("sim-scenarios").replaceChildren(rows.length > 0
    ? makeTable(["Name", "Account", amountHeading("Monthly"), amountHeading("Years"), amountHeading("MER"), ""], rows)
    : makeElement("p", "No saved scenarios yet.", "hint"));

  const options = [{ value: "", text: "Current settings" }, ...ledger.dim_scenarios.map((item) => ({ value: item.scenario_id, text: item.name }))];
  refillSelect("compare-a", options);
  refillSelect("compare-b", options);
}

function unusedScenarioName(name) {
  let number = 2;
  let result = name;
  while (ledger.dim_scenarios.some((item) => item.name === result)) result = `${name} ${number++}`;
  return result;
}

byId("sim-save").addEventListener("click", () => {
  const scenario = readSimulatorForm();
  const name = byId("sim-name").value.trim();
  const message = byId("sim-message");
  if (!name) {
    message.textContent = "Type a name for the scenario first.";
    byId("sim-name").focus();
    return;
  }
  if (simulate(scenario).problems) {
    message.textContent = "Fix the fields above before saving.";
    return;
  }
  const existing = ledger.dim_scenarios.find((item) => item.name.toLowerCase() === name.toLowerCase());
  if (existing && !window.confirm(`Replace the saved scenario "${existing.name}"?`)) return;
  const record = { ...scenario, scenario_id: existing ? existing.scenario_id : newId("dim_scenarios", "scn"), name };
  if (existing) ledger.dim_scenarios = ledger.dim_scenarios.map((item) => (item === existing ? record : item));
  else ledger.dim_scenarios.push(record);
  message.textContent = existing ? `Updated "${name}".` : `Saved "${name}".`;
  saveLedger();
});

function showComparison() {
  const box = byId("compare-result");
  if (byId("compare-a").value === byId("compare-b").value) {
    box.replaceChildren(makeElement("p", "Choose two different scenarios to compare them.", "hint"));
    return;
  }
  const sides = ["compare-a", "compare-b"].map((id) => {
    const saved = findById("dim_scenarios", byId(id).value);
    const scenario = saved ? completeScenario(saved, ledger.dim_accounts) : readSimulatorForm();
    return { name: saved ? saved.name : "Current settings", scenario, ...simulate(scenario) };
  });
  const broken = sides.find((side) => side.problems);
  if (broken) {
    showProblems(box, `"${broken.name}" cannot be calculated:`, broken.problems);
    return;
  }

  const [a, b] = sides;
  const settings = (label, show) => ({ cells: [label, ...sides.map((side) => amountCell(show(side.scenario))), amountCell("")] });
  const results = (label, find) => {
    const difference = find(b) - find(a);
    return { cells: [label, amountCell(money.format(find(a))), amountCell(money.format(find(b))),
      amountCell(`${difference > 0 ? "+" : ""}${money.format(difference)}`)] };
  };
  box.replaceChildren(
    makeTable(["", amountHeading(a.name), amountHeading(b.name), amountHeading("Difference")], [
      settings("Account", (item) => item.account_type),
      settings("Monthly contribution", (item) => money.format(item.monthly_pmt)),
      settings("Time horizon", (item) => `${item.years} years`),
      settings("Return / fee", (item) => `${item.nominal_return_pct}% / ${item.mer_pct}%`),
      results("Total contributed", (side) => lastOf(side.result.yearly).totalContributed),
      results("Future balance", (side) => lastOf(side.result.yearly).totalNominalFV),
      results("In today's dollars", (side) => lastOf(side.result.yearly).totalRealFV),
      results("Lost to fees", (side) => lastOf(side.result.yearly).cumulativeMerDrag),
      results("Over your room", (side) => side.result.overflowTotal)
    ])
  );
  if (a.scenario.account_type !== b.scenario.account_type) {
    box.append(makeElement("p", "These accounts are taxed differently, and taxes are not included. RRSP and FHSA contributions can lower your tax now, but RRSP withdrawals are taxed later.", "hint"));
  }
}

// ---------- Simulator & Ledger: showing everything ----------

function showLedger() {
  refillSelect("sim-account", [{ value: "", text: "Custom" }, ...ledger.dim_accounts.map((item) => ({ value: item.account_id, text: item.name }))]);
  refillSelect("sim-product", [{ value: "", text: "None" }, ...ledger.dim_products.map((item) => ({ value: item.product_id, text: productLabel(item) }))]);
  byId("ledger-sample").hidden = !isLedgerEmpty();
  byId("ledger-remove-sample").hidden = !Object.entries(LEDGER_IDS).some(([table, idName]) => ledger[table].some((item) => isSample(item[idName])));
  showAccountsAndProducts();
  showScenarios();
  showSimulator();
}

byId("ledger-sample").addEventListener("click", () => {
  ledger = { ...sampleLedger(), dim_tax_rules: ledger.dim_tax_rules };
  byId("ledger-message").textContent = "Sample data loaded. The numbers are invented.";
  showLedger(); // fills the lists, so the form can use them
  fillSimulatorForm(completeScenario(ledger.dim_scenarios[2], ledger.dim_accounts));
  byId("compare-a").value = "sample_scn_etf";
  byId("compare-b").value = "sample_scn_fund";
  saveLedger();
});

byId("ledger-remove-sample").addEventListener("click", () => {
  if (!window.confirm("Remove all the sample data? Your own items stay.")) return;
  removeSampleData();
  byId("ledger-message").textContent = "Sample data removed.";
  saveLedger();
});

// The two tabs
["simulator", "accounts"].forEach((name, index, names) => {
  byId(`tab-${name}`).addEventListener("click", () => {
    names.forEach((other) => {
      byId(`tab-${other}`).setAttribute("aria-pressed", other === name);
      byId(`panel-${other}`).hidden = other !== name;
    });
  });
});

// Changing any field updates the results right away
byId("sim-form").addEventListener("submit", (event) => event.preventDefault());
byId("sim-form").addEventListener("input", (event) => {
  if (event.target.id === "sim-product") {
    const product = findById("dim_products", byId("sim-product").value);
    if (product) byId("sim-mer").value = product.mer_pct;
  }
  showSimulator();
});
["compare-a", "compare-b"].forEach((id) => byId(id).addEventListener("input", showComparison));

byId("sim-type").replaceChildren(...ACCOUNT_TYPES.map((type) => new Option(type, type)));
byId("sim-start").value = defaultStartYear();
if (goals && Number.isFinite(goals.inflationRate)) byId("sim-inflation").value = goals.inflationRate;
showLedger();

// Redraw the chart when its width changes, or when it becomes visible
let chartWidth = 0;
new ResizeObserver(() => {
  const width = byId("sim-chart").clientWidth;
  if (width === chartWidth) return;
  chartWidth = width;
  requestAnimationFrame(drawChart); // after the browser has finished measuring
}).observe(byId("sim-chart"));

// ---------- Profile, debts and 3-year cash flow ----------
//
// The profile and the debts are saved here. All the math is in simulator.js
// (see specs/007/spec.md).

const PROFILE_KEY = "cfw_profile_v1";
const DEBTS_KEY = "cfw_debts_v1";
const DEFAULT_INFLATION = 2; // used only until goals are saved

// Every number in the profile form: [input, place in the saved profile, name, lowest, highest, is it needed?]
const PROFILE_NUMBERS = [
  ["p-gross", "income.grossAnnual", "Pay before tax today", 0, 100000000, false],
  ["p-net", "income.netMonthly", "Take-home pay", 0, 10000000, false],
  ["p-expenses", "monthlyExpenses", "Living expenses", 0, 10000000, true],
  ["p-raise", "income.raisePct", "Usual raise", -50, 50, true],
  ["p-bonus", "income.bonusNet", "Bonus after tax", 0, 100000000, true],
  ["p-match-rate", "employer.matchRatePct", "For each $100, your employer adds", 0.01, 1000, false],
  ["p-match-limit", "employer.matchUpToPct", "They match what you put in, up to", 0.01, 100, false],
  ["p-match-cap", "employer.matchCapAnnual", "Or the most they add", 0.01, 10000000, false],
  ["p-yours", "employer.contributionValue", "You put in now, at work", 0, 10000000, false],
  ["p-plan-fhsa", "planned.FHSA", "Planned FHSA", 0, 10000000, true],
  ["p-plan-tfsa", "planned.TFSA", "Planned TFSA", 0, 10000000, true],
  ["p-plan-rrsp", "planned.RRSP", "Planned RRSP", 0, 10000000, true],
  ["p-plan-savings", "planned.Savings", "Planned savings or GIC", 0, 10000000, true],
  ["p-return", "assumptions.returnPct", "Growth of your investments", -20, 30, true],
  ["p-high", "assumptions.highInterestPct", "Debt is expensive from", 0, 100, true],
  ["p-emergency", "plan.emergencyMonths", "Emergency fund", 1, 24, false]
];

const PROFILE_FIELDS = {
  "income.province": Object.keys(INCOME_TAX.provinces),
  "income.payFrequency": [52, 26, 24, 12],
  "income.bonusMonth": numberFrom(1, 12),
  "employer.offersMatch": yesOrNo,
  "employer.contributionUnit": ["percent", "amount"],
  "employer.alreadyDeducted": yesOrNo,
  // Optional: older profiles do not have a "plan" (see specs/012/spec.md)
  "plan.goal": optional(["home", "retirement", "other"]),
  "plan.horizon": optional(["short", "medium", "long"]),
  "plan.risk": optional(["low", "medium", "high"]),
  ...Object.fromEntries(PROFILE_NUMBERS.map(([, path, , min, max, isNeeded]) =>
    [path, isNeeded ? numberFrom(min, max) : optional(numberFrom(min, max))]))
};

const DEBT_FIELDS = {
  "id": numberFrom(0, Number.MAX_SAFE_INTEGER),
  "label": "text",
  "institution": optional("text"), // older debts do not have it
  "balance": numberFrom(0, MOST_MONEY),
  "apr": numberFrom(0, 100),
  "minPayment": numberFrom(0, 10000000)
};

// Contribution room. It is optional, and older profiles do not have it (see specs/010/spec.md).
// Each one is [input, account, highest amount]. FHSA: 8,000 this year plus at most 8,000 carried forward.
const ROOM_INPUTS = [
  ["p-room-rrsp", "RRSP", 10000000],
  ["p-room-tfsa", "TFSA", 10000000],
  ["p-room-fhsa", "FHSA", 16000]
];
const ROOM_FIELDS = {
  ...Object.fromEntries(ROOM_INPUTS.map(([, type, max]) => [type, optional(numberFrom(0, max))])),
  "date": "date",
  "savedAt": "number"
};

// Pay and benefits expected later. Optional (see specs/014/spec.md)
const FUTURE_ROWS = 3;
const FUTURE_YEARS = [3, 5, 10]; // from now, until the person changes them
const FUTURE_STEP_FIELDS = {
  "year": numberFrom(2000, 2200),
  "grossAnnual": optional(numberFrom(0.01, 100000000)),
  "employerAnnual": optional(numberFrom(0, 10000000))
};

function checkFuture(future) {
  const problems = checkFields(future, {
    "risesWithPay": yesOrNo,
    "steps": (list) => (Array.isArray(list) && list.length <= FUTURE_ROWS ? "" : `must be a list of at most ${FUTURE_ROWS}`)
  }, "Future pay: ");
  if (problems.length > 0) return problems;
  return future.steps.flatMap((step, index) => checkFields(step, FUTURE_STEP_FIELDS, `Future pay ${index + 1}: `));
}

// Rules that involve more than one field. Returns a list of problems.
function checkProfileRules(profile) {
  const { income, employer } = profile;
  const problems = [];
  if (income.grossAnnual === null && income.netMonthly === null) problems.push("Fill in your pay before tax (a year) or your take-home pay (a month).");
  if (employer.offersMatch) {
    if (employer.matchRatePct === null) problems.push("Fill in how much your employer adds for each $100.");
    if (employer.matchUpToPct === null && employer.matchCapAnnual === null) problems.push("Fill in a limit for the match: % of your pay, $ a year, or both.");
    if (employer.contributionValue === null) problems.push("Fill in what you put in now. Use 0 if you put in nothing.");
    if (employer.contributionUnit === "percent" && employer.contributionValue > 100) problems.push("\"You put in now, at work\" cannot be more than 100%.");
    if (!income.grossAnnual && (employer.matchUpToPct !== null || employer.contributionUnit === "percent")) {
      problems.push("Fill in your pay before tax today: this match depends on it.");
    }
  }
  if (!income.grossAnnual && profile.future?.steps.some((step) => step.grossAnnual !== null)) {
    problems.push("Fill in your pay before tax today: your future pay is compared with it.");
  }
  return problems;
}

function checkProfile(value) {
  const problems = checkFields(value, PROFILE_FIELDS, "Profile: ");
  if (problems.length === 0 && value.room) problems.push(...checkFields(value.room, ROOM_FIELDS, "Contribution room: "));
  if (problems.length === 0 && value.future) problems.push(...checkFuture(value.future));
  return problems.length > 0 ? problems : checkProfileRules(value);
}

function checkDebts(value) {
  if (!Array.isArray(value)) return ["The debts are not a list."];
  return value.flatMap((debt, index) => checkFields(debt, DEBT_FIELDS, `Debt ${index + 1}: `));
}

// Damaged data counts as not filled in, so the rest of the app still opens
function loadChecked(key, check, fallback) {
  const saved = load(key, null);
  return saved !== null && check(saved).length === 0 ? saved : fallback;
}

let profile = null;
let debts = [];
let cashView = 12; // months in each table row: 1, 3 or 12
let showsRefunds = false; // also show expected tax refunds in the cash flow. Never used in the advice.

// ----- Account details -----
//
// What each logged account holds: the bank, rate, fund fee and so on (see specs/012/spec.md).
// One item for each product name. Anything not known is null.

const DETAILS_KEY = "cfw_account_details_v1";
const ACCOUNT_KINDS = ["Chequing", "Savings", "GIC", "TFSA", "RRSP", "FHSA", "Non-Registered"];
const HOLDINGS = { cash: "Cash", hisa: "High-interest savings", gic: "GIC", fund: "Mutual fund", etf: "ETFs or stocks" };

const DETAIL_FIELDS = {
  "product": "text",
  "type": optional(ACCOUNT_KINDS), // asked only for custom names
  "institution": optional("text"),
  "holding": optional(Object.keys(HOLDINGS)),
  "ratePct": optional(numberFrom(0, 30)),
  "maturityDate": optional("date"),
  "merPct": optional(numberFrom(0, 10))
};

function checkDetails(value) {
  if (!Array.isArray(value)) return ["The account details are not a list."];
  return value.flatMap((item, index) => checkFields(item, DETAIL_FIELDS, `Account details ${index + 1}: `));
}

let accountDetails = [];

function findDetails(product) {
  return accountDetails.find((item) => item.product === product) || {};
}

// "TFSA" is a TFSA. For a custom name such as "RBC savings", the person tells us. Null when not known.
function typeOf(product) {
  return ACCOUNT_KINDS.includes(product) ? product : findDetails(product).type ?? null;
}

// The rate a bank usually pays on savings, when the person has not typed theirs
function usualRate(type, institution) {
  if (type === "Chequing") return 0;
  const name = ` ${(institution || "").toLowerCase()}`;
  const bank = Object.keys(MARKET.typicalRates).find((key) => name.includes(` ${key}`));
  return bank ? MARKET.typicalRates[bank] : MARKET.otherTypicalRate;
}

// Every logged account with money in it, and what it holds:
//   kind:    "cash", "gic", "invested" (funds, ETFs, stocks) or "unknown"
//   isLiquid: cash outside registered accounts, so it can move now
function getAccounts(today) {
  return Object.entries(groupByProduct()).map(([name, list]) => {
    const details = findDetails(name);
    const { institution = null, holding = null, maturityDate = null, merPct = null, ratePct = null } = details;
    const type = typeOf(name);

    let kind = "unknown";
    if (holding === "gic" || (!holding && type === "GIC")) kind = "gic";
    else if (holding === "fund" || holding === "etf") kind = "invested";
    else if (holding || type === "Chequing" || type === "Savings" || ratePct !== null) kind = "cash";

    const isRegistered = LIMITED_TYPES.includes(type);
    const isMatured = kind === "gic" && maturityDate !== null && maturityDate <= today;
    const isAssumed = ratePct === null;
    let rate = null;
    if (kind === "gic") rate = ratePct ?? MARKET.typicalGicRate;
    if (kind === "cash") rate = ratePct ?? usualRate(type, institution);
    return {
      name, type, institution, holding, maturityDate, merPct, kind, isRegistered, isMatured, isAssumed, rate,
      balance: toCents(summariseProduct(list).newest),
      isLiquid: type !== null && !isRegistered && (kind === "cash" || isMatured)
    };
  }).filter((account) => account.balance > 0);
}

// "Savings at RBC"
function accountName({ name, institution }) {
  return institution ? `${name} at ${institution}` : name;
}

function rateText(account) {
  return `${account.rate}%${account.isAssumed ? " (assumed)" : ""}`;
}

// ----- Profile form -----

Object.entries(INCOME_TAX.provinces).forEach(([code, place]) => byId("p-province").add(new Option(place.name, code)));
byId("p-province").add(new Option("Choose one", "", true, true), 0);
MONTH_NAMES.forEach((name, index) => byId("p-bonus-month").add(new Option(name, index + 1)));
byId("p-bonus-month").value = 12;

function showMatchFields() {
  byId("match-fields").hidden = !byId("p-match").checked;
}
byId("p-match").addEventListener("change", showMatchFields);

// The choices in "Your plan": [menu, place in profile.plan]
const PLAN_SELECTS = [["p-goal", "goal"], ["p-horizon", "horizon"], ["p-risk", "risk"]];

// Follow a path such as "income.grossAnnual"
function readPath(data, path) {
  return path.split(".").reduce((part, key) => (part ? part[key] : undefined), data);
}

// Says that the form has changes that are not saved, so that they are not lost by surprise
function setUnsaved(isUnsaved) {
  byId("profile-unsaved").textContent = isUnsaved ? "Not saved yet" : "";
}
byId("profile-form").addEventListener("input", () => {
  byId("profile-message").textContent = "";
  setUnsaved(true);
});

function fillProfileForm() {
  setUnsaved(false);
  roomWasTyped = false;
  ROOM_INPUTS.forEach(([id, type]) => { byId(id).value = profile?.room?.[type] ?? ""; });
  byId("p-room-date").value = profile?.room?.date ?? todayLocal();
  byId("p-room-date").max = todayLocal();
  if (!profile) {
    byId("profile-form").reset();
    byId("p-room-date").value = todayLocal();
    byId("p-bonus-month").value = 12;
    byId("p-province").value = load("cfw_start_v1", null)?.province ?? ""; // typed when the user was created
    showMatchFields();
    fillFutureRows();
    showProfileHints();
    return;
  }
  PROFILE_NUMBERS.forEach(([id, path]) => { byId(id).value = readPath(profile, path) ?? ""; });
  PLAN_SELECTS.forEach(([id, key]) => { byId(id).value = profile.plan?.[key] ?? ""; });
  byId("p-province").value = profile.income.province;
  byId("p-frequency").value = profile.income.payFrequency;
  byId("p-bonus-month").value = profile.income.bonusMonth;
  byId("p-match").checked = profile.employer.offersMatch;
  byId("p-yours-unit").value = profile.employer.contributionUnit;
  byId("p-deducted").checked = profile.employer.alreadyDeducted;
  showMatchFields();
  fillFutureRows();
  showProfileHints();
}

// ----- Future pay -----

// The saved years that have not passed, then the usual ones
function fillFutureRows() {
  const year = thisYear();
  const steps = (profile?.future?.steps ?? []).filter((step) => step.year > year);
  const others = [...FUTURE_YEARS, 15, 20].map((count) => ({ year: year + count, grossAnnual: null, employerAnnual: null }))
    .filter((item) => !steps.some((step) => step.year === item.year));
  const rows = [...steps, ...others].slice(0, FUTURE_ROWS).sort((a, b) => a.year - b.year);
  rows.forEach((row, index) => {
    byId(`p-f${index + 1}-year`).value = row.year;
    byId(`p-f${index + 1}-gross`).value = row.grossAnnual ?? "";
    byId(`p-f${index + 1}-employer`).value = row.employerAnnual ?? "";
  });
  byId("p-rises").checked = profile?.future?.risesWithPay ?? true;
}

// Read the years that have an amount. Adds to the list of problems.
function readFutureForm(problems) {
  const year = thisYear();
  const steps = [];
  for (let row = 1; row <= FUTURE_ROWS; row++) {
    const [when, grossAnnual, employerAnnual] = ["year", "gross", "employer"].map((name) => readNumber(`p-f${row}-${name}`));
    if (grossAnnual === null && employerAnnual === null) continue;
    if (!Number.isInteger(when) || when <= year || when > year + 60) problems.push(`Future pay ${row}: the year must be from ${year + 1} to ${year + 60}.`);
    if (steps.some((step) => step.year === when)) problems.push(`Future pay: ${when} is there twice.`);
    [[grossAnnual, "Pay before tax", 0.01, 100000000], [employerAnnual, "Employer adds", 0, 10000000]].forEach(([value, name, min, max]) => {
      const problem = value === null ? "" : numberFrom(min, max)(value);
      if (problem) problems.push(`Future pay ${row}: "${name}" ${problem}.`);
    });
    steps.push({ year: when, grossAnnual, employerAnnual });
  }
  return { risesWithPay: byId("p-rises").checked, steps: steps.sort((a, b) => a.year - b.year) };
}

// Examples of yearly growth: [name, points above inflation]
[["Same as prices", 0], ["Steady career", 1], ["Promotions", 3]].forEach(([name, points]) => {
  byId("p-examples").appendChild(makeButton(name, () => {
    const gross = readNumber("p-gross");
    if (!gross || gross < 0) {
      byId("p-rises-hint").textContent = "⚠ Type your pay before tax today first, at the top of this form.";
      byId("p-gross").focus();
      return;
    }
    const rate = (goals ? goals.inflationRate : DEFAULT_INFLATION) + points;
    for (let row = 1; row <= FUTURE_ROWS; row++) {
      const years = readNumber(`p-f${row}-year`) - thisYear();
      if (years > 0 && years <= 60) byId(`p-f${row}-gross`).value = Math.round(gross * Math.pow(1 + rate / 100, years) / 100) * 100;
    }
    setUnsaved(true);
    showProfileHints();
    byId("p-rises-hint").textContent = `Example "${name}": pay grows ${toCents(rate)}% a year. ` + byId("p-rises-hint").textContent;
  }));
});

// ----- The same amount said another way, while typing -----

// The number in a box, or null when it is empty
function readNumber(id) {
  const text = byId(id).value.trim();
  return text === "" ? null : Number(text);
}

function showProfileHints() {
  const dollars = (value) => wholeDollars.format(value);
  const gross = readNumber("p-gross");
  const hint = (id, text) => { byId(id).textContent = text; };

  hint("p-gross-hint", gross ? `= ${dollars(gross / 12)} a month before tax.` : "Your salary for a full year.");
  const raise = readNumber("p-raise");
  hint("p-raise-hint", gross && raise ? `${raise}% = ${dollars(gross * raise / 100)} ${raise > 0 ? "more" : "(less)"} next year.` : "2 means your pay goes up 2% every year.");

  const limit = readNumber("p-match-limit");
  const rate = readNumber("p-match-rate");
  hint("p-match-limit-hint", gross && limit
    ? `${limit}% = ${dollars(gross * limit / 100)} a year from you${rate ? `, and ${dollars(gross * limit / 100 * rate / 100)} from them` : ""}.`
    : "Example: 4% of $50,000 is $2,000 a year.");
  const yours = readNumber("p-yours");
  const isPercent = byId("p-yours-unit").value === "percent";
  const yearly = isPercent ? (gross ?? 0) * yours / 100 : yours * 12;
  hint("p-yours-hint", yours && yearly ? `= ${dollars(yearly / 12)} a month, or ${dollars(yearly)} a year.` : "Use 0 if you put in nothing.");

  let total = 0;
  ["fhsa", "tfsa", "rrsp", "savings"].forEach((name) => {
    const amount = readNumber(`p-plan-${name}`) ?? 0;
    total += amount;
    hint(`p-plan-${name}-hint`, `= ${dollars(amount * 12)} a year`);
  });
  hint("p-plan-total", `Total: ${dollars(total)} a month, or ${dollars(total * 12)} a year.`);

  for (let row = 1; row <= FUTURE_ROWS; row++) {
    const count = readNumber(`p-f${row}-year`) - thisYear();
    const isGood = Number.isInteger(count) && count > 0;
    const pay = readNumber(`p-f${row}-gross`);
    hint(`p-f${row}-title`, isGood ? `In ${count} year${count === 1 ? "" : "s"}${goals ? `, at age ${ageNow() + count}` : ""}` : "Choose a later year");
    const change = gross && pay ? Math.round((pay / gross - 1) * 100) : null;
    hint(`p-f${row}-hint`, change === null ? "Leave empty to use only your usual raise."
      : `${change >= 0 ? `${change}% more` : `${-change}% less`} than today.`);
  }
  hint("p-rises-hint", byId("p-rises").checked
    ? `If your pay goes up 10%, your ${dollars(total)} a month becomes ${dollars(total * 1.1)}.`
    : `Your ${dollars(total)} a month stays the same.`);

  showPartStatus(total);
  const growth = readNumber("p-return");
  hint("p-return-hint", growth === null ? "" : `$10,000 becomes ${dollars(10000 * (1 + growth / 100))} after one year.`);
}
byId("profile-form").addEventListener("input", showProfileHints);

// A few words beside the name of each part of the form, so it can stay closed
function showPartStatus(monthly) {
  const isFilled = (...ids) => ids.every((id) => byId(id).value.trim() !== "");
  const count = (ids) => ids.filter((id) => isFilled(id)).length;
  const rooms = count(ROOM_INPUTS.map(([id]) => id));
  const plans = count(PLAN_SELECTS.map(([id]) => id));
  const futures = [1, 2, 3].filter((row) => isFilled(`p-f${row}-gross`) || isFilled(`p-f${row}-employer`)).length;
  const hasMatch = isFilled("p-match-rate", "p-yours") && (isFilled("p-match-limit") || isFilled("p-match-cap"));
  const TO_DO = "To fill in";
  const states = {
    income: isFilled("p-province", "p-expenses") && (isFilled("p-gross") || isFilled("p-net")) ? "✓ Complete" : TO_DO,
    match: !byId("p-match").checked ? "None" : hasMatch ? "✓ Complete" : TO_DO,
    room: rooms > 0 ? `✓ ${rooms} of 3` : "Optional",
    monthly: monthly > 0 ? `✓ ${wholeDollars.format(monthly)} a month` : "Nothing planned",
    future: futures > 0 ? `✓ ${futures} later year${futures === 1 ? "" : "s"}` : "Optional",
    goal: plans === 3 ? "✓ Complete" : plans === 0 ? TO_DO : `${plans} of 3`,
    assumptions: isFilled("p-return", "p-high") ? "✓ Complete" : TO_DO
  };
  Object.entries(states).forEach(([name, text]) => {
    const label = byId(`part-${name}`);
    label.textContent = text;
    label.className = text === TO_DO ? "part-state to-do" : "part-state";
  });
}

// One part open at a time
const formParts = [...byId("profile-form").querySelectorAll("details")];
formParts.forEach((part) => part.addEventListener("toggle", () => {
  if (part.open) formParts.filter((other) => other !== part).forEach((other) => { other.open = false; });
}));

let roomWasTyped = false; // since the form was filled in or saved

// A new amount is about today, unless the date is changed after it.
// The date is shared, so the other amounts are brought up to today too.
ROOM_INPUTS.forEach(([id]) => byId(id).addEventListener("input", () => {
  byId("p-room-date").value = todayLocal();
  if (roomWasTyped) return;
  roomWasTyped = true;
  const room = getRoom(todayLocal());
  const others = ROOM_INPUTS.filter(([other, type]) => other !== id && room[type] && room[type].left !== profile.room[type]);
  others.forEach(([other, type]) => { byId(other).value = room[type].left; });
  if (others.length > 0) {
    byId("room-now").textContent = `Your ${others.map(([, type]) => type).join(" and ")} room was brought up to today, less the deposits you logged. Check it before you save.`;
  }
}));

// Read the room fields. Adds to the list of problems, and returns null if nothing was typed.
function readRoomForm(problems) {
  const room = {};
  ROOM_INPUTS.forEach(([id, type, max]) => {
    const text = byId(id).value.trim();
    room[type] = text === "" ? null : Number(text);
    const problem = room[type] === null ? "" : numberFrom(0, max)(room[type]);
    if (problem) problems.push(`"${type} room" ${problem}.`);
  });
  if (ROOM_INPUTS.every(([, type]) => room[type] === null)) return null;
  room.date = byId("p-room-date").value;
  if (!isRealDate(room.date) || room.date > todayLocal()) problems.push("\"Room on this date\" must be today or earlier.");

  // Nothing typed: keep the time, so deposits logged since then are still taken off
  const old = profile && profile.room;
  room.savedAt = old && !roomWasTyped ? old.savedAt : Date.now();
  return room;
}

byId("profile-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const newProfile = {
    income: {
      province: byId("p-province").value,
      payFrequency: Number(byId("p-frequency").value),
      bonusMonth: Number(byId("p-bonus-month").value)
    },
    employer: {
      offersMatch: byId("p-match").checked,
      contributionUnit: byId("p-yours-unit").value,
      alreadyDeducted: byId("p-deducted").checked
    },
    planned: {},
    assumptions: {},
    plan: Object.fromEntries(PLAN_SELECTS.map(([id, key]) => [key, byId(id).value || null]))
  };

  const problems = newProfile.income.province ? [] : ["Choose your province or territory."];
  PROFILE_NUMBERS.forEach(([id, path, name, min, max, isNeeded]) => {
    const text = byId(id).value.trim();
    const value = text === "" ? null : Number(text);
    const isUnused = path.startsWith("employer.") && !newProfile.employer.offersMatch;
    if (!isUnused && (isNeeded || value !== null)) {
      const problem = numberFrom(min, max)(value);
      if (problem) problems.push(`"${name}" ${problem}.`);
    }
    const keys = path.split(".");
    const last = keys.pop();
    (keys.length > 0 ? newProfile[keys[0]] : newProfile)[last] = isUnused ? null : value;
  });
  newProfile.room = readRoomForm(problems);
  newProfile.future = readFutureForm(problems);
  problems.push(...checkProfileRules(newProfile));
  if (problems.length > 0) {
    showProblems(byId("profile-message"), "Please fix this before saving:", problems);
    return;
  }

  save(PROFILE_KEY, newProfile);
  profile = newProfile;
  roomWasTyped = false;
  setUnsaved(false);
  byId("profile-message").textContent = "Profile saved.";
  if (goals) byId("profile-message").append(" ", makeButton("See the road to your goal", () => goTo("profile", "goal-path")));
  showEverything();
});

// ----- Debts -----

let editingDebtId = null; // the debt being edited, or null when adding a new one

function isHighInterest(debt) {
  return debt.balance > 0 && debt.apr >= (profile ? profile.assumptions.highInterestPct : 7);
}

function stopEditingDebt() {
  editingDebtId = null;
  byId("debt-form").reset();
  byId("debt-title").textContent = "Add a debt";
  byId("debt-submit").textContent = "Add debt";
  byId("debt-cancel").hidden = true;
}

function startEditingDebt(debt) {
  editingDebtId = debt.id;
  byId("debt-label").value = debt.label;
  byId("debt-institution").value = debt.institution ?? "";
  byId("debt-balance").value = debt.balance;
  byId("debt-apr").value = debt.apr;
  byId("debt-payment").value = debt.minPayment;
  byId("debt-part").open = true;
  byId("debt-title").textContent = "Edit debt";
  byId("debt-submit").textContent = "Save changes";
  byId("debt-cancel").hidden = false;
  byId("debt-message").textContent = "";
  byId("debt-form").scrollIntoView({ block: "center" });
  byId("debt-label").focus({ preventScroll: true });
}

byId("debt-cancel").addEventListener("click", stopEditingDebt);

byId("debt-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const values = {
    label: byId("debt-label").value.trim(),
    institution: byId("debt-institution").value.trim() || null,
    balance: Number(byId("debt-balance").value),
    apr: Number(byId("debt-apr").value),
    minPayment: Number(byId("debt-payment").value)
  };
  if (!values.label) {
    byId("debt-message").textContent = "Please type a label.";
    return;
  }
  const isEdit = debts.some((debt) => debt.id === editingDebtId);
  const newDebts = isEdit
    ? debts.map((debt) => (debt.id === editingDebtId ? { ...debt, ...values } : debt))
    : [...debts, { id: Math.max(Date.now(), ...debts.map((debt) => debt.id + 1)), ...values }];
  save(DEBTS_KEY, newDebts);
  debts = newDebts;
  stopEditingDebt();
  byId("debt-message").textContent = isEdit ? "Changes saved." : "Debt added.";
  showEverything();
});

function deleteDebt(debt) {
  if (!window.confirm(`Delete the debt "${debt.label}" of ${money.format(debt.balance)}? This cannot be undone.`)) return;
  const newDebts = debts.filter((other) => other.id !== debt.id);
  save(DEBTS_KEY, newDebts);
  debts = newDebts;
  if (editingDebtId === debt.id) stopEditingDebt();
  byId("debt-message").textContent = "Debt deleted.";
  showEverything();
}

// ----- The 36-month picture -----

function monthLabel(monthText) {
  const [year, month] = monthText.split("-").map(Number);
  return `${MONTH_NAMES[month - 1]} ${year}`;
}

// Everything the cash flow, the advice and the JSON file need. Returns null without a profile.
function getPicture(today) {
  if (!profile) return null;
  const { income, employer, planned, assumptions } = profile;
  const gross = income.grossAnnual;
  const plannedMonthly = toCents(Object.values(planned).reduce((total, amount) => total + amount, 0));
  const plan = {
    startMonth: addMonths(today.slice(0, 7), 1),
    income,
    employer,
    debts,
    planned: plannedMonthly,
    expenses: profile.monthlyExpenses,
    inflationPct: goals ? goals.inflationRate : DEFAULT_INFLATION,
    returnPct: assumptions.returnPct,
    // Money that is easy to reach: cash outside registered accounts
    startingCash: toCents(getAccounts(today).filter((item) => item.isLiquid).reduce((total, item) => total + item.balance, 0))
  };
  const months = projectCashFlow(plan);
  const yours = planContribution(employer, gross ?? 0);

  return {
    plan,
    months,
    plannedMonthly,
    yours,
    match: employerMatch(employer, gross ?? 0, yours),
    tax: gross ? estimateTakeHome(gross, income.province, yours) : null,
    provinceName: INCOME_TAX.provinces[income.province].name,
    deficits: months.filter((item) => item.net < 0),
    // What is left in the tightest month, without counting a bonus
    safeSurplus: Math.max(0, Math.floor(Math.min(...months.map((item) => item.net - item.bonus)))),
    essentials: toCents(profile.monthlyExpenses + debts.reduce((total, debt) => total + Math.min(debt.balance, debt.minPayment), 0)),
    payoffs: debts.map((debt) => {
      const { months: count } = debtPayoff(debt);
      return { debt, count, month: count === null ? null : addMonths(plan.startMonth, count - 1) };
    }),
    // The most expensive debt first
    highDebts: debts.filter(isHighInterest).sort((a, b) => b.apr - a.apr || a.balance - b.balance)
  };
}

function showProfileSummary(picture) {
  const info = entries.length > 0 ? getRecentSaving(todayLocal()) : null;
  byId("pace-hint").textContent = info
    ? `Your entries show about ${wholeDollars.format(info.monthly)} saved a month over the last 90 days.`
    : "What you plan to add each month from your take-home pay.";

  const box = byId("profile-summary");
  box.replaceChildren();
  if (!picture) return;
  const { income, employer } = profile;
  const first = picture.months[0];
  const grid = makeElement("div", undefined, "macro-grid");
  const pay = toCents(first.inflow - first.bonus);
  const cards = [[
    "Monthly take-home pay", wholeDollars.format(pay),
    `${income.netMonthly !== null ? "The amount you typed" : `Estimated with ${INCOME_TAX.year} tax rates`}. About ${wholeDollars.format(pay * 12 / income.payFrequency)} per pay.`
  ], [
    "Tax rate on your next dollar", picture.tax ? `${picture.tax.marginalRatePct}%` : "—",
    picture.tax ? `Federal plus ${picture.provinceName}, estimated.` : "Add your yearly pay before tax to see this."
  ]];
  if (employer.offersMatch) {
    const { received, full, missed } = picture.match;
    cards.push(["Employer match", `${wholeDollars.format(received)} of ${wholeDollars.format(full)}`,
      missed >= 1 ? `⚠ You are missing ${wholeDollars.format(missed)} a year.` : "You get the full match."]);
  }
  cards.forEach(([title, value, note]) => grid.appendChild(makeMacroCard(
    makeElement("h4", title), makeElement("p", value, "big"), makeElement("p", note, "hint"))));
  box.appendChild(grid);
}

function showDebts() {
  const rows = debts.map((debt) => {
    const buttons = makeElement("div", undefined, "row-buttons");
    const edit = makeButton("Edit", () => startEditingDebt(debt));
    const remove = makeButton("Delete", () => deleteDebt(debt), "delete");
    edit.setAttribute("aria-label", `Edit ${debt.label}`);
    remove.setAttribute("aria-label", `Delete ${debt.label}`);
    buttons.append(edit, remove);
    return {
      cells: [makeNameWithBadge(debt.institution ? `${debt.label}, ${debt.institution}` : debt.label, isHighInterest(debt) && "High interest"),
        amountCell(money.format(debt.balance)), amountCell(`${debt.apr}%`), amountCell(money.format(debt.minPayment)), buttons]
    };
  });
  byId("debt-list").replaceChildren(rows.length > 0
    ? makeCardTable(["Debt", amountHeading("Balance"), amountHeading("APR"), amountHeading("Minimum payment"), ""], rows)
    : makeElement("p", "No debts yet. Add credit cards, loans and lines of credit below. If you have none, leave this empty.", "hint"));
}

// One bar for each month, with a scale in dollars. Tap a bar, or move the slider, to read a month.
function makeFlowChart(months) {
  const values = months.map((item) => item.net);
  const highest = Math.max(0, ...values);
  const lowest = Math.min(0, ...values);
  const range = highest - lowest || 1;
  const chart = makeElement("div", undefined, "flow-chart");
  chart.setAttribute("role", "img");
  chart.setAttribute("aria-label", "Money left over or short in each of the 36 months. The slider and the table below have the same numbers.");
  months.forEach((item) => {
    const column = makeElement("div");
    const bar = makeElement("span", undefined, item.net < 0 ? "short" : "");
    bar.style.top = `${(highest - Math.max(0, item.net)) / range * 100}%`;
    bar.style.height = `${Math.abs(item.net) / range * 100}%`;
    column.appendChild(bar);
    chart.appendChild(column);
  });

  // The scale: zero, and the highest and lowest month when they are not too close to it
  const scale = makeElement("div", undefined, "flow-scale");
  scale.setAttribute("aria-hidden", "true");
  [0, highest, lowest].filter((value, index) => index === 0 || Math.abs(value) / range > 0.12).forEach((value) => {
    const label = makeElement("span", wholeDollars.format(value));
    label.style.top = `${(highest - value) / range * 100}%`;
    scale.appendChild(label);
  });
  const zero = makeElement("i", undefined, "flow-zero");
  zero.style.top = `${highest / range * 100}%`;
  chart.appendChild(zero);

  const years = makeElement("div", undefined, "flow-years");
  [1, 2, 3].forEach((year) => years.appendChild(makeElement("span", `Year ${year}`)));

  const details = makeElement("p", undefined, "flow-month");
  const slider = makeElement("input");
  slider.type = "range";
  slider.min = 0;
  slider.max = months.length - 1;
  slider.setAttribute("aria-label", "Month");
  const choose = (index) => {
    const { month, net } = months[index];
    const text = net < 0 ? `${monthLabel(month)}: ⚠ ${money.format(-net)} short` : `${monthLabel(month)}: ${money.format(net)} left over`;
    slider.value = index;
    slider.setAttribute("aria-valuetext", text);
    details.textContent = text;
    details.className = net < 0 ? "flow-month bad" : "flow-month";
    [...chart.children].forEach((column, position) => column.classList.toggle("chosen", position === index));
  };
  slider.addEventListener("input", () => choose(Number(slider.value)));
  chart.addEventListener("click", (event) => {
    const { left, width } = chart.getBoundingClientRect();
    choose(Math.min(months.length - 1, Math.max(0, Math.floor((event.clientX - left) / width * months.length))));
  });
  choose(Math.max(0, values.findIndex((value) => value < 0))); // the first short month, or the first month

  const box = makeElement("div", undefined, "flow-box");
  box.append(scale, chart, years, slider, details);
  return box;
}

// Debt paid and savings added by the end of each year
function makeTotalBars(years) {
  const longest = Math.max(1, ...years.flatMap((year) => [year.debtPaid, year.savingsAdded]));
  const box = makeElement("div");
  years.forEach((year, index) => {
    box.appendChild(makeElement("h4", `End of year ${index + 1} (${monthLabel(year.lastMonth)})`));
    [["Debt paid off", year.debtPaid, "debt"], ["Savings added", year.savingsAdded, ""]].forEach(([name, value, className]) => {
      const line = makeElement("div", undefined, "total-bar");
      const bar = makeElement("div", undefined, className);
      bar.style.width = `${Math.max(0, value) / longest * 100}%`;
      line.append(makeElement("span", name), bar, makeElement("span", wholeDollars.format(value)));
      box.appendChild(line);
    });
  });
  return box;
}

function periodLabel(group, index) {
  if (cashView === 1) return monthLabel(group.month);
  const name = cashView === 3 ? `Quarter ${index + 1}` : `Year ${index + 1}`;
  return `${name}, to ${monthLabel(group.lastMonth)}`;
}

function showCashFlow(picture) {
  const box = byId("cash-flow");
  if (!picture) {
    box.replaceChildren(makeElement("p", "Save your profile first. Then you will see your income, spending, debts and savings for the next 36 months.", "hint"),
      makeButton("Go to your profile", () => goTo("profile", "profile-form"), ""));
    return;
  }
  const { plan } = picture;
  const deductible = plan.income.grossAnnual ? profile.planned.RRSP + profile.planned.FHSA : 0;
  const withRefunds = showsRefunds && deductible > 0;
  const months = withRefunds ? projectCashFlow({ ...plan, deductible }) : picture.months;
  const deficits = months.filter((item) => item.net < 0);
  const refunds = months.filter((item) => item.refund > 0);

  const refundBox = makeElement("label", undefined, "check");
  const refundInput = makeElement("input");
  refundInput.type = "checkbox";
  refundInput.id = "show-refunds";
  refundInput.checked = withRefunds;
  refundInput.disabled = deductible === 0;
  refundInput.addEventListener("change", () => {
    showsRefunds = refundInput.checked;
    showCashFlow(getPicture(todayLocal()));
    byId("show-refunds").focus();
  });
  refundBox.append(refundInput, "Add the tax refunds I could get in April");
  const refundNote = makeElement("p", deductible === 0
    ? "Needs your yearly pay before tax, and a monthly RRSP or FHSA plan outside work, in your profile."
    : withRefunds
    ? `Expected: ${refunds.map((item) => `${money.format(item.refund)} in ${monthLabel(item.month)}`).join(", ")}. Only for the deposits in this projection. ` +
      "It depends on the rest of your tax return, so your advice never counts on it."
    : "Refunds are left out until you add them, because they are not certain.", "hint");

  const status = deficits.length > 0
    ? makeElement("p", `⚠ ${deficits.length} of 36 months are short of money. The first is ${monthLabel(deficits[0].month)}, by ${wholeDollars.format(Math.ceil(-deficits[0].net))}.`, "bad")
    : makeElement("p", `✅ No month is short of money. In your tightest month, about ${wholeDollars.format(picture.safeSurplus)} is left over.`, "good");

  const payoffs = makeElement("ul");
  picture.payoffs.filter(({ debt }) => debt.balance > 0).forEach(({ debt, count, month }) => {
    const text = count === null
      ? `${debt.label} (${debt.apr}%): never paid off at this payment, because it barely covers the interest.`
      : `${debt.label} (${debt.apr}%): paid off in ${monthLabel(month)}, after ${count} payment${count === 1 ? "" : "s"}.`;
    const item = makeElement("li", text, count === null ? "bad" : "");
    if (isHighInterest(debt)) item.append(" ", makeElement("span", "High interest", "tag warning"));
    payoffs.appendChild(item);
  });

  const pills = makeElement("div", undefined, "pills");
  [[1, "Monthly"], [3, "Quarterly"], [12, "Yearly"]].forEach(([size, name]) => {
    const pill = makeButton(name, () => {
      cashView = size;
      showCashFlow(picture);
      byId("cash-flow").querySelector("[aria-pressed=true]").focus();
    }, "");
    pill.setAttribute("aria-pressed", String(cashView === size));
    pills.appendChild(pill);
  });

  const rows = groupMonths(months, cashView).map((group, index) => ({
    className: group.deficits > 0 ? "short" : "",
    cells: [
      `${group.deficits > 0 ? "⚠ " : ""}${periodLabel(group, index)}`,
      ...[group.inflow, group.expenses, group.debtPayments, group.contributions, group.net, group.debtLeft, group.savingsAdded]
        .map((value) => amountCell(money.format(value)))
    ]
  }));

  box.replaceChildren(
    status,
    refundBox, refundNote,
    makeElement("h3", "Money left over each month"),
    makeFlowChart(months),
    makeElement("h3", "Debt paid off and savings added"),
    makeTotalBars(groupMonths(months, 12)),
    ...(payoffs.children.length > 0 ? [makeElement("h3", "When each debt ends"), payoffs] : []),
    makeElement("h3", "Breakdown"),
    pills,
    makeWideTable("Cash flow breakdown", ["Period", ...["Income", "Living expenses", "Debt payments", "Your contributions", "Left over", "Debt left", "Savings added"].map(amountHeading)], rows),
    makeElement("p", `Uses ${plan.inflationPct}% inflation (${goals ? "from your goals" : "until you save your goals"}) and a ${plan.returnPct}% yearly return. ` +
      "Raises and inflation are applied once a year. Savings added include the employer match and growth. A payment that ends is left over, not saved. " +
      "Estimates only: a month with an extra payday is not shown apart.", "hint")
  );
}

function showProfileResults() {
  const picture = getPicture(todayLocal());
  showProfileSummary(picture);
  showDebts();
  showCashFlow(picture);
  showRoom(todayLocal());
}

// ----- Contribution room -----
//
// Rules in specs/010/spec.md. When something is not known, show less room, never more.

// The room left today, as { TFSA: { left, over, older }, ... }. Accounts without a typed amount are missing.
function getRoom(today) {
  const room = profile && profile.room;
  const result = {};
  if (!room) return result;
  LIMITED_TYPES.filter((type) => (room[type] ?? null) !== null).forEach((type) => {
    const deposits = entries.filter((entry) => typeOf(entry.product) === type && entry.amount > 0);
    const after = deposits.filter((entry) => entry.date > room.date);
    // An entry's id is the time it was added, so it shows older deposits that were logged later
    const older = deposits.filter((entry) => entry.date <= room.date && entry.id > room.savedAt);
    const later = toCents(sumAmounts([...after, ...older]));
    let total = room[type];
    if (type === "TFSA") { // each January 1 adds the new year's limit
      for (let year = Number(room.date.slice(0, 4)) + 1; year <= Number(today.slice(0, 4)); year++) {
        total += TAX_FACTS[year] ? TAX_FACTS[year].tfsaLimit : 0;
      }
    }
    result[type] = {
      left: toCents(Math.max(0, total - later)),
      over: toCents(Math.max(0, later - total)),
      older: toCents(sumAmounts(older)) // the person may have counted these already
    };
  });
  return result;
}

// Room typed in an earlier year misses this year's new RRSP and FHSA room
function isRoomOld(today) {
  return Boolean(profile && profile.room && profile.room.date.slice(0, 4) < today.slice(0, 4));
}

function showRoom(today) {
  const room = getRoom(today);
  const parts = Object.entries(room).map(([type, { left, over }]) =>
    over > 0 ? `${type} ⚠ ${money.format(over)} over` : `${type} ${money.format(left)}`);
  byId("room-now").textContent = parts.length === 0 ? "" : `Room left now, after the deposits you logged: ${parts.join(", ")}.` +
    (isRoomOld(today) ? " ⚠ Your numbers are from last year or earlier. Only the new TFSA limit was added, so please update them." : "") +
    Object.entries(room).filter(([, { older }]) => older > 0).map(([type, { older }]) =>
      ` This takes off ${money.format(older)} of ${type} deposits dated on or before ${longDate(profile.room.date)}, because you logged them later. If your number already counted them, type your ${type} room again.`).join("");
}

// ----- Financial consultation -----
//
// Works out the whole plan again each time the data changes (rules in specs/012/spec.md).
// Rates and fees come from market.js, and the math from simulator.js.
// When something is not known, use less room and a smaller gain, never more.

const SMALLEST_MOVE = 50;    // dollars
const SMALLEST_GAIN = 10;    // dollars a year. Smaller gains are not worth a step.
const DEFAULT_FUND_FEE = 2;  // % a year, for a mutual fund without a typed fee
const INSURED_LIMIT = 100000; // CDIC covers this much per category at each member

const GIC_YEARS = { short: 1, medium: 3, long: 5 };
const HORIZONS = { short: "Under 3 years", medium: "3 to 10 years", long: "Over 10 years" };
const RISKS = { low: "Low", medium: "Medium", high: "High" };
const GOALS = { home: "Buy a home", retirement: "Retirement", other: "Something else" };

// The share of stocks to compare, in %. The person chooses the fund. 0 means a cash fund.
const STOCK_SHARES = {
  short: { low: [0], medium: [0], high: [0] },
  medium: { low: [40], medium: [40, 60], high: [60] },
  long: { low: [40, 60], medium: [60, 80], high: [80, 100] }
};

function yourPlan() {
  const saved = (profile && profile.plan) || {};
  return {
    emergencyMonths: saved.emergencyMonths ?? BUFFER_MONTHS,
    horizon: saved.horizon || "short",
    risk: saved.risk || "medium",
    goal: saved.goal || null
  };
}

function highestRate(list, readRate) {
  return list.reduce((best, item) => (best === null || readRate(item) > readRate(best) ? item : best), null);
}

// The best regular savings rate without conditions, or null
function bestSavings(type) {
  const place = LIMITED_TYPES.includes(type) ? type : "Savings";
  return highestRate(MARKET.savings.filter((item) => !item.condition && item.accounts.includes(place)), (item) => item.ratePct);
}

// The best GIC for a number of years, as { institution, ratePct, years }, or null
function bestGic(type, years) {
  const place = LIMITED_TYPES.includes(type) ? type : "Non-registered";
  const best = highestRate(MARKET.gics.filter((item) => item.rates[years] && item.accounts.includes(place)), (item) => item.rates[years]);
  return best && { institution: best.institution, ratePct: best.rates[years], years };
}

function gicText(gic) {
  return `${gic.years}-year GIC at ${gic.ratePct}% (${gic.institution})`;
}

function etfsWith(shares) {
  return MARKET.etfs.filter((item) => shares.includes(item.stocksPct));
}

function freeBrokerages() {
  return new Intl.ListFormat("en-CA", { type: "disjunction" }).format(
    MARKET.brokerages.filter((item) => item.isFree).map((item) => item.institution));
}

// The highest fee among the all-in-one ETFs we list, so that the saving is never too big
function lowFee() {
  return Math.max(...MARKET.etfs.filter((item) => item.stocksPct > 0).map((item) => item.merPct));
}

function countMonths(value) {
  const count = Math.ceil(value);
  return `${count} month${count === 1 ? "" : "s"}`;
}

// Is your tax rate likely to be much higher later? Then an RRSP deduction is worth more later,
// so the TFSA comes first (SOURCES.md, section 5). Returns { now, later, year }, or null.
// Future pay changes only the order. It is never counted as money you have.
const TAX_RATE_JUMP = 5; // points
function getTaxJump(picture, today) {
  if (!picture || !picture.tax) return null;
  const { income, future } = profile;
  const thisYearNumber = Number(today.slice(0, 4));
  const last = goals ? thisYearNumber + goals.retirementAge - ageNow(today) : Infinity;
  const rates = (future?.steps ?? []).filter((step) => step.grossAnnual && step.year > thisYearNumber && step.year < last).map((step) => {
    // Brackets rise with prices, so compare in today's dollars
    const gross = step.grossAnnual / Math.pow(1 + picture.plan.inflationPct / 100, step.year - thisYearNumber);
    return { year: step.year, ratePct: estimateTakeHome(gross, income.province, planContribution(profile.employer, gross)).marginalRatePct };
  });
  const highest = highestRate(rates, (item) => item.ratePct);
  if (!highest || highest.ratePct < picture.tax.marginalRatePct + TAX_RATE_JUMP) return null;
  return { now: picture.tax.marginalRatePct, later: highest.ratePct, year: highest.year };
}

// How much more you need to contribute each month for the full match
function matchGap({ match, yours }) {
  return Math.max(0, match.needed - yours) / 12;
}

// Everything the Advice view shows.
//   steps:  in order. Each one is { id, title, amount, from, to, instrument, benefit, yearly, oneTime, how }, and maybe:
//             when - text such as "Each month";  isWaiting - it starts after another step;
//             etfs - options to compare;  move - for "I made this move";  editAccount - details to update afterwards
//   later:  the same, for GICs that have not matured
function getPlan(today) {
  const picture = getPicture(today);
  const accounts = getAccounts(today);
  const chosen = yourPlan();
  const room = getRoom(today);
  const taxRate = picture && picture.tax ? picture.tax.marginalRatePct : EXAMPLE_TAX_RATE;
  const essentials = picture ? picture.essentials : 0;
  const needsExpenses = !picture || profile.monthlyExpenses <= 0; // then the emergency fund is not known
  const isShort = picture !== null && picture.deficits.length > 0;
  const surplus = picture ? picture.safeSurplus : 0;
  const plannedMonthly = picture ? Math.floor(picture.plannedMonthly) : 0;

  const taxJump = getTaxJump(picture, today);
  const order = taxJump ? ["FHSA", "TFSA", "RRSP"] : ["FHSA", "RRSP", "TFSA"];
  const orderNote = taxJump ? [`Why the TFSA is before the RRSP: your tax rate could go from ${taxJump.now}% to about ${taxJump.later}% by ${taxJump.year}. An RRSP deduction would save you more then.`] : [];

  const steps = [];
  const later = [];
  const dollars = (value) => wholeDollars.format(value);
  const best = bestSavings("Savings");

  // The money that can move now. "left" goes down as steps use it, so nothing is used twice.
  const cash = accounts.filter((item) => item.isLiquid).map((item) => ({ ...item, left: item.balance }))
    .sort((a, b) => a.rate - b.rate);
  const gics = accounts.filter((item) => item.kind === "gic" && !item.isLiquid && !item.isRegistered && item.type !== null)
    .map((item) => ({ ...item, left: item.balance }));
  const totalOf = (list) => toCents(list.reduce((total, item) => total + item.left, 0));
  const logged = totalOf(cash);

  // What one account can give. Chequing always keeps one month of essentials.
  const available = (account) => (account.type === "Chequing"
    ? Math.min(account.left, totalOf(cash.filter((item) => item.type === "Chequing")) - essentials)
    : account.left);

  // Take up to "most" from cash, but keep "fund" in total. Then up to the rest from GICs, for later.
  // "makeStep" gets (account, amount) and returns a step. Gives back what was used, as { now, later }.
  const take = (most, fund, makeStep) => {
    let space = Math.floor(most);
    const use = (account, limit, list) => {
      const amount = Math.floor(Math.min(limit, space));
      if (amount < SMALLEST_MOVE) return;
      const step = makeStep(account, amount);
      if ((step.yearly || 0) + (step.oneTime || 0) < SMALLEST_GAIN) return;
      list.push(step);
      account.left = toCents(account.left - amount);
      space -= amount;
    };
    cash.forEach((account) => use(account, Math.min(available(account), totalOf(cash) - fund), steps));
    const now = Math.floor(most) - space;
    gics.forEach((account) => use(account, account.left, later));
    return { now, later: Math.floor(most) - space - now };
  };

  // ----- 1. Short months, and too much in an account -----
  if (isShort) {
    const gap = Math.ceil(-Math.min(...picture.deficits.map((item) => item.net)));
    const total = picture.deficits.reduce((sum, item) => sum - item.net, 0);
    const isPlan = plannedMonthly >= gap;
    steps.push({
      id: "short-months",
      title: `Free up ${dollars(gap)} a month`,
      when: "Each month",
      amount: `${dollars(gap)} a month`,
      from: isPlan ? "Your planned contributions" : "Your monthly spending",
      to: "Chequing, for bills",
      instrument: isPlan ? "Pause automatic contributions" : "Lower one or two regular bills",
      benefit: `Covers ${dollars(total)} of shortfalls over the next 36 months, starting in ${monthLabel(picture.deficits[0].month)}.`,
      how: [
        "Open 3-Year Cash Flow and find the first short month.",
        isPlan ? "Pause planned contributions until every month is above zero. Keep the part that earns an employer match."
          : "List your five largest bills. Ask for a lower rate on phone, internet and insurance first.",
        "Update your profile. This plan changes right away."
      ]
    });
  }

  Object.entries(room).forEach(([type, { over }]) => {
    const extra = toCents(over - (type === "RRSP" ? 2000 : 0)); // the CRA allows 2,000 extra in an RRSP
    if (extra <= 0) return;
    steps.push({
      id: `over-${type}`,
      title: `Check ${money.format(extra)} over your ${type} room`,
      amount: money.format(extra),
      from: `Your ${type}`,
      to: "Your chequing or savings",
      instrument: "Withdrawal of the extra amount",
      benefit: `Avoids a penalty tax of 1% a month: about ${dollars(extra * 0.12)} a year.`,
      how: [
        `Pause new deposits to your ${type}.`,
        "Check your room in CRA My Account and in your own records first. You may have more than you typed here.",
        "If you are over, ask your bank how to take out the extra, and check canada.ca for the form to file."
      ]
    });
  });

  // ----- 2. One month of essentials -----
  // The monthly surplus has one main use at a time. Later uses wait for it.
  let surplusUse = null;
  if (picture && !needsExpenses && logged < essentials) {
    const gap = Math.ceil(essentials - logged);
    surplusUse = "buffer";
    steps.push({
      id: "buffer",
      title: `Build one month of essentials: ${dollars(gap)} to go`,
      when: "Each month",
      amount: surplus >= 10 ? `${dollars(gap)}, at ${dollars(surplus)} a month` : dollars(gap),
      from: surplus >= 10 ? "Your monthly surplus" : "A raise, a bonus or a lower bill",
      to: `Savings at ${best.institution}`,
      instrument: `${best.product} at ${best.ratePct}%`,
      benefit: `Pays one month of bills without borrowing, and earns ${dollars(gap * best.ratePct / 100)} a year.` +
        (surplus >= 10 ? ` Done in about ${countMonths(gap / surplus)}.` : ""),
      yearly: gap * best.ratePct / 100,
      how: [
        "Set up an automatic transfer for the day after payday.",
        "Keep this money for emergencies only.",
        "Log each deposit here."
      ]
    });
  }

  // ----- 3. Employer match -----
  let monthlyLeft = surplus;
  if (picture && picture.match.missed >= 1) {
    const { match } = picture;
    const full = Math.ceil(matchGap(picture));
    const affordable = isShort ? 0 : surplus + plannedMonthly;
    const amount = affordable >= 10 ? Math.min(full, affordable) : full;
    const gain = match.missed * amount / full;
    steps.push({
      id: "match",
      title: `Get ${dollars(gain)} more a year from your employer`,
      when: surplusUse ? "After the step above" : "Each month",
      isWaiting: surplusUse !== null || affordable < 10,
      amount: `${dollars(amount)} a month`,
      from: "Your pay",
      to: "Your workplace plan",
      instrument: "Group RRSP, DPSP or pension contribution",
      benefit: `Your employer adds ${dollars(gain)} a year that you do not get now.` +
        (affordable < 10 ? " Free up this amount in your budget first." : ""),
      yearly: gain,
      how: [
        "Ask payroll or HR for the form to raise your contribution.",
        `Raise it by ${dollars(amount)} a month.` + (amount > surplus ? " Pause other planned contributions to pay for it." : ""),
        "Check your next pay stub, then update your profile."
      ]
    });
    monthlyLeft = Math.max(0, monthlyLeft - amount);
  }

  // ----- 4. High-interest debt -----
  // One month of essentials stays. The rest of the emergency fund waits (specs/007).
  const owed = picture ? picture.highDebts.map((debt) => ({ ...debt })) : [];
  if (!isShort && !needsExpenses) {
    owed.forEach((debt) => {
      const paid = take(debt.balance, essentials, (account, amount) => {
        // The interest you stop earning is taken off
        const gain = toCents(amount * (debt.apr - account.rate) / 100);
        return {
          id: "debt",
          title: `Pay ${dollars(amount)} off ${debt.label}`,
          amount: dollars(amount),
          from: accountName(account),
          to: `${debt.label}${debt.institution ? ` at ${debt.institution}` : ""}, ${debt.apr}% APR`,
          instrument: "One-time payment on the debt",
          benefit: `Saves about ${dollars(gain)} in the next year, after the interest you stop earning.`,
          yearly: gain,
          how: [
            "Ask the lender if there is a fee for paying early.",
            "Make the payment, and keep paying the minimum on time.",
            `At least ${dollars(essentials)}, one month of essentials, stays in cash.`
          ],
          move: { from: account.name, to: debt.label, type: "debt", amount, saved: gain, debtId: debt.id }
        };
      });
      debt.balance = toCents(debt.balance - paid.now);
    });

    const next = owed.find((debt) => debt.balance > 0);
    const extra = Math.floor(monthlyLeft + (picture.match.missed >= 1 ? 0 : plannedMonthly));
    if (next && extra >= 10) {
      const now = debtPayoff(next);
      const faster = debtPayoff(next, extra);
      const gain = toCents(now.interest36 - faster.interest36);
      steps.push({
        id: "debt-monthly",
        title: `Pay ${dollars(extra)} a month extra on ${next.label}`,
        when: surplusUse ? "After one month of essentials is saved" : "Each month",
        isWaiting: surplusUse !== null,
        amount: `${dollars(extra)} a month, on top of ${dollars(next.minPayment)}`,
        from: plannedMonthly > 0 ? "Your monthly surplus and paused contributions" : "Your monthly surplus",
        to: `${next.label}, ${next.apr}% APR`,
        instrument: "Automatic extra payment",
        benefit: `Saves about ${dollars(gain)} in interest over 3 years` +
          (faster.months ? `. Paid off in ${countMonths(faster.months)}${now.months ? ` instead of ${now.months}` : ""}.` : "."),
        yearly: gain / 3,
        how: [
          "Set up an automatic payment for the day after payday.",
          "Stop using this card or credit line for new purchases.",
          "Update the balance here once a month."
        ]
      });
      surplusUse = surplusUse || "debt";
    }
  }
  const hasDebtLeft = owed.some((debt) => debt.balance > 0);

  // ----- 5. Emergency fund -----
  const fund = toCents(essentials * (hasDebtLeft ? 1 : chosen.emergencyMonths));
  const fundGap = Math.ceil(fund - totalOf(cash));
  const isFundShort = !needsExpenses && fundGap > 0;
  if (isFundShort && !surplusUse && !isShort && monthlyLeft >= 10) {
    surplusUse = "fund";
    steps.push({
      id: "fund",
      title: `Fill your emergency fund: ${dollars(fundGap)} to go`,
      when: "Each month",
      amount: `${dollars(fundGap)}, at ${dollars(monthlyLeft)} a month`,
      from: "Your monthly surplus",
      to: `Savings at ${best.institution}`,
      instrument: `${best.product} at ${best.ratePct}%`,
      benefit: `Covers ${countMonths(chosen.emergencyMonths)} of essentials (${dollars(fund)}) in about ${countMonths(fundGap / monthlyLeft)}, ` +
        `and earns ${dollars(fundGap * best.ratePct / 100)} a year when full.`,
      yearly: firstYearInterest(Math.min(monthlyLeft, fundGap / 12), best.ratePct),
      how: [
        "Set up an automatic transfer for the day after payday.",
        "Keep it apart from your spending money.",
        "Log each deposit here."
      ]
    });
  }

  // ----- 6. Registered accounts -----
  // Worked out before the better rates, because it uses some of the same money
  const firstRegistered = steps.length;
  const canInvest = picture !== null && !isShort && !needsExpenses && !hasDebtLeft;
  const usesRrsp = chosen.horizon !== "short"; // RRSP withdrawals are taxed
  const gross = picture ? profile.income.grossAnnual : null;
  const monthsLeft = 12 - Number(today.slice(5, 7));
  const work = picture ? (picture.yours + picture.match.received) / 12 : 0;
  const planned = picture ? profile.planned : {};
  const usedRoom = { FHSA: 0, RRSP: 0, TFSA: 0 };

  // Room left after what is still planned this year, at home and at work
  const free = (type) => {
    if (!room[type]) return 0;
    const left = room[type].left - (planned[type] + (type === "RRSP" ? work : 0)) * monthsLeft - usedRoom[type];
    if (type !== "FHSA") return left;
    const deposits = sumAmounts(entries.filter((entry) => typeOf(entry.product) === "FHSA" && entry.amount > 0));
    return Math.min(left, FHSA_LIFETIME - deposits - usedRoom.FHSA);
  };

  // The tax saved by an FHSA or RRSP contribution
  let deducted = picture && picture.tax ? picture.yours + (planned.FHSA + planned.RRSP) * 12 : 0;
  const deduct = (amount) => {
    if (!picture.tax) return toCents(amount * taxRate / 100);
    const before = estimateTakeHome(gross, profile.income.province, deducted).net;
    deducted += amount;
    return toCents(estimateTakeHome(gross, profile.income.province, deducted).net - before);
  };
  // The income that is above the lowest federal bracket
  const aboveBracket = () => (picture && picture.tax
    ? Math.max(0, estimateTakeHome(gross, profile.income.province, deducted).taxable - INCOME_TAX.federal.brackets[1][0]) : 0);
  const limits = {
    FHSA: () => free("FHSA"),
    RRSP: () => (usesRrsp ? Math.min(free("RRSP"), aboveBracket()) : 0),
    TFSA: () => free("TFSA")
  };

  // What to hold inside: a GIC with a known rate, and funds to compare
  const inside = (type) => {
    // Money for emergencies must not be locked in
    const savings = isFundShort ? bestSavings(type) : null;
    if (savings) return { ratePct: savings.ratePct, place: savings.institution, text: `${savings.product} at ${savings.ratePct}% (${savings.institution})`, etfs: [] };
    const gic = bestGic(type, GIC_YEARS[chosen.horizon]);
    return { ratePct: gic.ratePct, place: gic.institution, text: gicText(gic), etfs: etfsWith(STOCK_SHARES[chosen.horizon][chosen.risk]) };
  };
  const insideText = (choice) => (choice.etfs.length === 0 ? choice.text
    : `${choice.text}, or an ETF from the list`);
  const placeText = (type, choice) => `${type} at ${choice.place}` +
    (choice.etfs.length > 0 ? ", or at a brokerage for ETFs" : "");
  const insideSteps = (choice) => (choice.etfs.length === 0 ? [] : [
    `For the GIC, open the account at ${choice.place}. For an ETF, open it at a brokerage with $0 trades: ${freeBrokerages()}.`,
    chosen.horizon === "short" ? "A cash ETF is not covered by deposit insurance, and its rate changes. You need this money soon, so avoid stocks."
      : "ETFs can fall as well as grow. Choose the share of stocks you could keep through a bad year."
  ]);

  if (canInvest) {
    order.forEach((type) => {
      const choice = inside(type);
      const sent = take(limits[type](), fund, (account, amount) => {
        const isDeducted = type !== "TFSA";
        const oneTime = isDeducted ? deduct(amount) : 0;
        // Outside, the interest is taxed. Inside, it is not.
        const yearly = toCents(amount * (choice.ratePct - account.rate * (1 - taxRate / 100)) / 100);
        const own = accounts.find((item) => item.type === type);
        return {
          id: `register-${type}`,
          title: `Move ${dollars(amount)} into your ${type}`,
          when: account.kind === "gic" && !account.isMatured ? maturityText(account) : undefined,
          amount: `${dollars(amount)} of your ${dollars(room[type].left)} room`,
          from: `${accountName(account)}, ${rateText(account)}`,
          to: placeText(type, choice),
          instrument: insideText(choice),
          benefit: (isDeducted ? `Lowers your income tax by about ${dollars(oneTime)}, once. ` : "") +
            `Earns about ${dollars(Math.max(0, yearly))} more a year after tax, with the ${choice.text.split(" at ")[0]}.`,
          yearly: Math.max(0, yearly),
          oneTime,
          etfs: choice.etfs,
          how: [
            ...(type === "TFSA" ? orderNote : []),
            `Confirm your ${type} room in CRA My Account. Going over it costs 1% a month.`,
            ...(type === "FHSA" ? ["You need to be a first-time home buyer to open one."] : []),
            ...insideSteps(choice),
            `Move the money, then click "I made this move" to log both sides.`
          ],
          move: { from: account.name, to: `your ${type}`, type, product: own ? own.name : type, amount, saved: isDeducted ? oneTime : Math.max(0, yearly) }
        };
      });
      usedRoom[type] += sent.now + sent.later;
    });
  }
  const registered = steps.splice(firstRegistered);

  // ----- Better rate for the cash that is left -----
  const ownBest = highestRate(cash.filter((item) => item.type !== "Chequing" && !item.isAssumed && !item.isMatured), (item) => item.rate);
  const usesOwn = ownBest !== null && ownBest.rate >= best.ratePct;
  const target = usesOwn ? ownBest.rate : best.ratePct;
  cash.forEach((account) => {
    if (account.type === "Chequing" && needsExpenses) return;
    const amount = Math.floor(available(account));
    const gain = extraFromRate(amount, account.rate, target, 1);
    if (amount < SMALLEST_MOVE || gain < SMALLEST_GAIN) return;
    const place = usesOwn ? accountName(ownBest) : `${best.product} at ${best.institution}`;
    steps.push({
      id: "better-rate",
      title: `Move ${dollars(amount)} to a ${target}% savings account`,
      amount: dollars(amount),
      from: `${accountName(account)}, ${rateText(account)}`,
      to: place,
      instrument: `Savings account at ${target}%. You can take the money out at any time.`,
      benefit: `Earns ${dollars(gain)} more in the first year, and ${dollars(extraFromRate(amount, account.rate, target, 3))} over 3 years, before tax.`,
      yearly: gain,
      how: [
        ...(usesOwn ? [] : [`Open the account online with ${best.institution} and link your bank.`]),
        "Move a small amount first. When it arrives, move the rest.",
        ...(amount > INSURED_LIMIT ? [`Deposit insurance covers ${dollars(INSURED_LIMIT)} per category at each bank, so split a larger amount.`] : []),
        ...(isFundShort || needsExpenses ? [] : [`Your emergency fund (${dollars(fund)}) stays easy to reach.`]),
        usesOwn ? "Click \"I made this move\" to log both sides." : "Then update the bank and rate in your account details."
      ],
      ...(usesOwn ? { move: { from: account.name, to: ownBest.name, type: "account", product: ownBest.name, amount, saved: gain } }
        : { editAccount: account.name })
    });
  });
  steps.push(...registered);

  // ----- 7. Money already inside accounts -----
  accounts.forEach((account) => {
    // Cash, or a GIC that ended, inside a TFSA, RRSP or FHSA
    if (account.isRegistered && (account.kind === "cash" || account.kind === "gic")) {
      const choice = inside(account.type);
      const gain = extraFromRate(account.balance, account.rate, choice.ratePct, 1);
      if (gain < SMALLEST_GAIN) return;
      const isLater = account.kind === "gic" && !account.isMatured;
      (isLater ? later : steps).push({
        id: "inside-cash",
        title: `Put ${dollars(account.balance)} to work inside your ${account.type}`,
        when: isLater ? maturityText(account) : undefined,
        amount: dollars(account.balance),
        from: `${accountName(account)}, ${rateText(account)}`,
        to: `The same type of account: ${placeText(account.type, choice)}`,
        instrument: insideText(choice),
        benefit: `Earns ${dollars(gain)} more in the first year with the ${choice.text.split(" at ")[0]}, tax-sheltered.`,
        yearly: gain,
        etfs: choice.etfs,
        how: [
          `Do not withdraw the money. Ask the new place for a direct ${account.type} transfer, which does not use room.`,
          "Ask your current bank about a transfer fee. Many places pay it back.",
          ...insideSteps(choice),
          "Then update the details of this account."
        ],
        editAccount: account.name
      });
    }

    // A fund with a high fee
    if (account.kind === "invested" && (account.holding === "fund" || account.merPct !== null)) {
      const fee = account.merPct ?? DEFAULT_FUND_FEE;
      const gain = feeSaving(account.balance, fee, lowFee(), 1);
      if (gain < SMALLEST_GAIN) return;
      const soon = chosen.horizon === "short" ? bestGic(account.type, 1) : null;
      steps.push({
        id: "fund-fee",
        title: `Cut the fee on ${dollars(account.balance)} in ${account.name}`,
        amount: dollars(account.balance),
        from: `${accountName(account)}, ${fee}% yearly fee${account.merPct === null ? " (assumed)" : ""}`,
        to: account.isRegistered ? `The same type of account (${account.type}) at a brokerage with $0 trades` : "A brokerage account with $0 trades",
        instrument: `All-in-one ETF with a fee of about ${lowFee()}%, from the list`,
        benefit: `Saves about ${dollars(gain)} in fees each year, and ${dollars(feeSaving(account.balance, fee, lowFee(), 3))} over 3 years.`,
        yearly: gain,
        etfs: etfsWith([40, 60, 80, 100]),
        how: [
          "Find the share of stocks in your fund today. Compare it with ETFs that have about the same share.",
          account.isRegistered ? `Ask the new place for a direct ${account.type} transfer. Do not withdraw the money.`
            : "Selling outside a registered account can mean tax on the gain. Check that first.",
          `Brokerages with $0 trades: ${freeBrokerages()}.`,
          "Ask about fees for selling the fund or moving the account.",
          ...(soon ? [`If you need this money within 3 years, compare it with a ${gicText(soon)} instead.`] : [])
        ],
        editAccount: account.name
      });
    }
  });

  // ----- 8. The monthly surplus -----
  if (canInvest && !surplusUse && monthlyLeft >= 10) {
    const [startYear] = picture.plan.startMonth.split("-").map(Number);
    const facts = TAX_FACTS[startYear];
    const isNewYear = startYear > Number(today.slice(0, 4));
    let rest = Math.floor(monthlyLeft);
    // Room for the next 12 months, without what is already planned. The new year's limit counts only if it starts next month.
    const yearRoom = (type) => {
      if (!room[type]) return 0;
      const added = isNewYear && facts ? { FHSA: facts.fhsaLimit, TFSA: facts.tfsaLimit, RRSP: Math.min(facts.rrspLimit, (gross || 0) * 0.18) }[type] : 0;
      const lifetime = type === "FHSA" ? free("FHSA") + added : Infinity;
      return Math.min(lifetime, room[type].left + added - usedRoom[type] - (planned[type] + (type === "RRSP" ? work : 0)) * 12);
    };
    [...order, "Savings"].forEach((type) => {
      let most = Infinity;
      if (type !== "Savings") most = yearRoom(type) / 12;
      if (type === "RRSP") most = usesRrsp ? Math.min(most, aboveBracket() / 12) : 0;
      const amount = Math.floor(Math.min(rest, most));
      if (amount < 10) return;
      rest -= amount;
      const isDeducted = type === "FHSA" || type === "RRSP";
      const choice = type === "Savings" ? { ratePct: target, place: usesOwn ? accountName(ownBest) : best.institution, text: `Savings account at ${target}%`, etfs: [] } : inside(type);
      const oneTime = isDeducted ? deduct(amount * 12) : 0;
      const yearly = firstYearInterest(amount, choice.ratePct);
      steps.push({
        id: `monthly-${type}`,
        title: `Send ${dollars(amount)} a month to ${type === "Savings" ? "savings" : `your ${type}`}`,
        when: "Each month",
        amount: `${dollars(amount)} a month, ${dollars(amount * 12)} a year`,
        from: "Your monthly surplus",
        to: type === "Savings" ? choice.place : placeText(type, choice),
        instrument: insideText(choice),
        benefit: (isDeducted ? `Lowers your income tax by about ${dollars(oneTime)} for the year. ` : "") +
          `Earns about ${dollars(yearly)} in the first year at ${choice.ratePct}%.`,
        yearly,
        oneTime,
        etfs: choice.etfs,
        how: [
          ...(type === "TFSA" ? orderNote : []),
          ...(type === "Savings" ? ["Check CRA My Account for unused TFSA, RRSP or FHSA room, and add it to your profile."]
            : [`Confirm your ${type} room in CRA My Account.`]),
          ...insideSteps(choice),
          "Set up an automatic transfer for the day after payday.",
          "Add it to your planned contributions in your profile."
        ]
      });
    });
  }

  // ----- GICs outside registered accounts: a better rate when they end -----
  gics.forEach((account) => {
    const gic = bestGic(account.type, GIC_YEARS[chosen.horizon]);
    const amount = Math.floor(account.left);
    const gain = extraFromRate(amount, account.rate, gic.ratePct, 1);
    if (amount < SMALLEST_MOVE || gain < SMALLEST_GAIN) return;
    later.push({
      id: "gic-renewal",
      title: `Compare rates before you renew ${dollars(amount)}`,
      when: maturityText(account),
      amount: dollars(amount),
      from: `${accountName(account)}, ${rateText(account)}`,
      to: gic.institution,
      instrument: gicText(gic),
      benefit: `Earns ${dollars(gain)} more in the first year, before tax, if rates stay the same.`,
      yearly: gain,
      how: [
        "Tell your bank not to renew it automatically. Many GICs renew at a lower rate.",
        "Check the rates again two weeks before the date.",
        "Then update the rate and maturity date here."
      ],
      editAccount: account.name
    });
  });

  const active = steps.filter((step) => !step.isWaiting);
  return {
    today, picture, taxJump, accounts, steps, later, chosen, room, taxRate, essentials, fund, logged, hasDebtLeft, needsExpenses, isShort,
    yearly: toCents(active.reduce((total, step) => total + (step.yearly || 0), 0)),
    oneTime: toCents(active.reduce((total, step) => total + (step.oneTime || 0), 0)),
    cashLeft: totalOf(cash)
  };
}

function maturityText({ maturityDate }) {
  return maturityDate ? `On ${longDate(maturityDate)}` : "When it matures (add the date)";
}

// The moves in the shape that skills read (specs/007)
function planMoves(list) {
  return list.filter((step) => step.move).map((step) => step.move);
}

function moveText({ from, to, type, amount }) {
  const dollars = wholeDollars.format(amount);
  return type === "debt" ? `Use ${dollars} from ${from} to pay down ${to}` : `Move ${dollars} from ${from} to ${to}`;
}

// ----- Questions about missing information -----
//
// Each question is { label, hint, input, rule, apply }. "apply" writes the answer in a draft
// copy of the saved data, so nothing changes until every answer is checked.

function makeAnswerSelect(options, value) {
  const select = makeElement("select");
  select.add(new Option("Choose one", ""));
  Object.entries(options).forEach(([key, text]) => select.add(new Option(text, key)));
  select.value = value ?? "";
  return select;
}

function makeAnswerInput(type, value, listId) {
  const input = makeElement("input");
  input.type = type;
  if (type === "number") {
    input.step = "any";
    input.min = 0;
  }
  if (type === "text") input.maxLength = 40;
  if (listId) input.setAttribute("list", listId);
  input.value = value ?? "";
  return input;
}

// The questions about one account. With "onlyMissing", leave out what is already known.
function getAccountQuestions(account, onlyMissing) {
  const { name } = account;
  const details = findDetails(name);
  const isKnown = (key) => (details[key] ?? null) !== null;
  const questions = [];
  const ask = (key, label, input, hint) => {
    if (onlyMissing && isKnown(key)) return;
    questions.push({
      label, hint, input, rule: DETAIL_FIELDS[key], group: name,
      apply: (draft, value) => { draft.details[name] = { ...draft.details[name], [key]: value }; }
    });
  };
  if (!ACCOUNT_KINDS.includes(name)) {
    ask("type", "Type of account", makeAnswerSelect(Object.fromEntries(ACCOUNT_KINDS.map((kind) => [kind, kind])), details.type));
  }
  ask("institution", "Bank or company", makeAnswerInput("text", details.institution, "bank-names"));
  if (account.type !== "Chequing" || !onlyMissing) {
    if (!(onlyMissing && account.type === "GIC")) ask("holding", "What it holds", makeAnswerSelect(HOLDINGS, details.holding));
  }
  if (account.kind !== "invested" || !onlyMissing) {
    ask("ratePct", "Interest rate (% a year)", makeAnswerInput("number", details.ratePct),
      account.isAssumed && account.rate !== null ? `Using ${account.rate}% until you fill this in.` : "Leave empty for funds and stocks.");
  }
  if (account.kind === "gic" || !onlyMissing) ask("maturityDate", "GIC maturity date", makeAnswerInput("date", details.maturityDate));
  if (account.holding === "fund" || !onlyMissing) {
    ask("merPct", "Fund fee, or MER (% a year)", makeAnswerInput("number", details.merPct),
      account.holding === "fund" && !isKnown("merPct") ? `Using ${DEFAULT_FUND_FEE}% until you fill this in.` : "Shown as MER in the fund facts.");
  }
  return questions;
}

// Everything that would make the plan more exact
function getMissingQuestions(plan) {
  const questions = plan.accounts.flatMap((account) => getAccountQuestions(account, true));
  debts.filter((debt) => debt.balance > 0 && !debt.institution).forEach((debt) => questions.push({
    label: "Bank or company", group: debt.label, input: makeAnswerInput("text", "", "bank-names"), rule: DEBT_FIELDS.institution,
    apply: (draft, value) => { draft.debts = draft.debts.map((item) => (item.id === debt.id ? { ...item, institution: value } : item)); }
  }));
  if (!profile) return questions;

  const ask = (label, input, rule, hint, apply) => questions.push({
    label, input, rule, hint, group: "You",
    apply: (draft, value) => apply(draft.profile, value)
  });
  const saved = profile.plan || {};
  if (profile.income.grossAnnual === null) {
    ask("Yearly pay before tax ($)", makeAnswerInput("number"), PROFILE_FIELDS["income.grossAnnual"], `Using a ${EXAMPLE_TAX_RATE}% tax rate until you fill this in.`,
      (draft, value) => { draft.income.grossAnnual = value; });
  }
  if (profile.monthlyExpenses <= 0) {
    ask("Monthly living expenses ($)", makeAnswerInput("number"), PROFILE_FIELDS.monthlyExpenses, "Without this, the plan cannot tell what you need for emergencies.",
      (draft, value) => { draft.monthlyExpenses = value; });
  }
  const askPlan = (key, label, input, hint) => {
    if ((saved[key] ?? null) === null) ask(label, input, PROFILE_FIELDS[`plan.${key}`], hint, (draft, value) => { draft.plan = { ...draft.plan, [key]: value }; });
  };
  askPlan("emergencyMonths", "Emergency fund (months of expenses)", makeAnswerInput("number"), `Using ${BUFFER_MONTHS} months until you fill this in.`);
  askPlan("goal", "Main goal", makeAnswerSelect(GOALS));
  askPlan("horizon", "When you need this money", makeAnswerSelect(HORIZONS), "Using under 3 years, the most careful choice, until you fill this in.");
  askPlan("risk", "Comfort with ups and downs", makeAnswerSelect(RISKS), "Using medium until you fill this in.");

  // Typing room here means "today", so the other amounts are brought up to today too
  const room = getRoom(plan.today);
  const isEasy = !isRoomOld(plan.today) && Object.values(room).every((item) => item.over === 0);
  const usesFhsa = saved.goal === "home" || plan.accounts.some((account) => account.type === "FHSA");
  if (isEasy) {
    ROOM_INPUTS.filter(([, type]) => !room[type] && (type !== "FHSA" || usesFhsa)).forEach(([, type]) => {
      ask(`${type} room today ($)`, makeAnswerInput("number"), ROOM_FIELDS[type], `From CRA My Account. No money goes to your ${type} in this plan until you fill this in.`,
        (draft, value) => {
          const others = Object.fromEntries(ROOM_INPUTS.map(([, other]) => [other, room[other] ? room[other].left : null]));
          draft.room = { ...others, ...draft.newRoom, [type]: value, date: plan.today, savedAt: Date.now() };
          draft.newRoom = { ...draft.newRoom, [type]: value };
        });
    });
  }
  return questions;
}

// Read the answers. Returns { draft, count, problems }. With "canClear", an empty answer removes the old one.
function readAnswers(questions, canClear) {
  const draft = {
    details: Object.assign(Object.create(null), Object.fromEntries(accountDetails.map((item) => [item.product, item]))),
    debts,
    profile: profile && JSON.parse(JSON.stringify(profile))
  };
  const problems = [];
  let count = 0;
  questions.forEach(({ label, group, input, rule, apply }) => {
    const text = input.value.trim();
    // A number or date the browser cannot read looks empty, so ask the browser
    if (input.validity.badInput) {
      problems.push(`${group}, "${label}": this is not complete.`);
      return;
    }
    if (text === "" && !canClear) return;
    const value = text === "" ? null : input.type === "number" ? Number(text) : text;
    const problem = value === null ? "" : findProblem(value, rule);
    if (problem) problems.push(`${group}, "${label}" ${problem}.`);
    else apply(draft, value);
    count++;
  });
  if (draft.profile) delete draft.profile.newRoom;
  if (draft.profile && problems.length === 0) problems.push(...checkProfileRules(draft.profile));
  return { draft, count, problems };
}

function detailsList(draft) {
  return Object.entries(draft.details).map(([product, item]) => ({ ...item, product }));
}

// Questions side by side, in one part for each account. Only the first part starts open.
function makeQuestionFields(questions) {
  return [...new Set(questions.map((item) => item.group))].map((group, index) => {
    const part = makeElement("details");
    part.open = index === 0;
    const fields = makeElement("div", undefined, "sim-fields");
    questions.filter((item) => item.group === group).forEach(({ label, hint, input }) => {
      const field = makeElement("label", label);
      field.appendChild(input);
      if (hint) field.appendChild(makeElement("small", hint));
      fields.appendChild(field);
    });
    const count = questions.filter((item) => item.group === group).length;
    part.append(makeElement("summary", `${group} (${count})`), fields);
    return part;
  });
}

function showMissing(plan) {
  const box = byId("plan-missing");
  const parts = [];
  if (!profile) parts.push(makeElement("p", "Save your profile first: your province, pay and monthly expenses."), makeButton("Go to your profile", () => goTo("profile", "profile-form"), "small"));
  if (entries.length === 0) parts.push(makeElement("p", "Add your accounts and balances, or import a statement."), makeButton("Add an account", () => goTo("accounts", "entry-form"), "small"));

  const questions = getMissingQuestions(plan);
  const count = questions.length + (profile ? 0 : 1) + (entries.length === 0 ? 1 : 0);
  byId("missing-title").textContent = count === 0 ? "Missing information: none" : `Missing information needed for exact math (${count})`;
  if (questions.length > 0) {
    const form = makeElement("form");
    form.noValidate = true;
    const problemBox = makeElement("div", undefined, "message");
    problemBox.setAttribute("role", "status");
    const button = makeElement("button", "Save and update my plan");
    form.append(...makeQuestionFields(questions), button, problemBox);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const { draft, count: answers, problems } = readAnswers(questions, false);
      if (answers === 0 && problems.length === 0) problems.push("Fill in at least one answer.");
      if (problems.length > 0) {
        showProblems(problemBox, "Please fix this before saving:", problems);
        return;
      }
      const newDetails = detailsList(draft);
      save(DETAILS_KEY, newDetails);
      accountDetails = newDetails;
      if (debts.length > 0) save(DEBTS_KEY, draft.debts);
      debts = draft.debts;
      if (draft.profile) save(PROFILE_KEY, draft.profile);
      profile = draft.profile;
      fillProfileForm();
      showEverything();
      byId("plan-message").textContent = `${answers} ${answers === 1 ? "answer" : "answers"} saved. Your plan is up to date.`;
      byId("plan-message").focus();
    });
    parts.push(makeElement("p", "Answer what you know. Until then, the plan uses careful assumptions, shown under each question.", "hint"), form);
  }
  if (!profile || entries.length === 0) byId("missing-card").open = true; // there are no steps without these
  if (profile && isRoomOld(plan.today)) {
    parts.push(makeElement("p", "⚠ Your contribution room is from an earlier year. Update it to include this year's new RRSP and FHSA room.", "hint"),
      makeButton("Update contribution room", () => goTo("profile", "p-room")));
  }
  if (parts.length === 0) parts.push(makeElement("p", "✅ The plan has everything it needs.", "good"));
  box.replaceChildren(...parts);
}

// ----- Account details in the Accounts view -----

function showAccountDetails(plan) {
  const rows = plan.accounts.map((account) => {
    const edit = makeButton("Edit", () => openDetailsDialog(account.name));
    edit.setAttribute("aria-label", `Edit the details of ${account.name}`);
    const isCash = account.rate !== null;
    return {
      cells: [account.name, account.institution || "—", account.holding ? HOLDINGS[account.holding] : "—",
        amountCell(isCash && !account.isAssumed ? `${account.rate}%` : account.merPct !== null ? `${account.merPct}% fee` : "—"),
        account.maturityDate || "—", edit]
    };
  });
  byId("account-details").replaceChildren(rows.length > 0
    ? makeCardTable(["Account", "Bank or company", "Holds", amountHeading("Rate or fee"), "GIC maturity", ""], rows)
    : makeElement("p", "Your accounts appear here once they have a balance.", "hint"));
}

let detailQuestions = [];

function openDetailsDialog(name) {
  const account = getAccounts(todayLocal()).find((item) => item.name === name);
  if (!account) return;
  detailQuestions = getAccountQuestions(account, false);
  byId("details-title").textContent = `Details of ${name}`;
  byId("details-fields").replaceChildren(makeQuestionFields(detailQuestions)[0].querySelector(".sim-fields"));
  byId("details-problem").replaceChildren();
  byId("details-dialog").showModal();
}

byId("details-cancel").addEventListener("click", () => byId("details-dialog").close());

byId("details-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const { draft, problems } = readAnswers(detailQuestions, true);
  if (problems.length > 0) {
    showProblems(byId("details-problem"), "Please fix this before saving:", problems);
    return;
  }
  const newDetails = detailsList(draft);
  save(DETAILS_KEY, newDetails);
  accountDetails = newDetails;
  byId("details-dialog").close();
  showEverything();
});

// Suggest bank names while typing
["TD", "RBC", "Scotiabank", "BMO", "CIBC", "National Bank", "Tangerine", "Simplii Financial", "EQ Bank", "Oaken Financial", "Wealthsimple", "Questrade", "Desjardins"]
  .forEach((name) => byId("bank-names").appendChild(new Option(name, name)));

// ----- The plan on screen -----

function makeLink(text, url) {
  const link = makeElement("a", text);
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

function isMarketOld(today) {
  return daysBetween(MARKET.lastUpdated, today) > 30;
}

// Without a profile or an account there is no plan yet: show the one thing to do first, instead of zeros
function makeAdviceStart() {
  const [text, button, view, partId] = !profile
    ? ["Tell the app your province, pay and monthly expenses. Your steps are worked out from them.", "Fill in your profile", "profile", "profile-form"]
    : ["Add one account and its balance. Then the app can tell you what to do with it.", "Add your first account", "accounts", "entry-form"];
  return makeMacroCard(makeElement("h3", "Start here"), makeElement("p", text), makeButton(button, () => goTo(view, partId), ""));
}

function showPlanSummary(plan) {
  const isEmpty = entries.length === 0 && plan.steps.length === 0;
  document.querySelectorAll("#view-advice .needs-plan").forEach((part) => { part.hidden = isEmpty; });
  if (!profile || entries.length === 0) {
    byId("plan-summary").replaceChildren(makeAdviceStart());
    return;
  }
  const cash = plan.accounts.filter((item) => item.isLiquid);
  const erosion = cash.map((item) => cashErosion(item.balance, item.rate, MARKET.benchmarks.inflation.ratePct));
  const losing = toCents(erosion.reduce((total, item) => total + Math.max(0, -item.real), 0));
  const money0 = (value) => wholeDollars.format(value);
  const months = plan.essentials > 0 ? plan.logged / plan.essentials : 0;
  const grid = makeElement("div", undefined, "macro-grid four");
  [
    ["Possible gain each year", money0(plan.yearly), "If you do every step you can start now. Before tax on interest."],
    ["Income tax you could save", money0(plan.oneTime), plan.oneTime > 0 ? "In the first year, from the FHSA and RRSP steps." : "No FHSA or RRSP step right now."],
    ["Cash losing to inflation", `${money0(losing)} a year`, `At ${MARKET.benchmarks.inflation.ratePct}% inflation, after the interest you earn.`],
    ["Emergency fund", plan.needsExpenses ? "—" : `${months.toFixed(1)} months saved`,
      plan.needsExpenses ? "Fill in your monthly expenses to see this." : `Goal: ${plan.chosen.emergencyMonths}. You have ${money0(plan.logged)} in cash outside registered accounts.`]
  ].forEach(([title, value, note]) => grid.appendChild(makeMacroCard(
    makeElement("h3", title), makeElement("p", value, "big"), makeElement("p", note, "hint"))));
  const parts = [grid];
  if (isMarketOld(plan.today)) {
    parts.push(makeElement("p", `⚠ The bank rates here are from ${longDate(MARKET.lastUpdated)}. Check the current rate before you move money.`, "bad"));
  }
  byId("plan-summary").replaceChildren(...parts);
}

// ETFs side by side. The person chooses.
function makeEtfTable(etfs) {
  const table = makeStackTable(["ETF", "Stocks", "Yearly fee (MER)", "Payout", "Figures from"], etfs.map((item) => [
    makeLink(item.ticker, item.source), item.stocksPct === 0 ? "None: cash" : `${item.stocksPct}%`, `${item.merPct}%`, item.yieldText, item.asOf]));
  const box = makeElement("div");
  box.append(makeElement("h5", "ETFs to compare"), table,
    makeElement("p", "These are options, not a pick. Payouts use different methods, so do not compare them with each other. ETFs are not covered by deposit insurance.", "hint"));
  return box;
}

// A table that becomes a list of blocks on phones. Cells are text or elements.
function makeStackTable(headings, rows) {
  const wrapper = makeTable(headings, rows.map((cells) => ({ cells })));
  const table = wrapper.querySelector("table");
  table.className = "guide-table";
  [...table.tBodies[0].rows].forEach((row) => [...row.cells].forEach((cell, index) => { cell.dataset.label = headings[index]; }));
  return wrapper;
}

// One step. Its title and benefit always show, and the rest opens.
function makeStepCard(step, isOpen) {
  const item = makeElement("li", undefined, "macro-card plan-step");
  const card = makeElement("details");
  card.open = isOpen;
  const summary = makeElement("summary");
  const heading = makeElement("h4", step.title);
  if (step.when) heading.appendChild(makeElement("span", step.when, "tag"));
  summary.append(heading, makeElement("p", step.benefit)); // shown when closed too
  item.appendChild(card);
  const facts = makeElement("dl");
  [["Amount", step.amount], ["From", step.from], ["To", step.to], ["Use", step.instrument]].forEach(([name, text]) =>
    facts.append(makeElement("dt", name), makeElement("dd", text)));

  const more = makeElement("details");
  const how = makeElement("ol");
  step.how.forEach((text) => how.appendChild(makeElement("li", text)));
  more.append(makeElement("summary", step.etfs && step.etfs.length > 0 ? "How to do it, and ETFs to compare" : "How to do it"), how);
  if (step.etfs && step.etfs.length > 0) more.appendChild(makeEtfTable(step.etfs));
  card.append(summary, facts, more);

  if (step.move) {
    const button = makeButton("I made this move", () => openMoveDialog(step.move));
    button.setAttribute("aria-label", `I made this move: ${moveText(step.move)}`);
    card.appendChild(button);
  } else if (step.editAccount) {
    const button = makeButton("Update account details", () => openDetailsDialog(step.editAccount));
    button.setAttribute("aria-label", `Update the details of ${step.editAccount}`);
    card.appendChild(button);
  }
  return item;
}

function showPlanSteps(plan) {
  const parts = [];
  const makeList = (steps, opensFirst) => {
    const list = makeElement("ol", undefined, "plan-steps");
    steps.forEach((step, index) => list.appendChild(makeStepCard(step, opensFirst && index === 0)));
    return list;
  };
  if (plan.accounts.length === 0 && !plan.picture) {
    parts.push(makeElement("p", "Your steps appear here once you add your profile and accounts.", "hint"));
  } else {
    if (plan.needsExpenses) parts.push(makeElement("p", "⚠ Your monthly living expenses are missing, so no money is moved into debts or registered accounts yet.", "bad"));
    parts.push(plan.steps.length > 0 ? makeList(plan.steps, true)
      : makeElement("p", "✅ No step is worth $10 a year or more right now, with what the app knows."));
  }
  if (plan.later.length > 0) {
    parts.push(makeElement("h3", "When your GIC matures"),
      makeElement("p", "Not counted in the totals above. Wait for the date, unless your bank lets you cash it early.", "hint"), makeList(plan.later, false));
  }
  byId("plan-steps").replaceChildren(...parts);
}

// ----- Where money leaks -----

function showDiagnostic(plan) {
  const cpi = MARKET.benchmarks.inflation.ratePct;
  const exact = (value) => money.format(value);
  const lines = [];
  const { picture } = plan;

  if (picture && picture.tax) {
    const gross = profile.income.grossAnnual;
    const average = (picture.tax.incomeTax / gross * 100).toFixed(1);
    lines.push(["Income tax", `On ${wholeDollars.format(gross)} in ${picture.provinceName}, you pay about ${wholeDollars.format(picture.tax.incomeTax)} a year in federal and provincial tax. ` +
      `That is ${average}% on average, and ${picture.tax.marginalRatePct}% on your next dollar. Each $1,000 in an RRSP or FHSA saves about ${wholeDollars.format(picture.tax.marginalRatePct * 10)}.`]);
    const jump = plan.taxJump;
    lines.push(["RRSP or TFSA first", jump
      ? `TFSA first. With the pay you expect, your tax rate could go from ${jump.now}% to about ${jump.later}% by ${jump.year}, so an RRSP deduction would save you more then. If that pay is not likely, change it in your profile.`
      : `RRSP first, but only for income above the lowest federal bracket (${wholeDollars.format(INCOME_TAX.federal.brackets[1][0])}). The rest goes to the TFSA. If you expect a much higher income, add it to your profile, because that can change the order.`]);
  }
  plan.accounts.filter((item) => item.kind === "cash").forEach((item) => {
    const { earned, lost, real } = cashErosion(item.balance, item.rate, cpi);
    lines.push([accountName(item), `Your ${exact(item.balance)} at ${rateText(item)} earns ${exact(earned)} a year, while ${cpi}% inflation takes ${exact(lost)}. ` +
      (real < 0 ? `You lose ${exact(-real)} a year in buying power.` : `You gain ${exact(real)} a year in buying power.`)]);
  });
  debts.filter((debt) => debt.balance > 0 && debt.apr > 0).forEach((debt) => {
    lines.push([debt.label, `Your ${exact(debt.balance)} at ${debt.apr}% APR costs about ${exact(debt.balance * debt.apr / 100)} a year in interest at today's balance.`]);
  });
  plan.accounts.filter((item) => item.kind === "invested" && (item.holding === "fund" || item.merPct !== null)).forEach((item) => {
    const fee = item.merPct ?? DEFAULT_FUND_FEE;
    lines.push([accountName(item), `A ${fee}% fee${item.merPct === null ? " (assumed)" : ""} on ${exact(item.balance)} costs ${exact(item.balance * fee / 100)} a year, in good years and bad.`]);
  });
  const progress = goalProgress(plan);
  if (progress) lines.push(["Retirement goal", progress]);

  const list = makeElement("ul", undefined, "plan-lines");
  lines.forEach(([title, text]) => {
    const item = makeElement("li");
    item.append(makeElement("strong", title), makeElement("p", text));
    list.appendChild(item);
  });
  byId("plan-diagnostic").replaceChildren(lines.length > 0 ? list : makeElement("p", "Add your profile, accounts and debts to see this.", "hint"));
}

// "At $500 a month, you could have about ..." Null until there are goals and a profile.
function goalProgress(plan) {
  const road = getRoad(plan.today);
  if (!road) return null;
  const [low, middle, high] = [road.low, road.end, road.high].map((value) => wholeDollars.format(value));
  const { rate, years } = road;
  const tax = road.afterTax < road.end ? ` After tax, that is about ${wholeDollars.format(road.afterTax)}.` : "";
  const isShort = road.shortMonths > 0 ? " Your cash flow has short months, so you may not be able to put in this much." : "";
  return `At ${wholeDollars.format(road.monthly)} a month${road.changes ? " now, and with your future pay" : ""}, you could have about ${middle} in ${years} year${years === 1 ? "" : "s"}, in today's dollars ` +
    `(${low} to ${high} if returns are ${rate - RETURN_RANGE}% or ${rate + RETURN_RANGE}% instead of ${rate}%).${tax}${isShort} Your target is ${wholeDollars.format(goals.targetAmount)}.`;
}

// ----- The road to the goal (see specs/014/spec.md) -----

// The balance until retirement, with future pay and with today's pay. Null until there are goals and a profile.
function getRoad(today) {
  const picture = getPicture(today);
  if (!goals || !picture) return null;
  const years = goals.retirementAge - ageNow(today);
  if (years <= 0) return null;
  const { income, employer, assumptions, future } = profile;
  // The first month is the next one, like in the cash flow
  const [startYear, startMonth] = picture.plan.startMonth.split("-").map(Number);
  const firstMonths = 13 - startMonth;
  const atWork = (picture.yours + picture.match.received) / 12;
  const accounts = getAccounts(today).filter((item) => item.type !== "Chequing");
  const isTaxed = (type) => type === "RRSP" || type === "FHSA";

  // New money grows like the largest account of its type. Without one, savings get a usual rate
  // and the rest is invested (null).
  const rateFor = (types) => {
    const largest = highestRate(accounts.filter((item) => types.includes(item.type)), (item) => item.balance);
    if (largest) return largest.rate;
    return types.includes("Savings") ? usualRate("Savings", null) : null;
  };
  // Nothing planned: use what was really saved lately, in the same accounts
  const isRecent = toCents(picture.plannedMonthly + atWork) === 0;
  const recent = getRecentSaving(today);
  const flows = isRecent
    ? accounts.map((item) => ({ monthly: Math.max(0, sumAmounts(recent.recent.filter((entry) => entry.product === item.name))), ratePct: item.rate, isTaxed: isTaxed(item.type) }))
    : Object.entries(profile.planned).map(([type, monthly]) => ({ monthly, ratePct: rateFor(type === "Savings" ? ["Savings", "GIC"] : [type]), isTaxed: isTaxed(type) }));
  const planned = isRecent ? recent.monthly : picture.plannedMonthly;
  const flowTotal = flows.reduce((total, item) => total + item.monthly, 0);
  // Every account keeps its own rate, and the monthly money is shared like the flows
  const potsWith = (monthlyTotal) => [
    ...accounts.map((item) => ({ balance: item.balance, monthly: 0, ratePct: item.rate, isTaxed: isTaxed(item.type) })),
    ...(flowTotal > 0 ? flows.map((item) => ({ ...item, balance: 0, monthly: monthlyTotal * item.monthly / flowTotal })) : [])
  ];
  const plan = {
    opening: 0, planned: 0, pots: potsWith(planned),
    grossAnnual: income.grossAnnual, raisePct: income.raisePct, employer,
    returnPct: assumptions.returnPct, inflationPct: goals.inflationRate, years, startYear, firstMonths,
    risesWithPay: future?.risesWithPay ?? true,
    steps: (future?.steps ?? []).filter((step) => step.year > Number(today.slice(0, 4)) && step.year < startYear + years) // while still working
  };
  const endOf = (changes) => lastOf(goalPath({ ...plan, ...changes })).real;
  const path = goalPath(plan);
  const { real: end, taxedReal } = lastOf(path);
  // The budget may not have room for the plan. Then show what is possible in the tightest month.
  const gap = Math.max(0, ...picture.deficits.map((item) => -item.net));
  const affordable = isRecent ? planned : Math.max(0, planned - gap);
  // What one more dollar a month is worth at the end tells how many are missing
  const oneDollar = endOf({ pots: [], planned: 1, employer: { offersMatch: false }, steps: plan.steps.map((step) => ({ ...step, employerAnnual: null })) });
  const afterTaxOf = ({ real, taxedReal: taxed }) => toCents(real - retirementTax(taxed, income.province));
  const cases = [["Low", -RETURN_RANGE], ["Middle", 0], ["High", RETURN_RANGE]].map(([name, change]) => {
    const last = lastOf(goalPath({ ...plan, returnPct: plan.returnPct + change }));
    return { name, returnPct: plan.returnPct + change, end: last.real, afterTax: afterTaxOf(last) };
  });
  return {
    cases,
    pension: retirementIncome({
      balance: end, taxed: taxedReal, cpp: goals.cppMonthly ?? MARKET.pensions.cpp.average,
      canadaYears: goals.canadaYears ?? 40, oas: MARKET.pensions.oas
    }),
    path, end, years, plan, isRecent, accounts, affordable: toCents(affordable),
    shortMonths: picture.deficits.length,
    affordableEnd: affordable < planned ? endOf({ pots: potsWith(affordable) }) : end,
    afterTax: afterTaxOf(lastOf(path)),
    monthly: toCents(planned + (isRecent ? 0 : atWork)),
    rate: assumptions.returnPct,
    changes: plan.steps.length > 0 || plan.raisePct !== 0,
    samePay: endOf({ raisePct: 0, steps: [] }),
    low: cases[0].end,
    high: cases[2].end,
    extra: Math.max(0, Math.ceil((goals.targetAmount - end) / oneDollar))
  };
}

function pensionSources() {
  const line = makeElement("p", "Sources: ", "hint");
  const { cpp, oas } = MARKET.pensions;
  line.append(makeLink(cpp.name, cpp.source), ", ", makeLink(oas.name, oas.source), ".");
  return line;
}

// Details that stay closed until someone wants them
function foldAway(title, ...content) {
  const part = makeElement("details", undefined, "fold");
  part.append(makeElement("summary", title), ...content);
  return part;
}

function showRoad() {
  const box = byId("goal-path");
  const road = getRoad(todayLocal());
  if (!road) {
    box.replaceChildren(makeElement("p", goals && goals.retirementAge <= ageNow()
      ? "You have reached your retirement age. Change your goals to see a new road."
      : "Save your profile and your goals to see if you are on the road to your goal.", "hint"));
    return;
  }
  const { path, end, years, plan } = road;
  const dollars = (value) => wholeDollars.format(value);
  const target = goals.targetAmount;
  const card = (title, value, note) => makeMacroCard(makeElement("h4", title), makeElement("p", dollars(value), "big"), makeElement("p", note, "hint"));
  const share = (value) => `${Math.floor(value / target * 100 + 1e-9)}% of your ${dollars(target)} target.`;
  const grid = makeElement("div", undefined, "macro-grid");
  grid.append(card("If your pay never changes", road.samePay, share(road.samePay)));
  if (road.changes) grid.append(card("With your future pay", end, share(end)));
  if (road.afterTax < end) grid.append(card("After tax, about", road.afterTax, "RRSP, FHSA and workplace money is taxed when you take it out."));

  const isEnough = end >= target;
  const isEnoughAfterTax = road.afterTax >= target;
  const warning = road.shortMonths === 0 ? [] : [makeElement("p", `⚠ Your cash flow is short in ${road.shortMonths} of the next 36 months, so you may not be able to put in this much. ` +
    (road.affordable < plan.pots.reduce((total, pot) => total + pot.monthly, 0)
      ? `With the ${dollars(road.affordable)} a month your budget can pay, you could have about ${dollars(road.affordableEnd)}.` : "Fix the short months first."), "bad")];
  const answer = makeElement("p", isEnough && road.shortMonths > 0
    ? "The goal is reached only if you can really put in this much."
    : isEnough && !isEnoughAfterTax
    ? `⚠ You reach ${dollars(target)} before tax, but about ${dollars(road.afterTax)} would be left after tax. If your target is money to spend, you need more.`
    : isEnough
    ? `✅ With these assumptions, you reach your goal by age ${goals.retirementAge}.`
    : `⚠ You could be ${dollars(target - end)} short. Putting in about ${dollars(road.extra)} more a month in investments from now on would close the gap` +
      `${plan.risesWithPay && road.changes ? ", if it also rises with your pay" : ""}.`);

  // The first and last year can be a part of a year
  const lastMonth = MONTH_NAMES[(lastOf(path).months - 1) % 12];
  const yearText = (item) => {
    if (item.months === 12) return String(item.year);
    return item === lastOf(path) ? `${item.year}, to ${lastMonth}` : `${item.year}, from ${MONTH_NAMES[12 - item.months]}`;
  };

  // The first year, the years with new pay, ten years from now, and the last year
  const shown = path.filter((item, index) => index === 0 || index === 10 || index === years - 1 || plan.steps.some((step) => step.year === item.year));
  const rows = shown.map((item) => ({ cells: [
    yearText(item), String(item === lastOf(path) ? goals.retirementAge : ageNow(`${item.year}-12-31`)),
    amountCell(dollars(item.real)), // before the pay, so phones show it
    amountCell(item.pay === null ? "—" : dollars(item.pay)), amountCell(dollars(item.saved))
  ] }));
  const caseRows = road.cases.map((item) => ({ cells: [
    `${item.name}, ${item.returnPct}% a year`, amountCell(dollars(item.end)), amountCell(dollars(item.afterTax)), amountCell(`${Math.floor(item.end / target * 100 + 1e-9)}%`)
  ] }));
  const { pension } = road;
  const cppNote = goals.cppMonthly === undefined || goals.cppMonthly === null ? "the average for new pensions, because you did not type yours" : "the amount you typed";
  const raise = `${plan.raisePct}% a year${plan.steps.length > 0 ? `, and your new pay or benefits in ${plan.steps.map((step) => step.year).join(", ")}` : ""}`;
  const cash = road.accounts.filter((item) => item.rate !== null);
  const unknown = road.accounts.filter((item) => item.kind === "unknown");
  const assumptions = makeElement("ul");
  [
    `You put in ${dollars(road.monthly)} a month now, ${road.isRecent ? "the average you saved in the last 90 days, because your profile has no plan" : "with what goes in at work and your employer's part"}.`,
    `Your pay changes by ${raise}.`,
    plan.risesWithPay ? "What you put in rises at the same rate as your pay." : "The dollars you put in stay the same when your pay rises.",
    ...(cash.length > 0 ? [`Cash and GICs keep their own rate: ${cash.map((item) => `${item.name} ${rateText(item)}`).join(", ")}. New money in the same type of account does too.`] : []),
    ...(unknown.length > 0 ? [`The app does not know what these hold, so it counts them as investments: ${unknown.map((item) => item.name).join(", ")}. Fill in the account details in Advice.`] : []),
    ...(road.afterTax < end ? [`Tax on RRSP, FHSA and workplace money is spread over ${RETIREMENT_YEARS} years of retirement, at ${INCOME_TAX.year} rates. An FHSA used for a first home is not taxed. Refunds you get now are not included.`] : []),
    `Investments grow ${road.rate}% a year in the middle case.`,
    `Your age goes up one year each ${longDate(goals.ageDate ?? todayLocal()).replace(/,? \d{4}$/, "")}, the day you typed it. Your raise comes every January.`,
    `Prices rise ${plan.inflationPct}% a year. Final amounts are in today's dollars.`,
    "Contribution room, tax on growth and time without work are not included."
  ].forEach((text) => assumptions.appendChild(makeElement("li", text)));

  box.replaceChildren(makeElement("h3", "The road to your goal"), grid, ...warning, answer,
    makeWideTable("Road to your goal, by year", ["Year", "Age", amountHeading("Balance at the end, in today's dollars"), amountHeading("Pay a year"), amountHeading("Put in that year")], rows),
    makeElement("h4", "If returns are lower or higher"),
    road.low === road.high ? makeElement("p", "All of this money is in cash or GICs, so returns on investments do not change it.", "hint") : makeWideTable("Results if returns are lower or higher", ["Case", amountHeading("Balance, today's dollars"), amountHeading("After tax, about"), amountHeading("Of your target")], caseRows),
    makeElement("h4", "Your monthly income after 65"),
    makeTable(["From", amountHeading("A month, before tax")], [
      { cells: [`Your savings, over ${RETIREMENT_YEARS} years`, amountCell(dollars(pension.savings))] },
      { cells: ["CPP or QPP", amountCell(dollars(pension.cpp))] },
      { cells: ["Old Age Security", amountCell(dollars(pension.oas))] },
      { cells: ["Total", amountCell(dollars(pension.total))], className: "total" }
    ]),
    makeElement("p", `In today's dollars. CPP or QPP is ${cppNote}. OAS uses ${goals.canadaYears ?? 40} years in Canada${goals.canadaYears === undefined || goals.canadaYears === null ? " (assumed)" : ""}. ` +
      `Both start at 65 here${goals.retirementAge < 65 ? ", so before that you live only on your savings" : ""}. Your target is still for savings only.`, "hint"),
    pensionSources(),
    foldAway("What this assumes", assumptions),
    makeButton("Change my future pay", () => goTo("profile", "p-examples")),
    makeElement("p", "An estimate, not a promise or financial advice. Pay and returns can be lower.", "hint"));
}

// ----- Compare what you have with the alternatives -----

function showPlanComparison(plan) {
  const rows = [];
  const add = (account, balance, other, otherRate, gains, action) => rows.push([
    `${accountName(account)}: ${wholeDollars.format(balance)} at ${account.kind === "invested" ? `${account.merPct ?? DEFAULT_FUND_FEE}% fee` : rateText(account)}`,
    other, otherRate, money.format(gains[0]), money.format(gains[1]), action]);

  plan.accounts.forEach((account) => {
    if (account.kind === "invested") {
      if (account.holding !== "fund" && account.merPct === null) return;
      const fee = account.merPct ?? DEFAULT_FUND_FEE;
      if (fee <= lowFee()) return;
      add(account, account.balance, "All-in-one ETFs", `about ${lowFee()}% MER`,
        [1, 3].map((years) => feeSaving(account.balance, fee, lowFee(), years)), "Compare funds with the same share of stocks");
      return;
    }
    if (account.kind === "unknown") return;
    const isGic = account.kind === "gic";
    // Chequing keeps one month of essentials
    const balance = account.type === "Chequing" ? Math.max(0, account.balance - plan.essentials) : account.balance;
    if (balance < SMALLEST_MOVE) return;
    const gic = isGic || account.isRegistered ? bestGic(account.type, GIC_YEARS[plan.chosen.horizon]) : null;
    const savings = bestSavings(account.type);
    const rate = gic ? gic.ratePct : savings.ratePct;
    const name = gic ? `${gic.institution}, ${gic.years}-year GIC` : `${savings.institution}, ${savings.product}`;
    if (rate <= account.rate) {
      add(account, balance, "None better in our list", "—", [0, 0], "Keep it");
      return;
    }
    let action = "Open it and move the money";
    if (account.isRegistered) action = "Ask for a direct transfer";
    if (isGic && !account.isMatured) action = `${maturityText(account)}: do not renew automatically`;
    add(account, balance, name, `${rate}%`, [1, 3].map((years) => extraFromRate(balance, account.rate, rate, years)), action);
  });

  const parts = rows.length === 0 ? [makeElement("p", "Add your accounts, and say what each one holds, to compare them.", "hint")] : [
    makeStackTable(["Current account and rate", "Alternative", "Rate or MER", "Extra in 1 year", "Extra over 3 years", "What to do"], rows),
    makeElement("p", "Each row compares the whole balance, before tax, at today's rates. The steps above split the same money, so do not add the two together.", "hint")
  ];
  if (plan.accounts.some((item) => item.isLiquid)) {
    parts.push(makeElement("h4", "Short offers for new clients"),
      makeElement("p", `${MARKET.promos.map((item) => `${item.institution}: ${item.text}`).join(". ")}. ` +
        "After that, the rate usually drops below 1%. They are not used in the plan.", "hint"));
  }
  byId("plan-compare").replaceChildren(...parts);
}

// ----- What the economy means for these accounts -----
//
// Every line must use the person's own amounts. If there is none, there is no line.
function showPlanMacro(plan) {
  const { policyRate, inflation } = MARKET.benchmarks;
  const lines = [];
  const exact = (value) => wholeDollars.format(value);
  const change = 0.5;
  const cash = plan.accounts.filter((item) => item.kind === "cash" && item.rate > 0);
  const total = toCents(cash.reduce((sum, item) => sum + item.balance, 0));

  if (total * change / 100 >= 1) {
    lines.push(`If the Bank of Canada cuts its rate by ${change}% and your bank follows, your ${exact(total)} in savings earns about ${exact(total * change / 100)} less a year. If it raises it, about the same amount more.`);
  }
  plan.accounts.filter((item) => item.kind === "gic").forEach((item) => {
    lines.push(`${accountName(item)}: a renewal rate ${change}% lower would pay ${exact(item.balance * change / 100)} less a year on your ${exact(item.balance)}` +
      (item.maturityDate ? `. It matures on ${longDate(item.maturityDate)}.` : ". Add the maturity date to see when this matters."));
  });
  // Credit cards almost never follow the policy rate
  debts.filter((debt) => debt.balance > 0 && debt.apr < 15).forEach((debt) => {
    lines.push(`${debt.label}: if its rate is variable, each ${change}% rise adds about ${exact(debt.balance * change / 100)} a year to your ${exact(debt.balance)}. A fixed rate changes only at renewal.`);
  });
  if (profile && profile.monthlyExpenses > 0) {
    lines.push(`At ${inflation.ratePct}% inflation, your ${exact(profile.monthlyExpenses)} of monthly expenses would cost about ${exact(profile.monthlyExpenses * 12 * inflation.ratePct / 100)} more over the next year.`);
  }
  if (profile && profile.income.grossAnnual) {
    const { grossAnnual, raisePct } = profile.income;
    const real = grossAnnual * (raisePct - inflation.ratePct) / 100;
    lines.push(real < 0
      ? `With a ${raisePct}% raise, your ${exact(grossAnnual)} salary falls behind prices by about ${exact(-real)} a year. Matching inflation takes a raise of ${exact(grossAnnual * inflation.ratePct / 100)}.`
      : `With a ${raisePct}% raise, your ${exact(grossAnnual)} salary gains about ${exact(real)} a year on prices.`);
  }
  const list = makeElement("ul", undefined, "plan-lines");
  lines.forEach((text) => list.appendChild(makeElement("li", text)));
  const next = policyRate.next >= plan.today ? ` Next decision: ${longDate(policyRate.next)}.` : "";
  byId("plan-macro").replaceChildren(...(lines.length > 0
    ? [list, makeElement("p", `Policy rate ${policyRate.ratePct}% since ${longDate(policyRate.asOf)}.${next} Inflation ${inflation.ratePct}% in ${inflation.period}.`, "hint")]
    : [makeElement("p", "Add your accounts, debts or pay to see this.", "hint")]));
}

// ----- Sources, assumptions and dates -----

function showPlanSources(plan) {
  const { chosen, picture } = plan;
  const assumed = plan.accounts.filter((item) => item.isAssumed && item.rate !== null);
  const unknown = plan.accounts.filter((item) => item.kind === "unknown");
  const saved = (profile && profile.plan) || {};
  const assumptions = [
    ...assumed.map((item) => `${accountName(item)}: ${item.rate}% interest, because the rate is missing.`),
    ...plan.accounts.filter((item) => item.holding === "fund" && item.merPct === null).map((item) => `${accountName(item)}: a ${DEFAULT_FUND_FEE}% fund fee, because it is missing.`),
    ...unknown.map((item) => `${accountName(item)}: left out, because the app does not know what it holds.`),
    ...(saved.emergencyMonths ? [] : [`Emergency fund: ${chosen.emergencyMonths} months of essentials.`]),
    ...(saved.horizon ? [] : ["Time: you need the money within 3 years, so no RRSP and no stock funds."]),
    ...(saved.risk ? [] : ["Comfort with ups and downs: medium."]),
    ...(picture && picture.tax ? [`Tax: ${INCOME_TAX.year} federal and ${picture.provinceName} rates with basic credits only.`] : [`Tax: an example rate of ${EXAMPLE_TAX_RATE}%.`]),
    "Rates stay the same. Interest is added once a year. ETF growth is never counted in a gain.",
    "The app does not know your family situation, or if you can open an FHSA."
  ];
  const list = (items) => {
    const element = makeElement("ul");
    items.forEach((item) => {
      const row = makeElement("li");
      row.append(...(Array.isArray(item) ? item : [item]));
      element.appendChild(row);
    });
    return element;
  };
  const seen = new Set();
  const sources = [
    ...Object.values(MARKET.benchmarks).map((item) => ({ ...item, text: `${item.name}: ${item.ratePct}%` })),
    ...MARKET.savings.map((item) => ({ ...item, text: `${item.institution}, ${item.product}: ${item.ratePct}%${item.condition ? ` (${item.condition})` : ""}` })),
    ...MARKET.gics.map((item) => ({ ...item, text: `${item.institution} GICs` })),
    ...MARKET.brokerages.map((item) => ({ ...item, text: `${item.institution}: ${item.text}` })),
    ...MARKET.etfs.map((item) => ({ ...item, text: `${item.ticker}: ${item.merPct}% MER` })),
    ...MARKET.promos.map((item) => ({ ...item, text: `${item.institution} offer`, isOfficial: false }))
  ].filter((item) => !seen.has(item.text) && seen.add(item.text));

  const all = makeElement("details");
  all.append(makeElement("summary", `All ${sources.length} rates and fees, with their pages`),
    list(sources.map((item) => [makeLink(item.text, item.source), ` · ${item.asOf} · ${item.isOfficial ? "official page" : "other source"}`])));

  byId("plan-sources").replaceChildren(
    makeElement("p", `Rates last updated: ${longDate(MARKET.lastUpdated)}. The app does not update them by itself. After 30 days, it shows a warning.`),
    makeElement("h4", "Assumptions in this plan"), list(assumptions),
    makeElement("h4", "Rules it follows"),
    makeElement("p", "Tax and contribution rules: Canada Revenue Agency and TaxTips.ca. Order of accounts, low fees and all-in-one ETFs: Ben Felix, Justin Bender and Canadian Couch Potato, as listed in SOURCES.md."),
    all,
    makeElement("p", "This is educational information made by fixed rules. It is not licensed financial, tax or legal advice, and no company pays to be listed.", "hint"));
}

function showOldAdvice() {
  byId("old-advice-card").hidden = advice === null;
  byId("old-advice").replaceChildren(...(advice ? [makeAdviceCard()] : []));
}

let planDate = todayLocal(); // the date used for the plan on screen

function showPlan() {
  const plan = getPlan(todayLocal());
  planDate = plan.today;
  showPlanSummary(plan);
  showMissing(plan);
  showPlanSteps(plan);
  showDiagnostic(plan);
  showPlanComparison(plan);
  showPlanMacro(plan);
  showPlanSources(plan);
  showAccountDetails(plan);
  showOldAdvice();
}

// A phone can keep the app open for days. Only a new day redraws the plan, so half-typed answers stay.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && planDate !== todayLocal()) showEverything();
});

// ----- "I made this move" -----
//
// Logs both sides of a move at once, so the same money is not suggested again.
// It only records: the app never moves money.

let openMove = null; // the move in the window

function openMoveDialog(move) {
  openMove = move;
  byId("move-text").textContent = `${moveText(move)}.`;
  byId("move-amount").value = move.amount;
  byId("move-date").value = todayLocal();
  byId("move-date").max = todayLocal();
  byId("move-problem").textContent = "";
  byId("move-dialog").showModal();
}

byId("move-cancel").addEventListener("click", () => byId("move-dialog").close());

byId("move-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const { from, to, type, product, debtId } = openMove;
  const amount = toCents(Number(byId("move-amount").value));
  const date = byId("move-date").value;
  const debt = debts.find((item) => item.id === debtId);
  const list = groupByProduct()[from];
  const balance = list ? toCents(summariseProduct(list).newest) : 0;

  let problem = "";
  if (!(amount > 0)) problem = "Type an amount above 0.";
  else if (!isRealDate(date) || date > todayLocal()) problem = "The date must be today or earlier.";
  else if (amount > balance) problem = `Your logged ${from} balance is ${money.format(balance)}. Update it first if you moved more.`;
  else if (type === "debt" && !debt) problem = "This debt no longer exists.";
  else if (debt && amount > debt.balance) problem = `You owe ${money.format(debt.balance)} on this debt.`;
  byId("move-problem").textContent = problem;
  if (problem) return;

  const id = Math.max(Date.now(), ...entries.map((entry) => entry.id + 1));
  const newEntries = [{ id, date, product: from, amount: -amount, previousBalance: null }];
  if (type !== "debt") newEntries.push({ id: id + 1, date, product, amount, previousBalance: null });

  // Two things are saved for a debt. If the second one fails, the first one goes back.
  const debtsBefore = debts;
  if (debt) {
    const newDebts = debts.map((item) => (item === debt ? { ...item, balance: toCents(item.balance - amount) } : item));
    save(DEBTS_KEY, newDebts);
    debts = newDebts;
  }
  try {
    save(ENTRIES_KEY, [...entries, ...newEntries]);
  } catch (error) {
    if (debt) {
      debts = debtsBefore;
      save(DEBTS_KEY, debts, true);
      showEverything();
    }
    throw error;
  }
  entries = [...entries, ...newEntries];

  byId("move-dialog").close();
  showEverything();
  byId("plan-message").textContent = `Logged: ${money.format(amount)} from ${from} to ${to}. You can change it in History` +
    `${debt ? " and in your debts" : ""}.`;
  byId("plan-message").focus();
});

// ----- JSON for Claude skills -----

// One clean object with everything a skill needs. The shape is described in specs/007/spec.md.
function buildSnapshot() {
  const today = todayLocal();
  const picture = getPicture(today);
  const plan = getPlan(today);
  const month = (item) => ({
    period: item.month, inflow: item.inflow, livingExpenses: item.expenses, debtPayments: item.debtPayments,
    contributions: item.contributions, net: item.net, debtLeft: item.debtLeft, savingsAdded: item.savingsAdded
  });
  return {
    schema: "canadian-finance-wizard/snapshot",
    schemaVersion: 1,
    generatedDate: today,
    currency: "CAD",
    profile,
    goals,
    debts: debts.map((debt) => ({ ...debt, isHighInterest: isHighInterest(debt) })),
    employerMatch: picture && picture.match,
    taxEstimate: picture && picture.tax && { year: INCOME_TAX.year, province: profile.income.province, ...picture.tax },
    accounts: {
      balances: Object.entries(groupByProduct()).map(([product, list]) => ({ product, balance: summariseProduct(list).newest, lastEntry: lastOf(list).date })),
      ledger: ledger.dim_accounts.filter((item) => !isSample(item.account_id))
    },
    contributionRoom: { typed: profile && profile.room ? profile.room : null, leftNow: getRoom(today) },
    accountDetails,
    yearlyTarget: yearlyTarget && {
      ...yearlyTarget, neededEachYear: getNeeded(yearlyTarget)?.yearly ?? null,
      years: yearlyResults(getCountedLists(yearlyTarget), yearlyTarget, today)
    },
    moneyMoves: picture && planMoves(plan.steps),
    moneyMovesWhenGicMatures: picture && planMoves(plan.later),
    consultation: {
      ratesLastUpdated: MARKET.lastUpdated, possibleGainPerYear: plan.yearly, possibleTaxSaving: plan.oneTime,
      steps: plan.steps.map(({ id, title, amount, from, to, instrument, benefit }) => ({ id, title, amount, from, to, instrument, benefit }))
    },
    cashFlow36: picture && {
      startMonth: picture.plan.startMonth,
      assumptions: { inflationPct: picture.plan.inflationPct, returnPct: picture.plan.returnPct, raisePct: profile.income.raisePct },
      monthlySurplus: picture.safeSurplus,
      deficitMonths: picture.deficits.map((item) => item.month),
      debtPayoffs: picture.payoffs.map(({ debt, month: payoffMonth }) => ({ debtId: debt.id, label: debt.label, payoffMonth })),
      years: groupMonths(picture.months, 12).map(month),
      months: picture.months.map(month)
    },
    priorityChecks: picture && {
      cashFlowIsPositive: picture.deficits.length === 0,
      hasOneMonthBuffer: picture.plan.startingCash >= picture.essentials,
      getsFullMatch: picture.match.missed < 1,
      hasNoHighInterestDebt: picture.highDebts.length === 0
    },
    lastAdvice: advice
  };
}

byId("snapshot-export").addEventListener("click", async () => {
  byId("snapshot-message").textContent = await giveFile("finance-wizard-snapshot.json", buildSnapshot())
    ? "File ready. It is not encrypted and holds your income, debts and balances, so share it with care."
    : "Export cancelled.";
});

// ---------- Earlier recommendations and shared assumptions ----------
//
// The app used to save one recommendation a month. The plan above replaced it (specs/012),
// but a saved recommendation can still be read.

const ADVICE_KEY = "cfw_advice_v1";

const ADVICE_FIELDS = {
  "ruleId": "text",
  "priority": PRIORITY_ORDER,
  "action": "text",
  "why": "text",
  "steps": (value) => (Array.isArray(value) && value.length > 0 && value.every((step) => typeof step === "string") ? "" : "must be a list of text"),
  "impact": "text",
  "impactLabel": optional("text"), // older advice does not have it
  "risks": "text",
  "basis": "text",
  "source": "text",
  "lastGeneratedDate": "date",
  "lastGeneratedMonth": (value) => (/^\d{4}-(0[1-9]|1[0-2])$/.test(value) ? "" : "must be a month like 2026-12")
};

// Assumptions used for estimates. Every card that uses one says so.
const RETURN_RANGE = 2;             // also show results with returns 2 points lower and higher
const EXAMPLE_TAX_RATE = 30;        // % marginal tax rate, used only when yearly pay is not filled in
const BUFFER_MONTHS = 3;            // SOURCES.md: 3 to 6 months of essential expenses. The profile can change it.
const FHSA_LIFETIME = 40000;

// ----- Dates -----

function longDate(text) {
  return toLocalDate(text).toLocaleDateString("en-CA", { dateStyle: "long" });
}

// ----- Reading the numbers -----

// The first entry of a product with no previous balance is probably money that
// was already there, so it does not count as monthly saving.
function findOpeningIds() {
  return Object.values(groupByProduct())
    .filter((list) => list[0].previousBalance === null)
    .map((list) => list[0].id);
}

function sumAmounts(list) {
  return toCents(list.reduce((total, entry) => total + entry.amount, 0));
}

// Saving in the last 90 days. Chequing is left out: pay and bills pass through it.
function getRecentSaving(today) {
  const openingIds = findOpeningIds();
  const recent = entries.filter((entry) => {
    const age = daysBetween(entry.date, today);
    return age >= 0 && age < 90 && entry.product !== "Chequing" && !openingIds.includes(entry.id);
  });
  return { recent, monthly: toCents(Math.max(0, sumAmounts(recent)) / 3) };
}


// ----- Saving and showing -----

// Damaged advice counts as none
function loadAdvice() {
  const saved = load(ADVICE_KEY, null);
  return saved !== null && checkFields(saved, ADVICE_FIELDS, "").length === 0 ? saved : null;
}

let advice = null;

function makeAdviceCard() {
  const card = makeElement("div", undefined, "macro-card advice-card");
  const steps = makeElement("ol");
  advice.steps.forEach((step) => steps.appendChild(makeElement("li", step)));

  const heading = makeElement("h3", "Your best next action then");
  heading.appendChild(makeElement("span", `${advice.priority} priority`, `priority ${advice.priority.toLowerCase()}`));
  card.append(
    heading,
    makeElement("p", advice.action, "big"),
    makeElement("h4", "Why it matters now"), makeElement("p", advice.why),
    makeElement("h4", "How to do it"), steps,
    makeElement("h4", advice.impactLabel || "Estimated impact"), makeElement("p", advice.impact),
    makeElement("h4", "Risks and limitations"), makeElement("p", advice.risks),
    makeElement("h4", "What this is based on"), makeElement("p", advice.basis),
    makeElement("p", `Source: ${advice.source}`, "hint"),
    makeElement("p", `Generated: ${longDate(advice.lastGeneratedDate)}`, "advice-dates")
  );
  return card;
}

// ---------- Backup and restore ----------
//
// Everything is saved in this browser only, so a backup file is the way to keep
// a copy, or to move your data to another device (see specs/004/spec.md).

const LAST_UPDATE_KEY = "cfw_last_update";
const BACKUP_KEYS = [ENTRIES_KEY, GOALS_KEY, INSIGHTS_KEY, LEDGER_KEY, ADVICE_KEY, PROFILE_KEY, DEBTS_KEY, DETAILS_KEY, TARGET_KEY];

const ENTRY_FIELDS = {
  "id": (value) => (typeof value === "string" || Number.isFinite(value) ? "" : "is missing"),
  "date": "date",
  "product": "text",
  "amount": "number",
  "previousBalance": optional("number")
};
const GOALS_FIELDS = {
  "currentAge": "number",
  "retirementAge": "number",
  "targetAmount": "number",
  "inflationRate": "number",
  "ageDate": optional("date"),                  // older goals do not have these three
  "cppMonthly": optional(numberFrom(0, 5000)),
  "canadaYears": optional(numberFrom(0, 47))
};

// Check the value saved under one key. Returns a list of problems.
function checkSavedValue(key, value) {
  if (key === ENTRIES_KEY) {
    if (!Array.isArray(value)) return ["The entries are not a list."];
    return value.flatMap((entry, index) => checkFields(entry, ENTRY_FIELDS, `Entry ${index + 1}: `));
  }
  if (key === GOALS_KEY) return checkFields(value, GOALS_FIELDS, "Goals: ");
  if (key === INSIGHTS_KEY) return checkInsights(value).map((problem) => `Insights: ${problem}`);
  if (key === PROFILE_KEY) return checkProfile(value);
  if (key === DEBTS_KEY) return checkDebts(value);
  if (key === DETAILS_KEY) return checkDetails(value);
  if (key === TARGET_KEY) return checkTarget(value);
  if (key === ADVICE_KEY) return checkFields(value, ADVICE_FIELDS, "Advice: ");
  if (typeof value !== "object" || value === null) return ["The ledger is not valid."];
  return checkStore(value).map((problem) => `Ledger: ${problem}`);
}

// Give the user a file. Phones get the share sheet, which can save to Files or iCloud.
async function giveFile(name, data) {
  const file = new File([JSON.stringify(data, null, 2)], name, { type: "application/json" });
  const isPhone = window.matchMedia("(pointer: coarse)").matches;
  if (isPhone && navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return true;
    } catch (error) {
      if (error.name === "AbortError") return false; // the user closed the share sheet
    }
  }
  const link = makeElement("a");
  link.href = URL.createObjectURL(file);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  return true;
}

// The version of the saved data. Raise it whenever something is added to the saved data,
// so that an older copy of the app cannot drop the new part (specs/004 and specs/005).
const BACKUP_VERSION = 6;
const NEWER_DATA = "This data comes from a newer version of the app. Close and reopen the app, or reload the page, to get the new version.";

function makeBackup(data) {
  return { app: "canadian-finance-wizard", backupVersion: BACKUP_VERSION, data };
}

// The version in the text of a backup or an account. Files without one count as the first version.
function readBackupVersion(text) {
  try {
    return Number(JSON.parse(text)?.backupVersion) || 1;
  } catch (error) {
    return 1; // damaged text is reported by readBackup
  }
}

function newerDataError() {
  const error = new Error(NEWER_DATA);
  error.code = "NEWER_DATA";
  return error;
}

// Ask for a password in a small window. "check" gets it, and its answer is given back.
// If "check" fails, its message is shown and the person can try again.
//   isNew: the password is typed twice.  other: { text, value }, a second way to finish
// Returns null when cancelled.
function askPassword({ title, text, button, isNew = false, other = null, check }) {
  return new Promise((resolve) => {
    const dialog = byId("password-dialog");
    const message = byId("password-problem");
    let answer = null;
    let isBusy = false;
    byId("password-title").textContent = title;
    byId("password-text").textContent = text;
    byId("password-ok").textContent = button;
    byId("password-form").reset();
    message.textContent = "";
    byId("password-again-label").hidden = !isNew;
    byId("password-other").hidden = other === null;
    byId("password-other").textContent = other ? other.text : "";
    const finish = (value) => {
      answer = value;
      dialog.close();
    };
    byId("password-other").onclick = () => finish(other.value);
    byId("password-cancel").onclick = () => dialog.close();
    byId("password-form").onsubmit = async (event) => {
      event.preventDefault();
      if (isBusy) return;
      const password = byId("password-first").value;
      let problem = "";
      if (!password) problem = "Type the password.";
      else if (isNew && password.length < MIN_PASSWORD) problem = `Use at least ${MIN_PASSWORD} characters. A few words together are easy to remember.`;
      else if (isNew && password !== byId("password-again").value) problem = "The two passwords are not the same.";
      if (problem) {
        message.textContent = problem;
        return;
      }
      isBusy = true;
      message.textContent = "One moment…";
      try {
        const value = await check(password);
        if (dialog.open) finish(value);
      } catch (error) {
        message.textContent = `⚠ ${error.message}`;
      }
      isBusy = false;
    };
    dialog.addEventListener("close", () => {
      byId("password-form").reset();
      resolve(answer);
    }, { once: true });
    dialog.showModal();
  });
}

// ----- Backup files with a password -----
//
// { app, backupVersion, isEncrypted: true, lock, sealed }. The file has its own random key,
// saved only in encrypted form with the password, the same way as a user's key.

async function sealBackup(backup, password) {
  const keyBytes = randomBytes(32);
  return {
    app: backup.app, backupVersion: backup.backupVersion, isEncrypted: true,
    lock: await lockKeyWith(password, keyBytes, "backup.password"),
    sealed: await seal(await importKey(keyBytes), "backup", JSON.stringify(backup))
  };
}

async function openBackup(file, password) {
  let keyBytes;
  try {
    keyBytes = await unlockKeyWith(password, file.lock, "backup.password");
  } catch (error) {
    throw new Error("This password is not correct.");
  }
  try {
    return await unseal(await importKey(keyBytes), "backup", file.sealed);
  } catch (error) {
    throw new Error("The password is correct, but the file is damaged.");
  }
}

// The text of a backup file, opened if it has a password. Null when cancelled.
async function readBackupFile(file) {
  const text = await file.text();
  let saved = null;
  try {
    saved = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (error) {
    return text; // readBackup explains it
  }
  if (saved?.app !== "canadian-finance-wizard" || !saved.isEncrypted) return text;
  if (Number(saved.backupVersion) > BACKUP_VERSION) throw newerDataError();
  return askPassword({
    title: "Open this backup", text: "Type the password you chose when you made this file.", button: "Open",
    check: (password) => openBackup(saved, password)
  });
}

byId("backup-save").addEventListener("click", async () => {
  const data = collectData();
  if (Object.keys(data).length === 0) {
    byId("backup-message").textContent = "There is nothing to back up yet.";
    return;
  }
  const backup = makeBackup(data);
  const file = !window.crypto?.subtle ? backup : await askPassword({
    title: "Protect this backup", isNew: true, button: "Back up with a password",
    text: "Choose a password for the file. You need it to restore the backup, and nobody can recover it for you.",
    other: { text: "No password", value: backup },
    check: (password) => sealBackup(backup, password)
  });
  if (file === null) {
    byId("backup-message").textContent = "Backup cancelled.";
    return;
  }
  const isGiven = await giveFile(`finance-wizard-backup-${todayLocal()}.json`, file);
  byId("backup-message").textContent = isGiven
    ? (file.isEncrypted ? "Backup created for this user, protected with your password."
      : "Backup created for this user, without a password. Anyone with the file can read it, so keep it private.") +
      (damagedKeys.size > 0 ? " ⚠ It does not include the damaged part." : "")
    : "Backup cancelled.";
});

// Turn the text of a backup file into { data, problems }
function readBackup(text) {
  let backup;
  try {
    backup = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (error) {
    return { problems: ["This is not a valid backup file."] };
  }
  const data = backup && backup.app === "canadian-finance-wizard" ? backup.data : null;
  const keys = data && typeof data === "object" ? BACKUP_KEYS.filter((key) => key in data) : null;
  if (keys === null) return { problems: ["This file is not a Finance Wizard backup."] };
  if (Number(backup.backupVersion) > BACKUP_VERSION) return { problems: [NEWER_DATA] };
  return { data, problems: keys.flatMap((key) => checkSavedValue(key, data[key])) };
}

byId("backup-file").addEventListener("change", async () => {
  const input = byId("backup-file");
  const file = input.files[0];
  const message = byId("backup-message");
  if (!file) return;
  let result;
  try {
    const text = await readBackupFile(file);
    if (text === null) {
      message.textContent = "Restore cancelled. Nothing was changed.";
      input.value = "";
      return;
    }
    result = readBackup(text);
  } catch (error) {
    result = { problems: [error.code === "NEWER_DATA" ? error.message : "This file could not be read."] };
  }
  input.value = ""; // so the same file can be chosen again
  if (result.problems.length === 0 && Object.keys(result.data).length === 0) result.problems.push("This backup is empty.");
  if (result.problems.length > 0) {
    showProblems(message, "Nothing was restored:", result.problems);
    return;
  }
  if (!window.confirm(`Replace everything saved for ${activeUser ? `"${activeUser.name}"` : "you"} with this backup? This cannot be undone.`)) return;

  try {
    replaceSavedData(result.data);
  } catch (error) {
    message.textContent = error.message;
    return;
  }
  if (account) { // send it to the account after the page opens again
    account.hasChanges = true;
    saveAccount();
  }
  restart();
});

// ---------- Damaged data ----------
//
// Something saved can become unreadable, for example after a disk problem. The rest still opens,
// and the damaged part is never replaced without asking (see specs/004/spec.md).

const DAMAGED_KEY = "cfw_damaged_v1";
const PART_NAMES = {
  [ENTRIES_KEY]: "your entries", [GOALS_KEY]: "your retirement goals", [PROFILE_KEY]: "your profile",
  [DEBTS_KEY]: "your debts", [DETAILS_KEY]: "your account details", [TARGET_KEY]: "your yearly target",
  [LEDGER_KEY]: "your simulator and ledger"
};

function isDamaged(key) {
  const text = readSaved(key);
  if (text === null) return false;
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return true;
  }
  if (value === null) return false;
  if (key === ENTRIES_KEY) return !Array.isArray(value); // one odd entry must not hide the others
  if (key === GOALS_KEY || key === LEDGER_KEY) return typeof value !== "object"; // loadLedger checks the rest
  return checkSavedValue(key, value).length > 0;
}

function findDamaged() {
  damagedKeys.clear();
  Object.keys(PART_NAMES).filter(isDamaged).forEach((key) => damagedKeys.add(key));
}

// Keep the damaged text aside, in case it can be repaired one day
function keepDamagedCopy() {
  if (damagedKeys.size === 0) return;
  const copies = load(DAMAGED_KEY, {});
  damagedKeys.forEach((key) => { copies[key] = readSaved(key); });
  writeSaved(DAMAGED_KEY, JSON.stringify(copies));
}

function showDamaged() {
  const box = byId("damaged");
  box.hidden = damagedKeys.size === 0;
  if (box.hidden) return;
  const names = new Intl.ListFormat("en-CA").format([...damagedKeys].map((key) => PART_NAMES[key]));
  const buttons = makeElement("div", undefined, "macro-buttons");
  if (account && !account.needsSignIn) buttons.append(makeButton("Use my online copy", useOnlineCopy));
  buttons.append(makeButton("Restore a backup", () => goTo("tools", "backup-save")), makeButton("Start this part again", startDamagedAgain));
  box.replaceChildren(
    makeElement("strong", `⚠ The app cannot read ${names}.`),
    makeElement("p", "The damaged data is still saved, and nothing will replace it until you choose. Everything else works, but results that use this part are not complete."),
    buttons, makeElement("p", "", "message"));
}

async function useOnlineCopy() {
  const message = byId("damaged").querySelector(".message");
  if (account.hasChanges && !window.confirm("Some changes on this device are not online yet. The online copy will replace them. Continue?")) return;
  message.textContent = "One moment…";
  try {
    const online = await cloudLoad(session);
    if (online.text === null) throw new Error("There is no online copy.");
    useAccountData(await openOnline(online.text), online.version);
  } catch (error) {
    message.textContent = `⚠ ${error.message}`;
  }
}

function startDamagedAgain() {
  const online = account ? " Your next change will also replace the online copy, so try \"Use my online copy\" first." : "";
  if (!window.confirm(`Start this part again, empty? A copy of the damaged data is kept in this browser.${online}`)) return;
  try {
    keepDamagedCopy();
  } catch (error) {
    window.alert("There is no space for the copy, so nothing was changed.");
    return;
  }
  damagedKeys.forEach(removeSaved);
  damagedKeys.clear();
  restart();
}

// ---------- Accounts ----------
//
// See specs/005/spec.md. cloud.js talks to Firebase; this part decides when.
// The browser keeps a working copy, so the app also works without internet.

const ACCOUNT_KEY = "cfw_account";
const hasAccounts = Boolean(FIREBASE.apiKey && FIREBASE.projectId) && /^https?:$/.test(location.protocol);

// { uid, email, refreshToken, version, hasChanges, needsSignIn }, or null.
//   version    - the account's version that this browser last had
//   hasChanges - this browser has something the account does not have yet
//   onlineKey, onlineLock, lockSeen - see "Encrypted online copy"
let account = null;
let session = null;    // also has the short-lived key, which is never saved
let sendTimer = null;
let isSending = false;

function saveAccount() {
  if (session) account.refreshToken = session.refreshToken;
  save(ACCOUNT_KEY, account, true);
  showAccount();
}

// Everything saved for the active user, as { key: value }
function collectData() {
  const data = {};
  BACKUP_KEYS.forEach((key) => {
    const value = load(key, null);
    if (value !== null) data[key] = value;
  });
  return data;
}

function hasLocalData() {
  const data = collectData();
  return Boolean(data[ENTRIES_KEY]?.length || data[GOALS_KEY] || data[LEDGER_KEY] || data[PROFILE_KEY] || data[DEBTS_KEY]?.length || data[TARGET_KEY]);
}

// Replace what is saved for the active user. If the browser runs out of space, nothing changes.
function replaceSavedData(data) {
  const before = BACKUP_KEYS.map((key) => [key, readSaved(key)]);
  try {
    keepDamagedCopy();
  } catch (error) {
    // No space for the copy. The good data is more important.
  }
  try {
    BACKUP_KEYS.forEach((key) => {
      if (key in data) writeSaved(key, JSON.stringify(data[key]));
      else removeSaved(key);
    });
  } catch (error) {
    before.forEach(([key, text]) => (text === null ? removeSaved(key) : writeSaved(key, text)));
    throw new Error("This browser has no space left. Your data was not changed.");
  }
  damagedKeys.clear();
  showDamaged();
}

// ----- Encrypted online copy -----
//
// Only encrypted text is sent (specs/005): { app, backupVersion, isOnline: true, lock, sealed }.
// "sealed" is a backup, encrypted with the online key. "lock" lets another device get that key with
// the app password, or the recovery code, of the device that made the lock:
//   { place, password, recovery, keyBox }: a copy of that device's saved lock, and the online key
//   encrypted with that device's own key. Firebase and its owner never get a password, code or key.

const ONLINE_LIMIT = 899000; // firestore.rules accepts a little more

// This device's saved lock, and the online key inside it
async function makeOnlineLock(onlineKey) {
  const { state, lock } = readLock(activeUser.id);
  if (state !== "locked") throw new Error("Nothing was sent online, because this user's key is damaged.");
  return { place: userKey(activeUser.id, LOCK_KEY), password: lock.password, recovery: lock.recovery, keyBox: await seal(vaultKey, "online-key", onlineKey) };
}

async function sealOnline(text) {
  if (!account.onlineKey) account.onlineKey = toBase64(randomBytes(32));
  if (!account.onlineLock) {
    account.onlineLock = await makeOnlineLock(account.onlineKey);
    account.lockSeen = account.onlineLock.password.sealed;
  }
  const sealed = await seal(await importKey(fromBase64(account.onlineKey)), "online", text);
  const result = JSON.stringify({ app: "canadian-finance-wizard", backupVersion: BACKUP_VERSION, isOnline: true, lock: account.onlineLock, sealed });
  if (result.length > ONLINE_LIMIT) throw new Error("There is too much data to save online. It is safe on this device: make a backup in Tools.");
  return result;
}

// A new password or recovery code on this device also opens the online copy from now on
async function renewOnlineLock() {
  const current = readLock(activeUser.id).lock?.password.sealed;
  if (!account?.onlineLock || !current || account.lockSeen === current) return;
  if (account.lockSeen) {
    account.onlineLock = await makeOnlineLock(account.onlineKey);
    account.hasChanges = true;
    sendSoon();
  }
  account.lockSeen = current;
  saveAccount();
}

// Get the online key with a password or a recovery code
async function openOnlineLock(lock, typed) {
  for (const [name, text] of [["password", typed], ["recovery", cleanCode(typed)]]) {
    try {
      const keyBytes = await unlockKeyWith(text, lock[name], `${lock.place}.${name}`);
      return await unseal(await importKey(keyBytes), "online-key", lock.keyBox);
    } catch (error) {
      // Not this one
    }
  }
  throw new Error("This password or code is not correct.");
}

// Open what came from the account. Returns { text, key, lock }. Copies from before 2026-12-31 are not encrypted.
async function openOnline(text) {
  let saved = null;
  try {
    saved = JSON.parse(text);
  } catch (error) {
    // readBackup explains it
  }
  if (!saved?.isOnline) return { text };
  const openWith = async (key) => ({ text: await unseal(await importKey(fromBase64(key)), "online", saved.sealed), key, lock: saved.lock });
  if (account?.onlineKey) {
    const opened = await openWith(account.onlineKey).catch(() => null);
    if (opened) return opened;
  }
  const opened = await askPassword({
    title: "Open your online copy", button: "Open",
    text: "Your online copy is encrypted. Type the app password you use on the device that saved it, or its recovery code. This is not your email sign-in password.",
    check: async (typed) => {
      const key = await openOnlineLock(saved.lock, typed);
      return openWith(key).catch(() => { throw new Error("The password is correct, but the online copy is damaged."); });
    }
  });
  if (opened === null) throw new Error("The online copy was not opened. Click Update to try again.");
  return opened;
}

// Use the data that came from the account, after openOnline()
function useAccountData({ text, key, lock }, version) {
  const { data, problems } = text === null ? { data: {}, problems: [] } : readBackup(text);
  if (problems.length > 0) throw new Error(`The data in your account has a problem. ${problems[0]}`);
  replaceSavedData(data);
  account.version = version;
  account.dataVersion = BACKUP_VERSION;
  account.hasChanges = text !== null && !key; // replace a copy that is not encrypted yet
  if (key) {
    account.lockSeen = readLock(activeUser.id).lock?.password.sealed;
    account.onlineKey = key;
    account.onlineLock = lock;
  }
  saveAccount();
  if (account.hasChanges) sendSoon();
  insights = null;
  reloadSavedData();
  dateTheAge();
  fillGoalsForm();
  fillProfileForm();
  stopEditingDebt();
  showEverything();
  showInsights();
  showLedger();
}

function accountText() {
  return JSON.stringify(makeBackup(collectData()));
}

// If Firebase no longer accepts this device, ask for the password again. Nothing is deleted.
function noteCloudProblem(error) {
  if (SIGN_IN_AGAIN.includes(error.code)) {
    account.needsSignIn = true;
    saveAccount();
  }
  showAccount(error);
}

// Send this browser's changes to the account
async function sendChanges() {
  clearTimeout(sendTimer);
  if (!session || account.needsSignIn || !account.hasChanges || isSending) return;
  if (damagedKeys.size > 0) { // the online copy may be the only good one
    showAccount(new Error("Nothing is sent online until the damaged data is fixed."));
    return;
  }
  if (account.dataVersion > BACKUP_VERSION) { // this copy of the app is too old to send
    showAccount(newerDataError());
    return;
  }
  isSending = true;
  showAccount();
  const text = accountText();
  try {
    account.version = await cloudSave(session, await sealOnline(text), account.version);
    account.dataVersion = BACKUP_VERSION;
    account.hasChanges = accountText() !== text; // something may have changed while sending
    isSending = false;
    saveAccount();
    if (account.hasChanges) sendSoon();
  } catch (error) {
    isSending = false;
    if (error.code === "CHANGED") await getChanges();
    else noteCloudProblem(error);
  }
}

function sendSoon() {
  clearTimeout(sendTimer);
  sendTimer = setTimeout(sendChanges, 1000);
}

// Get what another device saved. If both sides changed, the person chooses.
async function getChanges() {
  if (!session || account.needsSignIn || isSending) return;
  try {
    const online = await cloudLoad(session);
    // Remembered, so nothing is sent later either. A newer copy of the app clears it.
    account.dataVersion = readBackupVersion(online.text);
    if (account.dataVersion > BACKUP_VERSION) {
      saveAccount();
      throw newerDataError();
    }
    if (online.version === account.version) {
      if (online.text !== null && !account.onlineKey) account.hasChanges = true; // encrypt an older copy
      saveAccount();
      if (account.hasChanges) await sendChanges();
      return;
    }
    const opened = await openOnline(online.text);
    if (!account.hasChanges || opened.text === accountText()) {
      useAccountData(opened, online.version);
      return;
    }
    const choice = await askChoice("Your account changed on another device",
      "This device also has changes that are not in your account. Which copy do you want to keep? The other one will be replaced.",
      [["account", "Use my account's copy"], ["device", "Keep this device's copy"], ["later", "Decide later"]]);
    if (choice === "account") useAccountData(opened, online.version);
    if (choice === "device") {
      if (opened.key) Object.assign(account, { onlineKey: opened.key, onlineLock: opened.lock });
      account.version = online.version;
      await sendChanges();
    }
    if (choice === "later") showAccount(new Error("Not saved online yet: your account changed on another device. Click Update to choose."));
  } catch (error) {
    noteCloudProblem(error);
    throw error;
  }
}

// Ask a question with several buttons. Closing the window means the last choice.
function askChoice(title, text, options) {
  return new Promise((resolve) => {
    const dialog = byId("choice-dialog");
    byId("choice-title").textContent = title;
    byId("choice-text").textContent = text;
    dialog.returnValue = "";
    byId("choice-buttons").replaceChildren(...options.map(([value, label], index) =>
      makeButton(label, () => dialog.close(value), index === 0 ? "" : "secondary")));
    dialog.addEventListener("close", () => resolve(dialog.returnValue || options[options.length - 1][0]), { once: true });
    dialog.showModal();
  });
}

// Signing in is optional. Without it, the data stays on this device.
function showAccount(problem) {
  if (!hasAccounts) return;
  const isSignedIn = Boolean(account && !account.needsSignIn);
  byId("account-bar").hidden = false;
  byId("sign-in-open").hidden = isSignedIn;
  byId("sign-out").hidden = !isSignedIn;
  byId("account-email").textContent = account ? account.email : "";
  let status = "Saved online";
  if (!account) status = "Saved on this device only";
  else if (account.needsSignIn) status = "⚠ Sign in again to save online. Your data on this device is safe.";
  else if (isSending) status = "Saving online…";
  else if (problem && problem.code !== "OFFLINE") status = `⚠ ${problem.message}`;
  else if (account.hasChanges) status = "⚠ Not saved online yet";
  else if (problem) status = "Offline";
  byId("account-status").textContent = status;
}

async function signIn(email, password) {
  const newSession = await cloudSignIn(email, password);
  const online = await cloudLoad(newSession); // also proves that this email is approved
  if (readBackupVersion(online.text) > BACKUP_VERSION) throw newerDataError();

  if (account && account.uid !== newSession.uid) {
    throw new Error(`This user is linked to ${account.email}. To use another email, create another user first.`);
  }
  const linked = findLinkedUser(newSession.uid, readUsers().list);
  if (linked && activeUser && linked.id !== activeUser.id) {
    throw new Error(`This email already belongs to the user "${linked.name}" on this device. Open that user instead.`);
  }

  if (account) { // the same person, signing in again
    session = newSession;
    account = { ...account, email: newSession.email, needsSignIn: false };
    saveAccount();
    await getChanges();
    return;
  }

  // First sign-in here. Is there data from before accounts existed?
  let useLocal = false;
  if (hasLocalData()) {
    const options = [["add", "Put it in my account"], ["skip", "Do not use it"], ["cancel", "Cancel"]];
    const choice = await askChoice("This user already has data on this device", online.text === null
      ? "Do you want to put it in your account? If you do not use it, it is removed from this device."
      : "Your account also has data. If you put this device's data in your account, it replaces the account's data. If you do not use it, it is removed from this device.",
    online.text === null ? options : [options[1], options[0], options[2]]);
    if (choice === "cancel") throw new Error("Sign-in cancelled. Nothing was changed.");
    useLocal = choice === "add";
  }
  session = newSession;
  account = { uid: newSession.uid, email: newSession.email, refreshToken: newSession.refreshToken, version: online.version, hasChanges: useLocal, needsSignIn: false };
  if (useLocal) {
    saveAccount();
    await sendChanges();
  } else {
    try {
      useAccountData(await openOnline(online.text), online.version);
    } catch (error) {
      session = null;
      account = null;
      removeSaved(ACCOUNT_KEY);
      throw error;
    }
  }
}

async function signOut() {
  const choice = await askChoice("Sign out", "Your data stays in your online account, encrypted. To open it again, you need your app password or recovery code. What should happen to the copy on this device?",
    [["remove", "Remove it from this device"], ["keep", "Keep it on this device"], ["cancel", "Cancel"]]);
  if (choice === "cancel") return;
  if (account.hasChanges) await sendChanges();
  if (account.hasChanges || isSending) {
    window.alert("Your latest changes are not saved online yet, so you are still signed in. Check your internet connection, reload the page and try again.");
    return;
  }
  clearTimeout(sendTimer);
  session = null;
  account = null;
  if (choice === "remove") USER_DATA_KEYS.forEach(removeSaved);
  else removeSaved(ACCOUNT_KEY);
  restart();
}

async function startAccounts() {
  if (!hasAccounts) return;
  byId("sign-in-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = byId("sign-in-button");
    const message = byId("sign-in-message");
    if (button.disabled) return;
    button.disabled = true;
    message.textContent = "Signing in…";
    try {
      await signIn(byId("sign-in-email").value.trim(), byId("sign-in-password").value);
      byId("sign-in-form").reset();
      message.textContent = "";
      byId("sign-in").close();
    } catch (error) {
      message.textContent = `⚠ ${error.message}`;
      byId("sign-in-password").value = "";
    }
    button.disabled = false;
    showAccount();
  });

  byId("password-email").addEventListener("click", async () => {
    const email = byId("sign-in-email");
    const message = byId("sign-in-message");
    if (!email.value.trim() || !email.checkValidity()) {
      message.textContent = "Type your email first, then click the link again.";
      email.focus();
      return;
    }
    message.textContent = "Sending…";
    try {
      await cloudSendPasswordEmail(email.value.trim());
    } catch (error) {
      if (error.code !== "EMAIL_NOT_FOUND") {
        message.textContent = `⚠ ${error.message}`;
        return;
      }
    }
    // The same answer for every email, so nobody can find out who has an account
    message.textContent = "If this email is approved, you will get a link to choose your password. Check your spam folder too.";
  });

  byId("sign-in-open").addEventListener("click", () => {
    if (account) byId("sign-in-email").value = account.email;
    byId("sign-in-message").textContent = "";
    byId("sign-in").showModal();
  });
  byId("sign-in-cancel").addEventListener("click", () => byId("sign-in").close());
  byId("sign-out").addEventListener("click", signOut);
  window.addEventListener("online", () => getChanges().catch(() => {}));

  // save() calls this after every change
  afterSave = (key) => {
    // Insights arrive by themselves on every device, so they are not a change to send
    if (!account || !BACKUP_KEYS.includes(key) || key === INSIGHTS_KEY) return;
    account.hasChanges = true;
    sendSoon();
    try {
      saveAccount();
    } catch (error) {
      // No space for this note, but the change itself is saved and will be sent
    }
  };

  // Another tab of this browser changed something: use it here too
  window.addEventListener("storage", async (event) => {
    const changed = [ACCOUNT_KEY, ...BACKUP_KEYS].find((key) => event.key === storageKey(key));
    if (damagedKeys.has(changed)) { // fixed in the other tab
      restart();
      return;
    }
    if (changed) await readKeyAgain(changed);
    if (changed === ACCOUNT_KEY) {
      const other = load(ACCOUNT_KEY, null);
      if (!other || !account || other.uid !== account.uid) restart(); // signed in or out there
      else {
        account = other;
        showAccount();
      }
    } else if (changed) {
      try {
        readAllSavedData();
        showEverything();
        showLedger();
      } catch (error) {
        // The other tab is still writing. Update will read it again.
      }
    }
  });

  showAccount();
  if (!account) return;
  session = { uid: account.uid, email: account.email, refreshToken: account.refreshToken };
  await getChanges().catch(() => {}); // the message is already on screen
  await renewOnlineLock().catch(() => {}); // tried again the next time
}

// ---------- Creating and switching users ----------

// Open another user. The page starts again, so nothing of this user stays on screen.
async function openUser(id) {
  if (account && account.hasChanges) { // try to finish saving online, but do not wait long
    await Promise.race([sendChanges(), new Promise((resolve) => setTimeout(resolve, 3000))]);
  }
  changeUsers((latest) => { latest.activeId = id; });
  location.hash = "#/overview";
  restart();
}

function showUsers() {
  const list = activeUser ? users.list : [{ id: "", name: "This browser" }];
  byId("user-select").replaceChildren(...list.map((user) => new Option(user.name, user.id)));
  byId("user-select").value = activeUser ? activeUser.id : "";

  const rows = users.list.map((user) => {
    const isActive = user.id === activeUser.id;
    const buttons = makeElement("div", undefined, "row-buttons");
    // Only an open user can be changed. The others ask for their password first.
    let actions = isActive ? [] : [["Open", () => openUser(user.id)]];
    if (isActive && vaultKey) actions = [
      ["Rename", () => startUserForm(user)],
      ["Change password", () => { byId("users-dialog").close(); showLock("change"); }],
      ["Delete", () => deleteUser(user), "delete"]
    ];
    actions.forEach(([text, onClick, className]) => {
      const button = makeButton(text, onClick, className);
      button.setAttribute("aria-label", `${text} ${user.name}`);
      buttons.appendChild(button);
    });
    const name = makeElement("div", user.name);
    if (isActive) name.append(" ", makeElement("span", "Active", "tag"));
    return { cells: [name, buttons] };
  });
  byId("users-list").replaceChildren(makeTable(["Name", ""], rows));
}

let editingUserId = null; // the user being renamed, or null when creating one

function startUserForm(user = null) {
  editingUserId = user ? user.id : null;
  byId("user-form").reset();
  byId("user-message").textContent = "";
  byId("user-title").textContent = user ? "Rename user" : "Create a user";
  byId("user-submit").textContent = user ? "Save name" : "Create user";
  byId("user-extra").hidden = Boolean(user);
  if (user) byId("user-name").value = user.name;
  byId("user-dialog").showModal();
}

byId("user-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const message = byId("user-message");
  const name = byId("user-name").value.trim();
  const isTaken = readUsers().list.some((user) => user.id !== editingUserId && user.name.toLowerCase() === name.toLowerCase());
  if (!name || isTaken) {
    message.textContent = name ? "There is already a user with this name." : "Please type a name.";
    return;
  }
  if (!activeUser) {
    message.textContent = "This browser has no space left or does not let the app save, so users cannot be created here.";
    return;
  }

  try {
    if (editingUserId) {
      const id = editingUserId;
      changeUsers((latest) => latest.list.filter((user) => user.id === id).forEach((user) => { user.name = name; }));
      activeUser.name = users.list.find((user) => user.id === activeUser.id)?.name ?? activeUser.name;
      showUsers();
      showOverview();
      byId("user-dialog").close();
      return;
    }
    const target = byId("user-target").value;
    const user = newUser(name, byId("user-province").value || null, target === "" ? null : Number(target));
    changeUsers((latest) => latest.list.push(user));
    openUser(user.id);
  } catch (error) {
    message.textContent = "This browser has no space left, so nothing was changed.";
  }
});

function deleteUser(user) {
  const saved = load(ACCOUNT_KEY, null);
  let online = vaultKey
    ? "There is no online copy, so back up first if you may need it."
    : "This user is locked, so the app cannot make a backup or tell whether an online copy is up to date.";
  if (saved) online = saved.hasChanges
    ? `⚠ Some changes are not in the online account of ${saved.email} yet, and would be lost.`
    : `The copy in the online account of ${saved.email} is not deleted.`;
  if (!window.confirm(`Delete "${user.name}" and all their data on this device? ${online} This cannot be undone.`)) return;

  // Only the active user can be deleted. Nothing may be saved for this user any more.
  clearTimeout(sendTimer);
  afterSave = null;
  vault.clear();
  vaultKey = null;
  changeUsers((latest) => {
    latest.list = latest.list.filter((other) => other.id !== user.id);
    if (latest.activeId === user.id) latest.activeId = latest.list[0]?.id ?? null;
  });
  [...USER_DATA_KEYS, LOCK_KEY, LINK_KEY].forEach((key) => localStorage.removeItem(userKey(user.id, key)));
  location.hash = "#/overview";
  restart();
}

[...byId("p-province").options].forEach((option) => byId("user-province").add(new Option(option.text, option.value)));
byId("user-select").addEventListener("change", () => openUser(byId("user-select").value));
byId("user-create").addEventListener("click", () => startUserForm());
byId("users-create").addEventListener("click", () => startUserForm());
byId("users-open").addEventListener("click", () => byId("users-dialog").showModal());
byId("users-close").addEventListener("click", () => byId("users-dialog").close());
byId("user-cancel").addEventListener("click", () => byId("user-dialog").close());

// Another tab created, renamed or deleted a user
window.addEventListener("storage", (event) => {
  if (event.key !== USERS_KEY || !activeUser) return;
  const latest = readUsers();
  if (!latest.list.some((user) => user.id === activeUser.id)) {
    afterSave = null;
    vault.clear(); // so nothing is written for a deleted user
    vaultKey = null;
    restart();
    return;
  }
  users = latest;
  activeUser.name = users.list.find((user) => user.id === activeUser.id).name;
  showUsers();
  showOverview();
});

// ---------- Lock screen ----------
//
// Shown until the active user's password is typed. See Privacy in specs/009/spec.md.

const MIN_PASSWORD = 10;

const LOCK_SCREENS = {
  open: { title: "Open", text: "Type this user's password. Their data is encrypted, so nobody can read it without it.", first: "Password", button: "Open" },
  create: { title: "Protect", text: "Choose a password for this user. Everything already saved is kept, and will be encrypted. Until then, nothing is shown.", button: "Set password" },
  recover: { title: "New password for", text: "Type the recovery code you saved when you set the password.", first: "Recovery code", button: "Set new password" },
  change: { title: "Change the password of", text: "You will also get a new recovery code. The old one stops working.", first: "Current password", button: "Change password" }
};

let lockScreen = null;   // the name of the screen shown now
let isStarted = false;   // true once the user's data is on screen
let isLockBusy = false;

function showLock(name) {
  lockScreen = name;
  const screen = LOCK_SCREENS[name];
  document.body.classList.add("locked");
  byId("lock-form").reset();
  byId("lock-form").hidden = false;
  byId("lock-done").hidden = true;
  byId("lock-message").textContent = "";
  byId("lock-title").textContent = `${screen.title} ${activeUser.name}`;
  byId("lock-text").textContent = screen.text;
  byId("lock-button").textContent = screen.button;

  byId("lock-first-label").hidden = !screen.first;
  byId("lock-first-name").textContent = screen.first ?? "";
  byId("lock-first").required = Boolean(screen.first);
  byId("lock-first").type = name === "recover" ? "text" : "password";
  const hasNew = name !== "open";
  byId("lock-new-fields").hidden = !hasNew;
  byId("lock-new").required = hasNew;
  byId("lock-again").required = hasNew;

  byId("lock-forgot").hidden = name !== "open";
  byId("lock-delete").hidden = name !== "recover";
  byId("lock-cancel").hidden = !["recover", "change"].includes(name);
  byId(screen.first ? "lock-first" : "lock-new").focus();
}

// Show the recovery code, the only time it can be read
function showRecoveryCode(code) {
  byId("lock-form").reset();
  byId("lock-form").hidden = true;
  byId("lock-done").hidden = false;
  byId("lock-title").textContent = "Save your recovery code";
  byId("lock-text").textContent = "If you forget your password, this code is the only way to open this user on this device. " +
    "Write it down or keep it somewhere only you can see. It is not shown again.";
  byId("lock-code").textContent = code;
  byId("lock-saved").checked = false;
  byId("lock-continue").disabled = true;
}

// The user is open: show the app
function leaveLock() {
  byId("lock-code").textContent = "";
  document.body.classList.remove("locked");
  lastActivity = Date.now();
  if (!isStarted) startApp();
  else if (account) renewOnlineLock().catch(() => {}); // the password was changed
}

// ----- Lock by itself -----

const LOCK_AFTER = 10 * 60 * 1000; // without a click, key, touch or scroll
const LOCKED_NOTE = "cfw_locked_by_itself"; // only until this tab closes
let lastActivity = Date.now();

["pointerdown", "keydown", "wheel", "scroll", "touchstart"].forEach((name) =>
  window.addEventListener(name, () => {
    lockIfIdle(); // a computer that slept has not run the timer yet
    lastActivity = Date.now();
  }, { passive: true, capture: true }));

function lockIfIdle() {
  if (!vaultKey || !isStarted || Date.now() - lastActivity < LOCK_AFTER) return;
  lastActivity = Date.now(); // once is enough
  document.body.classList.add("locked"); // hide everything at once
  try {
    sessionStorage.setItem(LOCKED_NOTE, "yes");
  } catch (error) {
    // The note is not important
  }
  restart();
}
setInterval(lockIfIdle, 15000);
document.addEventListener("visibilitychange", lockIfIdle);

// Check what was typed and do it. Returns the new recovery code, or null when just opening.
async function useLock(first, password) {
  const id = activeUser.id;
  const { state, lock } = readLock(id);
  if (state === "damaged") throw new Error("The key of this user is damaged or missing, so the data cannot be opened. Nothing was changed.");
  if (lockScreen === "create") {
    if (state !== "none") { // done in another tab meanwhile
      restart();
      return null;
    }
    try {
      return await protectUser(password);
    } catch (error) {
      const reason = error.name === "QuotaExceededError" ? "This browser has no space left" : "The data could not be encrypted";
      throw new Error(`${reason}, so the password was not set and nothing was changed.`);
    }
  }

  const isRecovery = lockScreen === "recover";
  const place = `${userKey(id, LOCK_KEY)}.${isRecovery ? "recovery" : "password"}`;
  let keyBytes;
  try {
    keyBytes = await unlockKeyWith(isRecovery ? cleanCode(first) : first, isRecovery ? lock.recovery : lock.password, place);
  } catch (error) {
    throw new Error(isRecovery ? "This recovery code is not correct." : "This password is not correct.");
  }
  const code = lockScreen === "open" ? null : await saveLock(id, keyBytes, password);
  if (!vaultKey) await openVault(keyBytes);
  return code;
}

byId("lock-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (isLockBusy) return;
  const message = byId("lock-message");
  const password = byId("lock-new").value;
  if (lockScreen !== "open") {
    let problem = "";
    if (password.length < MIN_PASSWORD) problem = `Use at least ${MIN_PASSWORD} characters. A few words together are easy to remember.`;
    else if (password !== byId("lock-again").value) problem = "The two new passwords are not the same.";
    if (problem) {
      message.textContent = problem;
      return;
    }
  }
  isLockBusy = true;
  byId("lock-button").disabled = true;
  message.textContent = "One moment…";
  try {
    const code = await useLock(byId("lock-first").value, password);
    if (code) showRecoveryCode(code);
    else if (vaultKey) leaveLock();
  } catch (error) {
    message.textContent = `⚠ ${error.message}`;
    byId("lock-first").value = "";
  }
  isLockBusy = false;
  byId("lock-button").disabled = false;
});

byId("lock-saved").addEventListener("change", () => { byId("lock-continue").disabled = !byId("lock-saved").checked; });
byId("lock-continue").addEventListener("click", leaveLock);
byId("lock-forgot").addEventListener("click", () => showLock("recover"));
byId("lock-delete").addEventListener("click", () => deleteUser(activeUser));
byId("lock-cancel").addEventListener("click", () => {
  if (lockScreen === "change") leaveLock();
  else showLock("open");
});
byId("lock-now").addEventListener("click", () => openUser(activeUser.id));

// ---------- Menu ----------
//
// One view is shown at a time. The address ends in "#/name", so Back works.

const VIEWS = ["overview", "profile", "accounts", "cash-flow", "advice", "tools"];
let currentView = null;

function showView() {
  const asked = location.hash.replace("#/", "");
  const view = VIEWS.includes(asked) ? asked : "overview";
  if (view === currentView) return;
  const isFirst = currentView === null; // the page just opened: leave the focus alone
  currentView = view;
  VIEWS.forEach((name) => { byId(`view-${name}`).hidden = name !== view; });
  document.querySelectorAll("#menu a").forEach((link) => {
    if (link.hash === `#/${view}`) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  window.scrollTo(0, 0);
  const heading = [...byId(`view-${view}`).querySelectorAll("h2")].find((item) => !item.closest("[hidden]"));
  document.title = `${document.querySelector("#menu [aria-current]").textContent} | Canadian Finance Wizard`;
  if (isFirst || !heading) return;
  // Tell screen readers and the keyboard where the new page starts
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}

// Open a view and, if asked, go to one part of it
function goTo(view, partId) {
  location.hash = `#/${view}`;
  showView();
  if (!partId) return;
  const part = byId(partId);
  const form = part.closest(".on-demand");
  if (form) form.hidden = false;
  for (let box = part.closest("details"); box; box = box.parentElement.closest("details")) box.open = true;
  if (partId === "profile-form" && !profile) part.querySelector("details").open = true;
  part.scrollIntoView();
  const field = part.querySelector("input, select, textarea");
  if (field) field.focus({ preventScroll: true });
}

window.addEventListener("hashchange", showView);

// ---------- Update button ----------
//
// Reads the saved data again, runs every calculation and redraws every result.
// If anything fails, the last good results stay on screen.

const UPDATE_WAIT = 8000; // stop waiting for the insights file after 8 seconds
let isUpdating = false;

// Every part of the page that shows results
const RESULT_IDS = [
  "overview", "target-result", "goal-path", "pace-hint", "profile-summary", "room-now",
  "plan-summary", "missing-title", "plan-missing", "plan-steps", "plan-diagnostic", "plan-compare", "plan-macro", "plan-sources", "account-details", "old-advice", "debt-list", "cash-flow", "opportunities", "tax-facts-note", "performance", "peaks", "history", "heatmap", "heatmap-year", "heatmap-details", "heatmap-legend", "macro-heading", "macro-content",
  "ledger-tables", "sim-account", "sim-product", "sim-summary", "sim-chart", "sim-table", "sim-notes",
  "sim-problems", "sim-scenarios", "compare-a", "compare-b", "compare-result"
];

// Remember what is on screen. Returns a function that puts it back.
function rememberResults() {
  const parts = RESULT_IDS.map((id) => ({ element: byId(id), children: [...byId(id).childNodes], value: byId(id).value }));
  const isHidden = byId("sim-results").hidden;
  const data = { entries, goals, insights, ledger, advice, profile, debts, accountDetails, yearlyTarget, chartData };
  return () => {
    ({ entries, goals, insights, ledger, advice, profile, debts, accountDetails, yearlyTarget, chartData } = data);
    parts.forEach(({ element, children, value }) => {
      element.replaceChildren(...children);
      if (value !== undefined) element.value = value;
    });
    byId("sim-results").hidden = isHidden;
  };
}

// Read one saved key again, and stop with a clear message if it is damaged
function readSavedAgain(key, name, current) {
  const text = readSaved(key);
  if (text === null || damagedKeys.has(key)) return current; // never saved, or damaged and left alone
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`Your saved ${name} could not be read.`);
  }
  if (value === null) return null;
  const problems = checkSavedValue(key, value);
  if (problems.length > 0) throw new Error(`Your saved ${name} have a problem. ${problems[0]}`);
  return value;
}

function readAllSavedData() {
  if (entries.length > 0 && readSaved(ENTRIES_KEY) === null) {
    throw new Error("Your saved entries are missing from this browser.");
  }
  entries = readSavedAgain(ENTRIES_KEY, "entries", entries) ?? [];
  goals = readSavedAgain(GOALS_KEY, "goals", goals);
  if (!insightsAreSample) insights = readSavedAgain(INSIGHTS_KEY, "insights", insights);
  profile = readSavedAgain(PROFILE_KEY, "profile details", profile);
  debts = readSavedAgain(DEBTS_KEY, "debts", debts) ?? [];
  accountDetails = readSavedAgain(DETAILS_KEY, "account details", accountDetails) ?? [];
  yearlyTarget = readSavedAgain(TARGET_KEY, "yearly target details", yearlyTarget);
  advice = readSavedAgain(ADVICE_KEY, "advice details", advice);
  const savedLedger = readSavedAgain(LEDGER_KEY, "ledger items", ledger) ?? emptyLedger();
  ledger = { ...savedLedger, dim_tax_rules: addMissingRules(savedLedger.dim_tax_rules) };
}

// Forget what is on screen, and use only what is saved
function reloadSavedData() {
  entries = [];
  goals = null;
  ledger = emptyLedger();
  advice = null;
  profile = null;
  debts = [];
  accountDetails = [];
  yearlyTarget = null;
  readAllSavedData();
}

undoUnsaved = () => {
  reloadSavedData();
  showEverything();
  showLedger();
};

function showLastUpdate() {
  const time = load(LAST_UPDATE_KEY, null);
  byId("update-time").textContent = Number.isFinite(time)
    ? `Last updated: ${new Date(time).toLocaleString("en-CA", { dateStyle: "medium", timeStyle: "short" })}`
    : ""; // nothing to say before the first update
}

function showUpdating(isBusy) {
  isUpdating = isBusy;
  byId("update-button").disabled = isBusy;
  byId("update-button").classList.toggle("busy", isBusy);
  byId("update-label").textContent = isBusy ? "Updating…" : "Update";
}

async function updateEverything() {
  if (isUpdating) return; // already working
  const message = byId("update-message");
  showUpdating(true);
  message.className = "message";
  message.textContent = "";

  let undo = null;
  try {
    // A short wait lets the browser draw the spinner before the calculations
    let note = "";
    await Promise.all([
      getChanges().catch((error) => { note = `${error.message} Results use the data on this device.`; }),
      new Promise((resolve) => setTimeout(resolve, 400))
    ]);
    note = await fetchInsights() || note;

    undo = rememberResults();
    await readVaultAgain();
    [...damagedKeys].filter((key) => !isDamaged(key)).forEach((key) => damagedKeys.delete(key)); // fixed since then
    showDamaged();
    readAllSavedData();
    byId("entry-date").max = todayLocal(); // the page may have been open since yesterday
    showEverything();
    showInsights();
    showLedger();
    save(LAST_UPDATE_KEY, Date.now(), true);

    showLastUpdate();
    if (damagedKeys.size > 0) throw new Error("A part of your saved data could not be read. See the message at the top of the page.");
    message.classList.add("good");
    message.textContent = `✅ Everything is up to date.${note ? ` ${note}` : ""}`;
  } catch (error) {
    if (undo) undo();
    message.classList.add("bad");
    message.textContent = `⚠ The update failed: ${error.message} The last good results are still shown.`;
  } finally {
    showUpdating(false);
  }
}

byId("update-button").addEventListener("click", updateEverything);

// ---------- Website and iPhone app ----------

// Only on the website: work offline, and ask the browser not to clear the saved data
if (/^https?:$/.test(location.protocol)) {
  // Only the app's own script files may run. By double-click, some browsers do not count
  // local files as the app's own, so there this rule is left out.
  const rule = makeElement("meta");
  rule.httpEquiv = "Content-Security-Policy";
  rule.content = "script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'";
  document.head.appendChild(rule);
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {}); // the app also works without it
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
}

// ---------- Start the app ----------

byId("entry-date").value = todayLocal();
byId("entry-date").max = todayLocal(); // no future dates
byId("flame-hint").textContent =
  `🔥 marks contributions of ${wholeDollars.format(SIGNIFICANT_AMOUNT)} or more.`;

// Fill the goals form with what was saved last time
function fillGoalsForm() {
  byId("current-age").value = goals ? ageNow() : "";
  byId("retirement-age").value = goals ? goals.retirementAge : "";
  byId("target-amount").value = goals ? goals.targetAmount : load("cfw_start_v1", null)?.targetAmount ?? "";
  const cpi = MARKET.benchmarks.inflation;
  byId("inflation-rate").value = goals ? goals.inflationRate : cpi.ratePct; // a suggestion until goals are saved
  byId("cpi-hint").replaceChildren(`Latest CPI from Statistics Canada: ${cpi.ratePct}% (${cpi.period}). `);
  if (goals && goals.inflationRate !== cpi.ratePct) {
    byId("cpi-hint").append(makeButton(`Use ${cpi.ratePct}%`, () => {
      byId("inflation-rate").value = cpi.ratePct;
      byId("cpi-hint").textContent = "Click Save goals to use it.";
    }));
  }
  byId("cpp-monthly").value = goals?.cppMonthly ?? "";
  byId("canada-years").value = goals?.canadaYears ?? "";
  fillTargetForm();
  byId("part-goals").textContent = goals ? "✓ Complete" : "To fill in";
  byId("part-goals").classList.toggle("to-do", !goals);
  byId("goal-part").open = !goals;
}

// Read the open user's data. Damaged parts count as empty, so the rest still opens.
function loadEverything() {
  findDamaged();
  entries = damagedKeys.has(ENTRIES_KEY) ? [] : load(ENTRIES_KEY, []);
  goals = damagedKeys.has(GOALS_KEY) ? null : load(GOALS_KEY, null);
  insights = loadInsights();
  ledger = loadLedger();
  profile = loadChecked(PROFILE_KEY, checkProfile, null);
  debts = loadChecked(DEBTS_KEY, checkDebts, []);
  accountDetails = loadChecked(DETAILS_KEY, checkDetails, []);
  advice = loadAdvice();
  yearlyTarget = loadChecked(TARGET_KEY, checkTarget, null);
  account = hasAccounts ? load(ACCOUNT_KEY, null) : null;
}

// Show the app, once the user is open
function startApp() {
  isStarted = true;
  loadEverything();
  dateTheAge();
  showLastUpdate();
  fillGoalsForm();
  fillProfileForm();
  showUsers();
  showInsights();
  showLedger();
  showEverything();
  showView();
  showDamaged();
  startAccounts().then(fetchInsights);
}

showUsers();
if (!activeUser) leaveLock(); // the browser does not let the app save, so there are no users
else if (!window.crypto?.subtle) {
  showLock("open");
  byId("lock-form").hidden = true;
  byId("lock-text").textContent = "This browser cannot encrypt data here, so the app will not open this user. " +
    "Nothing was changed. Use a current version of Chrome, Edge, Firefox or Safari, and a web address that starts with https.";
} else {
  showLock(readLock(activeUser.id).state === "none" ? "create" : "open");
  try {
    if (sessionStorage.getItem(LOCKED_NOTE)) byId("lock-message").textContent = "Locked after 10 minutes without activity. Everything you saved is safe.";
    sessionStorage.removeItem(LOCKED_NOTE);
  } catch (error) {
    // The note is not important
  }
}
