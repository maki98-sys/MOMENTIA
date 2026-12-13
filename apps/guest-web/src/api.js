import { sha256File } from "./sha256.js";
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

const UPLOAD_PART_BYTES = 8 * 1024 * 1024;

export function validateRecoveredUploadMetadata(upload, expected) {
  if (!upload || Number(upload.size_bytes) !== expected.sizeBytes ||
      String(upload.checksum_sha256 ?? "").toLowerCase() !== expected.checksumSha256.toLowerCase()) {
    throw new Error("La carga recuperada no coincide con la fotografía seleccionada.");
  }
  return upload;
}

export function validateReceivedUploadParts(parts, partCount) {
  if (!Number.isSafeInteger(partCount) || partCount < 1 || !Array.isArray(parts)) {
    throw new Error("El servidor devolvió una lista de fragmentos inválida.");
  }
  const received = new Map();
  for (const part of parts) {
    const partNumber = Number(part?.partNumber);
    const sizeBytes = Number(part?.sizeBytes);
    const checksumSha256 = String(part?.checksumSha256 ?? "");
    if (!Number.isSafeInteger(partNumber) || partNumber < 0 || partNumber >= partCount) {
      throw new Error("El servidor devolvió un fragmento fuera del rango esperado.");
    }
    if (received.has(partNumber)) {
      throw new Error("El servidor devolvió un fragmento duplicado.");
    }
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1 || !/^[0-9a-f]{64}$/i.test(checksumSha256)) {
      throw new Error("El servidor devolvió metadatos inválidos para un fragmento.");
    }
    received.set(partNumber, { partNumber, sizeBytes, checksumSha256 });
  }
  return received;
}

export function isRecoverableUploadCandidate(upload) {
  const recoverableStates = ["created", "uploading", "uploaded", "processing", "completed"];
  const terminalAssetStates = ["deleted", "rejected", "failed"];
  return recoverableStates.includes(upload?.state) &&
    !terminalAssetStates.includes(upload?.asset_status) &&
    upload?.moderation_scan_status !== "rejected";
}

export function assertUploadNotRejected(upload) {
  if (upload?.asset_status === "rejected" || upload?.asset_status === "deleted" || upload?.moderation_scan_status === "rejected") {
    throw new Error("La fotografía no superó la revisión de seguridad de Momentia.");
  }
  return upload;
}

async function waitForUploadReady(uploadId, initialStatus = null) {
  let current = initialStatus;
  for (let attempt = 0; attempt < 40; attempt++) {
    if (!current) {
      current = await authorizedJson("/media/uploads/" + encodeURIComponent(uploadId));
    }
    assertUploadNotRejected(current);
    if (current.asset_status === "ready" &&
        ["completed", "processing", "uploaded"].includes(current.state)) {
      if (!current.media_asset_id) throw new Error("El servidor no devolvió el archivo multimedia procesado.");
      return current.media_asset_id;
    }
    if (["failed", "cancelled"].includes(current.state) ||
        ["rejected", "deleted", "failed"].includes(current.asset_status)) {
      throw new Error("La fotografía no superó el procesamiento de Momentia.");
    }
    current = null;
    if (attempt < 39) await new Promise(resolve => setTimeout(resolve, 3000));
  }
  throw new Error("La fotografía sigue procesándose. Vuelve a intentarlo en unos momentos.");
}

async function uploadPartWithRetry(uploadId, partNumber, bytes, checksum) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    let retryable = false;
    try {
      const response = await authenticatedFetch(
        "/media/uploads/" + encodeURIComponent(uploadId) + "/parts/" + partNumber,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/octet-stream",
            "X-Part-SHA256": checksum
          },
          body: bytes
        }
      );
      if (response.ok) return await response.json().catch(() => ({}));
      const payload = await response.json().catch(() => null);
      const message = payload?.message ?? "No se pudo subir una parte de la fotografía.";
      lastError = new Error(Array.isArray(message) ? message.join(", ") : String(message));
      retryable = [408, 425, 429, 500, 502, 503, 504].includes(response.status);
      if (!retryable) throw lastError;
    } catch (error) {
      if (error === lastError && retryable) {
        // The server returned a transient HTTP status; retry the same part.
      } else if (error?.name === "TypeError") {
        lastError = error;
        retryable = true;
      } else {
        throw error;
      }
    }
    if (!retryable) throw lastError ?? new Error("No se pudo subir una parte de la fotografía.");
    if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 500 * (2 ** attempt)));
  }
  throw lastError ?? new Error("No se pudo completar la carga de una parte.");
}

export async function uploadGuestPhoto(file, onProgress = () => {}) {
  if (!(file instanceof File) || !["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"].includes(file.type)) {
    throw new Error("Selecciona una fotografía JPEG, PNG, WebP o HEIC.");
  }
  if (file.size < 1 || file.size > 200 * 1024 * 1024) {
    throw new Error("La fotografía debe pesar menos de 200 MB.");
  }
  if (!globalThis.crypto?.subtle || !globalThis.crypto?.randomUUID) {
    throw new Error("Este navegador necesita una conexión segura para subir fotografías.");
  }

  onProgress("Verificando fotografía…");
  const checksumSha256 = await sha256File(file, UPLOAD_PART_BYTES, (processed, total) => {
    onProgress("Verificando fotografía: " + Math.round((processed / total) * 100) + "%…");
  });

  // Reuse an owned incomplete upload when the selected file matches exactly.
  const recentUploads = await authorizedJson("/media/uploads?limit=100");
  const contentMatches = (Array.isArray(recentUploads) ? recentUploads : []).filter(upload =>
    isRecoverableUploadCandidate(upload) &&
    Number(upload.size_bytes) === file.size &&
    String(upload.checksum_sha256 ?? "").toLowerCase() === checksumSha256
  );
  // Prefer the original filename, but recover the same bytes even if the device renamed the file.
  const matching = contentMatches.find(upload => upload.original_filename === file.name) ?? contentMatches[0];

  let upload;
  let receivedParts = new Map();
  if (matching?.id) {
    const recovered = await authorizedJson("/media/uploads/" + encodeURIComponent(matching.id));
    if (isRecoverableUploadCandidate(recovered)) {
      validateRecoveredUploadMetadata(recovered, {
        sizeBytes: file.size,
        checksumSha256
      });
      if (["uploaded", "processing", "completed"].includes(recovered.state)) {
        onProgress("La fotografía ya fue recibida; verificando su procesamiento…");
        return waitForUploadReady(recovered.id, recovered);
      }
      if (!["created", "uploading"].includes(recovered.state)) {
        throw new Error("El servidor no permite reanudar esta carga en su estado actual.");
      }
      upload = recovered;
      const partCount = Math.ceil(file.size / UPLOAD_PART_BYTES);
      receivedParts = validateReceivedUploadParts(recovered.received_parts ?? [], partCount);
      onProgress("Continuando una carga anterior…");
    }
  }
  // The upload may have become terminal after the history query. Start a fresh upload.
  if (!upload) {
    const idempotencyKey = crypto.randomUUID();
    upload = await authorizedJson("/media/uploads", {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey },
      body: JSON.stringify({
        fileName: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
        checksumSha256
      })
    });
  }
  if (!upload?.id || !upload?.media_asset_id) throw new Error("El servidor no creó una carga válida.");

  const partCount = Math.ceil(file.size / UPLOAD_PART_BYTES);
  for (let partNumber = 0; partNumber < partCount; partNumber++) {
    const start = partNumber * UPLOAD_PART_BYTES;
    const part = await file.slice(start, Math.min(start + UPLOAD_PART_BYTES, file.size)).arrayBuffer();
    const partDigest = await crypto.subtle.digest("SHA-256", part);
    const partChecksum = Array.from(new Uint8Array(partDigest), value => value.toString(16).padStart(2, "0")).join("");
    const savedPart = receivedParts.get(partNumber);
    if (savedPart && Number(savedPart.sizeBytes) === part.byteLength &&
        String(savedPart.checksumSha256).toLowerCase() === partChecksum) {
      onProgress("Parte " + (partNumber + 1) + " de " + partCount + " ya estaba guardada.");
      continue;
    }
    onProgress("Subiendo parte " + (partNumber + 1) + " de " + partCount + "…");
    await uploadPartWithRetry(upload.id, partNumber, part, partChecksum);
    onProgress("Fotografía enviada: " + Math.round(((partNumber + 1) / partCount) * 100) + "%");
  }

  onProgress("Uniendo y verificando fotografía…");
  await authorizedJson("/media/uploads/" + encodeURIComponent(upload.id) + "/complete", {
    method: "POST",
    body: "{}"
  });
  onProgress("Procesando y verificando fotografía…");
  return waitForUploadReady(upload.id);
}

export async function addPhotoToAlbum(spaceId, albumId, mediaAssetId, caption = "") {
  return authorizedJson(
    "/spaces/" + encodeURIComponent(spaceId) + "/albums/" + encodeURIComponent(albumId) + "/items",
    { method: "POST", body: JSON.stringify({ mediaAssetId, caption: caption.trim() || null }) }
  );
}
