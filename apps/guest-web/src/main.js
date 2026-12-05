import {
  closeSession, createAccount, getMediaBlob, isConfigured, listAlbumItems,
  listEventAlbums, redeemInvite, signIn
} from "./api.js";
import { extractInviteToken } from "./invite.js";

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

function makeElement(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value !== undefined) element.textContent = value;
  return element;
}

async function renderAlbums(spaceId) {
  albumsList.replaceChildren(makeElement("p", "album-empty", "Cargando álbumes del evento…"));
  albumsPanel.hidden = false;
  try {
    const albums = await listEventAlbums(spaceId);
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
      card.append(gallery);
      albumsList.append(card);
      try {
        const page = await listAlbumItems(spaceId, album.id);
        const items = Array.isArray(page?.items) ? page.items : [];
        if (!items.length) {
          gallery.replaceWith(makeElement("p", "album-empty", "Aún no hay fotografías en este álbum."));
          continue;
        }
        const visibleItems = items.slice(0, 30);
        const loaded = await Promise.all(visibleItems.map(async item => {
          try {
            const blob = await getMediaBlob(item.media_asset_id);
            return { item, url: URL.createObjectURL(blob) };
          } catch {
            return { item, url: null };
          }
        }));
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
        if (page.nextCursor) card.append(makeElement("p", "album-description", "Mostrando las primeras 30 fotografías. La carga de más páginas se habilitará próximamente."));
      } catch (error) {
        gallery.replaceWith(makeElement("p", "album-error", error instanceof Error ? error.message : "No se pudo abrir este álbum."));
      }
    }
  } catch (error) {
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
});

if ("serviceWorker" in navigator && window.isSecureContext) {
  window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => undefined));
}