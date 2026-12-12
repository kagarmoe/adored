const SESSIONLESS_POST_ROUTES: RegExp[] = [
  /^\/api\/collections\/[^/]+\/pool\/upload$/,
];

export function isRequestAuthorized(pathname: string, hasToken: boolean): boolean {
  if (SESSIONLESS_POST_ROUTES.some((re) => re.test(pathname))) {
    return true;
  }
  return hasToken;
}
