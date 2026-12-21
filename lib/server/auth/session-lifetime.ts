const STANDARD_SESSION_SECONDS = 12 * 60 * 60;
const REMEMBERED_SESSION_SECONDS = 30 * 24 * 60 * 60;

export function sessionLifetimeSeconds(rememberMe: boolean): number {
  return rememberMe ? REMEMBERED_SESSION_SECONDS : STANDARD_SESSION_SECONDS;
}
