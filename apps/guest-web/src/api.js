function config() {
  const value = window.MOMENTIA_CONFIG ?? {};
  const apiUrl = typeof value.apiUrl === "string" ? value.apiUrl.replace(/\/$/, "") : "";
  const firebaseApiKey = typeof value.firebaseApiKey === "string" ? value.firebaseApiKey.trim() : "";
  if (!/^https:\/\//.test(apiUrl) || !firebaseApiKey) {
    throw new Error("Momentia todavía no está configurado para este sitio.");
  }
  return { apiUrl, firebaseApiKey };
}

async function jsonRequest(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { Accept: "application/json", "Content-Type": "application/json", ...(options.headers ?? {}) },
    cache: "no-store",
    referrerPolicy: "no-referrer"
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const message = payload?.message ?? payload?.error?.message ?? "No se pudo completar la solicitud.";
    throw new Error(Array.isArray(message) ? message.join(", ") : String(message));
  }
  return payload;
}

async function firebaseRequest(method, body) {
  const settings = config();
  const url = "https://identitytoolkit.googleapis.com/v1/" + method + "?key=" + encodeURIComponent(settings.firebaseApiKey);
  return jsonRequest(url, { method: "POST", body: JSON.stringify(body) });
}

export async function createAccount(email, password) {
  const result = await firebaseRequest("accounts:signUp", { email, password, returnSecureToken: true });
  await firebaseRequest("accounts:sendOobCode", { requestType: "VERIFY_EMAIL", idToken: result.idToken });
  return { email: result.email };
}

export async function signIn(email, password) {
  const firebase = await firebaseRequest("accounts:signInWithPassword", {
    email, password, returnSecureToken: true
  });
  const lookup = await firebaseRequest("accounts:lookup", { idToken: firebase.idToken });
  if (lookup.users?.[0]?.emailVerified !== true) {
    await firebaseRequest("accounts:sendOobCode", { requestType: "VERIFY_EMAIL", idToken: firebase.idToken });
    throw new Error("Primero verifica tu correo. Te hemos enviado un nuevo enlace de verificación.");
  }
  const settings = config();
  const session = await jsonRequest(settings.apiUrl + "/auth/sessions", {
    method: "POST",
    headers: { Authorization: "Bearer " + firebase.idToken },
    body: "{}"
  });
  if (!session?.accessToken) throw new Error("El servidor no devolvió una sesión válida.");
  return session.accessToken;
}

export async function redeemInvite(accessToken, token) {
  const settings = config();
  return jsonRequest(settings.apiUrl + "/event-invitations/links/redeem", {
    method: "POST",
    headers: { Authorization: "Bearer " + accessToken },
    body: JSON.stringify({ token })
  });
}

export async function closeSession(accessToken) {
  const settings = config();
  await fetch(settings.apiUrl + "/auth/sessions/current", {
    method: "DELETE",
    headers: { Authorization: "Bearer " + accessToken },
    cache: "no-store",
    referrerPolicy: "no-referrer"
  });
}

export function isConfigured() {
  try { config(); return true; } catch { return false; }
}