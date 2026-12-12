export const DISMISS_KEY = "adored-welcome-dismissed";

const MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

export function isDismissedInCookieString(cookieString: string): boolean {
  return cookieString
    .split(";")
    .some((pair) => pair.trim().startsWith(`${DISMISS_KEY}=1`));
}

export function isWelcomeDismissed(): boolean {
  if (typeof document === "undefined") return false;
  try {
    return isDismissedInCookieString(document.cookie);
  } catch {
    return false;
  }
}

export function dismissWelcome(): void {
  if (typeof document === "undefined") return;
  try {
    document.cookie = `${DISMISS_KEY}=1; path=/; max-age=${MAX_AGE_SECONDS}; SameSite=Lax`;
  } catch {
  }
}
