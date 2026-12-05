import { closeSession, createAccount, isConfigured, redeemInvite, signIn } from "./api.js";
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
let mode = "login";
let busy = false;
let accessToken = null;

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
    accessToken = await signIn(email, password);
    const result = await redeemInvite(accessToken, pendingToken);
    sessionStorage.removeItem("momentia.pending-invite");
    form.hidden = true;
    document.querySelector(".switch-row").hidden = true;
    successPanel.hidden = false;
    successCopy.textContent = result.role === "guest"
      ? "Ya tienes acceso de invitado al evento. Tu acceso está limitado a los permisos de invitado."
      : "Tu invitación fue aceptada y tu membresía está activa.";
    status("");
  } catch (error) {
    status(error instanceof Error ? error.message : "No se pudo aceptar la invitación.", "warning");
  } finally {
    if (accessToken) await closeSession(accessToken).catch(() => undefined);
    accessToken = null;
    setBusy(false);
  }
});

if (!pendingToken) status("No encontramos un código de invitación en este enlace. Abre el enlace completo que te compartieron.", "warning");
if (!isConfigured()) warningBox.hidden = false;
renderMode();

if ("serviceWorker" in navigator && window.isSecureContext) {
  window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => undefined));
}