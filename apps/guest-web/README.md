# Momentia Guest Web

Browser-based event invitation acceptance. This is a lightweight PWA and does not require installing the Momentia mobile app.

## Current scope

- Accepts a Momentia event invite URL at `/event-invite/<43-character-token>` or `/?token=<token>`.
- Lets invitees create an account or sign in with Firebase email/password.
- Requires email verification before continuing.
- Exchanges the Firebase ID token for a short-lived MOMENTIA access token.
- Redeems the invitation through the existing authenticated API and preserves the invitation's configured role.
- Keeps the MOMENTIA access and rotating refresh tokens in memory only while viewing albums; they are never written to localStorage or sessionStorage. The user can explicitly close the session, and the page also attempts to revoke it when closing.
- Caches only the static app shell. Invite tokens are held temporarily in sessionStorage and are removed from the address bar; API requests and invite-bearing navigation responses are never cached.

After accepting, the page lists albums visible to the authenticated membership and shows album items in pages of up to 30 using the existing membership-checked media endpoints. Guests can load subsequent pages without reloading the album; cursor pagination follows the API's stable timestamp-and-ID ordering. The browser experience is read-only: it does not upload, delete, caption or modify photos. Guest permissions remain enforced by the API; albums marked for admins are not exposed to guest members.

## Runtime configuration

Edit `config.js` at deployment time:

- `apiUrl`: full API base URL including `/api/v1`, for example `https://api.example.com/api/v1`.
- `firebaseApiKey`: Firebase Web API key for the same Firebase project used by the Momentia API.

The Firebase Web API key is public browser configuration, not a server secret. Restrict it to the deployed web origin in Google Cloud. Never put server secrets in this file.

Set `EXPO_PUBLIC_GUEST_WEB_URL` to the deployed PWA origin when building the mobile app; event QR codes and shared invite links will then open this browser flow. If it is unset, the app keeps using the `momentia://` deep link.

The API deployment must include the PWA origin in `CORS_ORIGINS`. Firebase email/password authentication and email verification must be enabled in the Firebase project. Existing API configuration and production credentials are still required before deployment.

## Hosting

Serve this directory over HTTPS. The included `_redirects` file rewrites `/event-invite/*` to `index.html` for static hosts that support Netlify-style redirects. The `_headers` file disables caching for invite URLs and sets basic browser security headers on compatible hosts. Configure an equivalent SPA fallback if using another host. Keep the hosting provider's security headers enabled; use a restrictive Content-Security-Policy that permits only the deployed API origin and Firebase Identity Toolkit endpoints.

## Local checks

```sh
npm test
npm run check
```

No runtime npm dependencies are required. The CI workflow runs the same checks on changes to this directory.
