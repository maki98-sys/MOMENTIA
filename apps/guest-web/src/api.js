let activeSession = null;
let refreshInFlight = null;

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
  activeSession = await jsonRequest(settings.apiUrl + "/auth/sessions", {
    method: "POST",
    headers: { Authorization: "Bearer " + firebase.idToken },
    body: "{}"
  });
  if (!activeSession?.accessToken || !activeSession?.refreshToken) {
    activeSession = null;
    throw new Error("El servidor no devolvió una sesión válida.");
  }
  return true;
}

async function authenticatedFetch(path, options = {}) {
  if (!activeSession?.accessToken) throw new Error("Inicia sesión para continuar.");
  const settings = config();
  const send = () => fetch(settings.apiUrl + path, {
    ...options,
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      ...(options.headers ?? {}),
      Authorization: "Bearer " + activeSession.accessToken
    },
    cache: "no-store",
    referrerPolicy: "no-referrer"
  });
  let response = await send();
  if (response.status === 401 && activeSession?.refreshToken) {
    if (!refreshInFlight) {
      const refreshToken = activeSession.refreshToken;
      refreshInFlight = jsonRequest(settings.apiUrl + "/auth/sessions/refresh", {
        method: "POST",
        body: JSON.stringify({ refreshToken })
      }).then(refreshed => {
        activeSession = refreshed;
      }).finally(() => {
        refreshInFlight = null;
      });
    }
    await refreshInFlight;
    response = await send();
  }
  return response;
}

async function authorizedJson(path, options = {}) {
  const response = await authenticatedFetch(path, options);
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const message = payload?.message ?? "No se pudo completar la solicitud.";
    throw new Error(Array.isArray(message) ? message.join(", ") : String(message));
  }
  return payload;
}

export async function redeemInvite(token) {
  return authorizedJson("/event-invitations/links/redeem", {
    method: "POST",
    body: JSON.stringify({ token })
  });
}

export async function listEventAlbums(spaceId) {
  return authorizedJson("/spaces/" + encodeURIComponent(spaceId) + "/albums");
}

export async function listAlbumItems(spaceId, albumId, cursor = null) {
  const params = new URLSearchParams({ limit: "30" });
  if (cursor) {
    if (typeof cursor.createdAt !== "string" || typeof cursor.id !== "string") {
      throw new Error("El cursor de paginación no es válido.");
    }
    params.set("cursor", cursor.createdAt);
    params.set("cursorId", cursor.id);
  }
  return authorizedJson(
    "/spaces/" + encodeURIComponent(spaceId) + "/albums/" + encodeURIComponent(albumId) + "/items?" + params.toString()
  );
}

export async function getMediaBlob(assetId) {
  const encodedId = encodeURIComponent(assetId);
  const paths = [
    "/media/assets/" + encodedId + "/variants/preview/content",
    "/media/assets/" + encodedId + "/variants/thumbnail/content",
    "/media/assets/" + encodedId + "/variants/display/content"
  ];
  for (const path of paths) {
    const response = await authenticatedFetch(path);
    if (response.ok) return response.blob();
    if (response.status !== 404) {
      const payload = await response.json().catch(() => null);
      throw new Error(payload?.message ?? "No se pudo cargar una fotografía del álbum.");
    }
  }
  throw new Error("La fotografía todavía no tiene una versión disponible.");
}

export async function closeSession() {
  if (!activeSession?.accessToken) return;
  const settings = config();
  const response = await authenticatedFetch("/auth/sessions/current", { method: "DELETE", keepalive: true });
  if (response.ok || response.status === 401) {
    activeSession = null;
    return;
  }
  throw new Error("No se pudo cerrar la sesión.");
}

export function isConfigured() {
  try { config(); return true; } catch { return false; }
}