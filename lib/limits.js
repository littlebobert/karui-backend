/// How much this deployment gives away, from its environment. Days are UTC days.
export function limits(env) {
  const number = (value, fallback) => (Number(value) > 0 ? Math.floor(Number(value)) : fallback);
  return {
    /// Sorts a day for one install: an iPhone and the Mac that shares its token.
    perInstall: number(env.DAILY_LIMIT_PER_INSTALL, 300),
    /// Sorts a day for everyone together.
    total: number(env.DAILY_LIMIT_TOTAL, 20_000),
    /// Installs that may register at all.
    maxInstalls: number(env.MAX_INSTALLS, 1_000),
  };
}

export function json(status, body) {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
}
