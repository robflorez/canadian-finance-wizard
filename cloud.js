// Canadian Finance Wizard: talks to Firebase (see specs/005/spec.md).
//
// This file only sends and receives. It never reads the page or saved data.
// Firebase checks the passwords and decides who may read what.

// From the Firebase console: Project settings > Your apps. These two values are
// not secret: every visitor's browser needs them. The rules protect the data.
// Leave them empty to use the app without accounts.
const FIREBASE = { apiKey: "AIzaSyCgmUGwdF09UXC78f1xE08BIcnhqaruzM0", projectId: "canadian-finance-wizard" };

const SIGN_IN_URL = "https://identitytoolkit.googleapis.com/v1/accounts:";
const TOKEN_URL = "https://securetoken.googleapis.com/v1/token";
const DATA_URL = "https://firestore.googleapis.com/v1/projects/";
const CLOUD_WAIT = 12000; // stop waiting for an answer after 12 seconds

// Firebase's codes, in plain words
const CLOUD_MESSAGES = {
  INVALID_LOGIN_CREDENTIALS: "The email or password is not correct.",
  EMAIL_NOT_FOUND: "The email or password is not correct.",
  INVALID_PASSWORD: "The email or password is not correct.",
  INVALID_EMAIL: "Type a valid email.",
  MISSING_PASSWORD: "Type your password.",
  USER_DISABLED: "This account is turned off. Ask the owner of the app.",
  TOO_MANY_ATTEMPTS_TRY_LATER: "Too many tries. Wait a few minutes, or reset your password.",
  PERMISSION_DENIED: "This email cannot save online yet. You can still use the app on this device, or ask the owner to add it."
};

// These mean the person must type their password again
const SIGN_IN_AGAIN = ["TOKEN_EXPIRED", "INVALID_REFRESH_TOKEN", "USER_NOT_FOUND", "USER_DISABLED", "UNAUTHENTICATED"];

// An error with a short code, so app.js knows what happened. "OFFLINE" means no answer.
function cloudError(code) {
  const error = new Error(CLOUD_MESSAGES[code] ?? "The online service had a problem. Try again later.");
  error.code = code;
  return error;
}

async function callCloud(url, options = {}) {
  let response;
  let body;
  try {
    response = await fetch(url, { ...options, signal: AbortSignal.timeout(CLOUD_WAIT) });
    body = await response.json();
  } catch (error) {
    const offline = cloudError("OFFLINE");
    offline.message = "The online service cannot be reached. Check your internet connection.";
    throw offline;
  }
  if (response.ok) return body;
  // Sign-in answers have the code in "message", such as "WEAK_PASSWORD : ...". Data answers have it in "status".
  const { message = "", status = "" } = body.error ?? {};
  const code = message.split(" ")[0];
  throw cloudError(/^[A-Z_]+$/.test(code) ? code : status);
}

function postJson(url, data) {
  return callCloud(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
}

// A session is { uid, email, refreshToken, idToken, idTokenEnds }
async function cloudSignIn(email, password) {
  const answer = await postJson(`${SIGN_IN_URL}signInWithPassword?key=${FIREBASE.apiKey}`, { email, password, returnSecureToken: true });
  return {
    uid: answer.localId, email: answer.email, refreshToken: answer.refreshToken,
    idToken: answer.idToken, idTokenEnds: Date.now() + Number(answer.expiresIn) * 1000
  };
}

function cloudSendPasswordEmail(email) {
  return postJson(`${SIGN_IN_URL}sendOobCode?key=${FIREBASE.apiKey}`, { requestType: "PASSWORD_RESET", email });
}

// The key that opens the data lasts one hour. Get a new one a minute before it ends.
async function getIdToken(session) {
  if (session.idToken && session.idTokenEnds > Date.now() + 60000) return session.idToken;
  const answer = await callCloud(`${TOKEN_URL}?key=${FIREBASE.apiKey}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: session.refreshToken })
  });
  session.idToken = answer.id_token;
  session.idTokenEnds = Date.now() + Number(answer.expires_in) * 1000;
  session.refreshToken = answer.refresh_token;
  return session.idToken;
}

function documentUrl(session) {
  return `${DATA_URL}${FIREBASE.projectId}/databases/(default)/documents/users/${session.uid}`;
}

// Get the person's data: { text, version }. Both are null if nothing was saved yet.
async function cloudLoad(session) {
  const token = await getIdToken(session);
  try {
    const answer = await callCloud(documentUrl(session), { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
    return { text: answer.fields.data.stringValue, version: answer.updateTime };
  } catch (error) {
    if (error.code === "NOT_FOUND") return { text: null, version: null };
    throw error;
  }
}

// Save the person's data, but only if the account still has the version we know.
// Otherwise the error code is "CHANGED": another device saved in the meantime.
async function cloudSave(session, text, version) {
  const token = await getIdToken(session);
  const condition = version === null ? "currentDocument.exists=false" : `currentDocument.updateTime=${encodeURIComponent(version)}`;
  try {
    const answer = await callCloud(`${documentUrl(session)}?${condition}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ fields: { data: { stringValue: text } } })
    });
    return answer.updateTime;
  } catch (error) {
    if (["FAILED_PRECONDITION", "ALREADY_EXISTS", "ABORTED", "NOT_FOUND"].includes(error.code)) throw cloudError("CHANGED");
    throw error;
  }
}
