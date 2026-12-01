/**
 * The API's public address with its /api prefix, from PUBLIC_API_BASE.
 *
 * Every route sits under /api (main.ts), but PUBLIC_API_BASE is written both
 * ways: Suave's .env.example leaves /api off, Locare's production env puts it
 * on. Links built by plain concatenation were right in one and 404 in the
 * other (media links were), so they are built here.
 */
export function publicApiUrl(path: string, env: Record<string, string | undefined> = process.env): string {
  const base = (env.PUBLIC_API_BASE ?? 'http://localhost:3100').trim().replace(/\/+$/, '');
  const api = base.endsWith('/api') ? base : `${base}/api`;
  return `${api}/${path.replace(/^\/+/, '')}`;
}
