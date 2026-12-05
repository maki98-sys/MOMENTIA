export function extractInviteToken(locationLike) {
  const pathMatch = String(locationLike?.pathname ?? "").match(/\\/event-invite\\/([A-Za-z0-9_-]{43})\\/?$/);
  const queryToken = new URLSearchParams(String(locationLike?.search ?? "")).get("token");
  const token = pathMatch?.[1] ?? queryToken;
  return typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
}