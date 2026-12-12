import {
  addPhotoToAlbum, closeSession, createAccount, getMediaBlob, isConfigured, listAlbumItems,
  listEventAlbums, redeemInvite, signIn, uploadGuestPhoto
} from "./api.js";
import { extractInviteToken } from "./invite.js";
import { releaseAlbumObjectUrls } from "./album-cleanup.js";

const form = document.querySelector("#auth-form");
const emailInput = document.querySelector("#email");
const passwordInput = document.querySelector("#password");
const submitButton = document.querySelector("#submit-button");
const switchButton = document.querySelector("#switch-mode");
const switchCopy = document.querySelector("#switch-copy");
const statusBox = document.querySelector("#invite-status");
const warningBox = document.querySelector("#config-warning");
const successPanel = document.querySelector("#success-panel");
const successCopy = document.querySelector("#success-copy");
const albumsPanel = document.querySelector("#albums-panel");
const albumsList = document.querySelector("#albums-list");
const closeButton = document.querySelector("#close-session");
let mode = "login";
let busy = false;
let sessionActive = false;

const inviteToken = extractInviteToken(window.location);
if (inviteToken) {
  sessionStorage.setItem("momentia.pending-invite", inviteToken);
  window.history.replaceState(null, "", "/");
}
const pendingToken = sessionStorage.getItem("momentia.pending-invite");

function status(message, kind = "info") {
  statusBox.textContent = message;
  statusBox.className = "notice " + kind;
  statusBox.hidden = !message;
}

function setBusy(value) {
  busy = value;
  submitButton.disabled = value;
  submitButton.textContent = value ? "Procesando…" : (mode === "login" ? "Iniciar sesión y aceptar" : "Crear cuenta");
}

function renderMode() {
  submitButton.textContent = mode === "login" ? "Iniciar sesión y aceptar" : "Crear cuenta";
  passwordInput.autocomplete = mode === "login" ? "current-password" : "new-password";
  switchCopy.textContent = mode === "login" ? "¿Aún no tienes cuenta?" : "¿Ya tienes cuenta?";
  switchButton.textContent = mode === "login" ? "Crear cuenta" : "Iniciar sesión";
}

function clearAlbumView() {
  releaseAlbumObjectUrls(albumsList);
  albumsList.replaceChildren();
}

function makeElement(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value !== undefined) element.textContent = value;
  return element;
}

async function appendAlbumPage(spaceId, albumId, gallery, state, loadButton, feedback) {
  if (state.loading || !state.hasMore) return;
  state.loading = true;
  loadButton.disabled = true;
  loadButton.textContent = "Cargando…";
  feedback.textContent = "";
  try {
    const page = await listAlbumItems(spaceId, albumId, state.cursor);
    const items = Array.isArray(page?.items) ? page.items : [];
    const loaded = await Promise.all(items.map(async item => {
      try {
        const blob = await getMediaBlob(item.media_asset_id);
        return { item, url: URL.createObjectURL(blob) };
      } catch {
        return { item, url: null };
      }
    }));
    if (!sessionActive) {
      for (const entry of loaded) if (entry.url) URL.revokeObjectURL(entry.url);
      return;
    }
    for (const entry of loaded) {
      const figure = makeElement("figure", "album-item");
      if (entry.url) {
        const image = makeElement("img", "album-photo");
        image.src = entry.url;
        image.alt = entry.item.caption || "Fotografía del evento";
        image.loading = "lazy";
        figure.append(image);
      } else {
        figure.append(makeElement("div", "album-photo album-empty", "Vista previa no disponible"));
      }
      if (entry.item.caption) figure.append(makeElement("figcaption", "album-caption", entry.item.caption));
      gallery.append(figure);
    }
    state.cursor = page?.nextCursor ?? null;
    state.hasMore = Boolean(state.cursor);
    loadButton.hidden = !state.hasMore;
    loadButton.textContent = "Cargar más fotografías";
    if (!items.length && state.cursor) throw new Error("El servidor devolvió una página vacía con más resultados.");
  } catch (error) {
    feedback.textContent = error instanceof Error ? error.message : "No se pudieron cargar más fotografías.";
    feedback.className = "album-error";
    loadButton.textContent = "Reintentar";
    loadButton.hidden = false;
  } finally {
    state.loading = false;
    loadButton.disabled = false;
  }
}

async function renderAlbums(spaceId) {
  clearAlbumView();
  albumsList.append(makeElement("p", "album-empty", "Cargando álbumes del evento…"));
  albumsPanel.hidden = false;
  try {
    const albums = await listEventAlbums(spaceId);
    if (!sessionActive) return;
    albumsList.replaceChildren();
    if (!Array.isArray(albums) || albums.length === 0) {
      albumsList.append(makeElement("p", "album-empty", "Este evento todavía no tiene álbumes compartidos contigo."));
      return;
    }
    for (const album of albums) {
      const card = makeElement("section", "album-card");
      card.append(makeElement("h3", "", album.name || "Álbum del evento"));
      if (album.description) card.append(makeElement("p", "album-description", album.description));
      const gallery = makeElement("div", "album-grid");
      const feedback = makeElement("p", "album-error");
      const uploadForm = makeElement("form", "guest-upload-form");
      const fileInput = makeElement("input", "guest-upload-input");
      fileInput.type = "file";
      fileInput.accept = "image/jpeg,image/png,image/webp,image/heic,image/heif";
      fileInput.multiple = true;
      fileInput.setAttribute("aria-label", "Seleccionar fotografías");
      const captionInput = makeElement("input", "guest-upload-caption");
      captionInput.type = "text";
      captionInput.maxLength = 500;
      captionInput.placeholder = "Añade un pie de foto (opcional)";
      captionInput.setAttribute("aria-label", "Pie de foto");
      const uploadButton = makeElement("button", "guest-upload-button", "Compartir fotografías");
      uploadButton.type = "submit";
      const uploadStatus = makeElement("p", "guest-upload-status");
      uploadStatus.setAttribute("aria-live", "polite");
      uploadForm.append(fileInput, captionInput, uploadButton, uploadStatus);
      uploadForm.addEventListener("submit", async event => {
        event.preventDefault();
        const files = Array.from(fileInput.files || []);
        if (!files.length || uploadButton.disabled) return;
        uploadButton.disabled = true;
        fileInput.disabled = true;
        captionInput.disabled = true;
        let sharedCount = 0;
        let failure = null;
        try {
          for (let index = 0; index < files.length; index++) {
            const file = files[index];
            uploadStatus.textContent = `Fotografía ${index + 1} de ${files.length}: preparando…`;
            try {
              const assetId = await uploadGuestPhoto(file, message => {
                uploadStatus.textContent = `Fotografía ${index + 1} de ${files.length}: ${message}`;
              });
              await addPhotoToAlbum(spaceId, album.id, assetId, captionInput.value);
              sharedCount++;
              uploadStatus.textContent = `Compartidas ${sharedCount} de ${files.length} fotografías…`;
            } catch (error) {
              failure = error instanceof Error ? error.message : "No se pudo compartir esta fotografía.";
              break;
            }
          }
          if (!failure) {
            uploadStatus.textContent = `Se compartieron ${sharedCount} fotografías correctamente.`;
            fileInput.value = "";
          } else if (sharedCount > 0) {
            uploadStatus.textContent = `Se compartieron ${sharedCount} de ${files.length} fotografías. La siguiente falló: ${failure} Puedes volver a seleccionar solo las que faltan.`;
          } else {
            uploadStatus.textContent = failure;
          }
        } finally {
          if (sharedCount > 0) {
            releaseAlbumObjectUrls(gallery);
            gallery.replaceChildren();
            state.cursor = null;
            state.hasMore = true;
            await appendAlbumPage(spaceId, album.id, gallery, state, loadButton, feedback);
          }
          uploadButton.disabled = false;
          fileInput.disabled = false;
          captionInput.disabled = false;
        }
      });
      const loadButton = makeElement("button", "album-load-more", "Cargar más fotografías");
      loadButton.type = "button";
      loadButton.hidden = true;
      const state = { cursor: null, hasMore: true, loading: false };
      loadButton.addEventListener("click", () =>
        appendAlbumPage(spaceId, album.id, gallery, state, loadButton, feedback)
      );
      card.append(uploadForm, gallery, feedback, loadButton);
      albumsList.append(card);
      await appendAlbumPage(spaceId, album.id, gallery, state, loadButton, feedback);
      if (!gallery.childElementCount) {
        gallery.append(makeElement("p", "album-empty", "Aún no hay fotografías en este álbum."));
      }
    }
  } catch (error) {
    if (!sessionActive) return;
    albumsList.replaceChildren(makeElement("p", "album-error", error instanceof Error ? error.message : "No se pudieron cargar los álbumes."));
  }
}

switchButton.addEventListener("click", () => {
  if (busy) return;
  mode = mode === "login" ? "signup" : "login";
  status("");
  renderMode();
});

form.addEventListener("submit", async event => {
  event.preventDefault();
  if (busy) return;
  const email = emailInput.value.trim().toLowerCase();
  const password = passwordInput.value;
  if (!pendingToken || !/^[A-Za-z0-9_-]{43}$/.test(pendingToken)) {
    status("El enlace de invitación no es válido. Abre nuevamente el enlace que te compartieron.", "warning");
    return;
  }
  if (!email || !email.includes("@") || password.length < 8) {
    status("Escribe un correo válido y una contraseña de al menos 8 caracteres.", "warning");
    return;
  }
  setBusy(true);
  try {
    if (mode === "signup") {
      await createAccount(email, password);
      status("Cuenta creada. Verifica tu correo desde el mensaje que te enviamos y luego inicia sesión aquí.", "info");
      mode = "login";
      renderMode();
      return;
    }
    await signIn(email, password);
    sessionActive = true;
    const result = await redeemInvite(pendingToken);
    sessionStorage.removeItem("momentia.pending-invite");
    form.hidden = true;
    document.querySelector(".switch-row").hidden = true;
    successPanel.hidden = false;
    successCopy.textContent = result.role === "guest"
      ? "Ya tienes acceso de invitado al evento. Puedes ver los álbumes compartidos contigo."
      : "Tu invitación fue aceptada y tu membresía está activa.";
    status("");
    await renderAlbums(result.spaceId);
  } catch (error) {
    status(error instanceof Error ? error.message : "No se pudo aceptar la invitación.", "warning");
    if (sessionActive) {
      await closeSession().catch(() => undefined);
      sessionActive = false;
    }
  } finally {
    setBusy(false);
  }
});

closeButton.addEventListener("click", async () => {
  if (!sessionActive) return;
  closeButton.disabled = true;
  try {
    await closeSession();
    sessionActive = false;
    albumsPanel.hidden = true;
    clearAlbumView();
    status("Sesión cerrada. Para volver a entrar, inicia nuevamente desde Momentia.", "info");
  } catch {
    status("No se pudo cerrar la sesión. Inténtalo de nuevo.", "warning");
  } finally {
    closeButton.disabled = false;
  }
});

if (!pendingToken) status("No encontramos un código de invitación en este enlace. Abre el enlace completo que te compartieron.", "warning");
if (!isConfigured()) warningBox.hidden = false;
renderMode();

window.addEventListener("pagehide", () => {
  if (sessionActive) {
    sessionActive = false;
    void closeSession().catch(() => undefined);
  }
  clearAlbumView();
});

if ("serviceWorker" in navigator && window.isSecureContext) {
  window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => undefined));
}