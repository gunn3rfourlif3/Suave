import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { bootE2eApp, claims, E2eApp } from './support/e2e-app';

/**
 * Smoke test of every endpoint in the platform core copied from Locare, over
 * HTTP, with the API running as suave_app.
 *
 * Its job is the class of bug a typecheck cannot see: a controller calling a
 * SQL function the migration never created, a function returning snake_case
 * where the caller reads camelCase, a table the app role was never granted,
 * a role name that no longer exists. Each of those is a runtime 500 or an
 * empty result, never a compile error.
 */
const run = process.env.DB_AVAILABLE === '1' ? describe : describe.skip;

run('platform core smoke (database)', () => {
  let e: E2eApp;
  let owner: DataSource;
  let vendorId: string;
  let slug: string;
  let ownerEmail: string;
  let adminEmail: string;
  let ownerToken: string;
  let adminToken: string;
  const suffix = Math.random().toString(36).slice(2, 10);
  const domain = `smoke-${suffix}.co.za`;

  beforeAll(async () => {
    owner = new DataSource({ type: 'postgres', url: process.env.DATABASE_URL });
    await owner.initialize();
    slug = `smoke-${suffix}`;
    ownerEmail = `owner-${suffix}@smoke.test`;
    adminEmail = `admin-${suffix}@smoke.test`;
    // The bootstrap path: admin rights from the environment on a fresh database.
    process.env.PLATFORM_ADMIN_EMAILS = adminEmail;
    [{ id: vendorId }] = await owner.query(`INSERT INTO vendors (name, slug) VALUES ($1, $2) RETURNING id`, [
      `Smoke ${suffix}`,
      slug,
    ]);
    const [{ id: userId }] = await owner.query(`INSERT INTO users (name, email) VALUES ('Smoke Owner', $1) RETURNING id`, [
      ownerEmail,
    ]);
    await owner.query(`INSERT INTO memberships (vendor_id, user_id, role) VALUES ($1, $2, 'vendor_owner')`, [
      vendorId,
      userId,
    ]);
    e = await bootE2eApp();
    ownerToken = await e.signIn(ownerEmail);
    adminToken = await e.signIn(adminEmail);
  }, 60_000);

  afterAll(async () => {
    await e?.close();
    if (owner?.isInitialized) {
      await owner.query(`DELETE FROM impersonation_events WHERE vendor_id = $1`, [vendorId]);
      await owner.query(`DELETE FROM api_keys WHERE vendor_id = $1`, [vendorId]);
      await owner.query(`DELETE FROM memberships WHERE vendor_id = $1`, [vendorId]);
      await owner.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [[ownerEmail, adminEmail]]);
      await owner.query(`DELETE FROM users WHERE email = ANY($1)`, [[ownerEmail, adminEmail]]);
      await owner.query(`DELETE FROM vendors WHERE id = $1`, [vendorId]);
      await owner.destroy();
    }
  });

  describe('public', () => {
    it('health and identity health answer', async () => {
      expect((await e.call('GET', '/health')).status).toBe(200);
      expect((await e.call('GET', '/identity/health')).status).toBe(200);
    });

    it('branding resolves by slug, over the Suave default theme', async () => {
      const res = await e.call('GET', `/branding/${slug}`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ name: `Smoke ${suffix}`, slug, colors: { brand: '#1F2A24' } });
      expect((await e.call('GET', `/branding/no-such-${suffix}`)).status).toBe(404);
    });

    it('the TLS allowlist knows the slug host and nothing else', async () => {
      expect((await e.call('GET', `/public/tls-check?domain=app.${slug}.suave.test`)).status).toBe(200);
      expect((await e.call('GET', `/public/tls-check?domain=app.nobody-${suffix}.suave.test`)).status).toBe(404);
    });

    it('protected routes refuse an anonymous caller', async () => {
      for (const p of ['/me/profile', '/settings/branding', '/api-keys', '/admin/agencies', '/admin/operators', '/guests', '/today',
        '/housekeeping/board', '/housekeeping/staff', '/maintenance/tickets']) {
        expect([p, (await e.call('GET', p)).status]).toEqual([p, 401]);
      }
      // Card payments: the desk's routes need a session; the guest's page and
      // the gateway's webhook do not, and refuse what they cannot verify.
      const nobody = '00000000-0000-4000-8000-000000000000';
      expect((await e.call('GET', `/reservations/${nobody}/payments`)).status).toBe(401);
      expect((await e.call('POST', `/payments/${nobody}/refund`, { amountCents: 1, reason: 'x' })).status).toBe(401);
      expect((await e.call('GET', '/pay/this-token-does-not-exist-anywhere-at-all-0000')).status).toBe(404);
      // 503 when the webhook secret is not configured at all: refused either way.
      expect([401, 503]).toContain((await e.call('POST', '/webhooks/payments/dev', '{}')).status);
      // Checkout and its papers: no session, no invoice, no receipt.
      for (const [m, path] of [['GET', `/reservations/${nobody}/checkout`], ['POST', `/reservations/${nobody}/checkout`],
        ['GET', `/reservations/${nobody}/invoices`], ['GET', `/invoices/${nobody}`], ['POST', `/invoices/${nobody}/email`],
        ['GET', `/folio-postings/${nobody}/receipt`], ['POST', `/reservations/${nobody}/folio/settle`]]) {
        expect([path, (await e.call(m, path, m === 'POST' ? {} : undefined)).status]).toEqual([path, 401]);
      }
      // Guest messaging: the inbox needs a session; the reply webhooks need a signature.
      for (const [m, path] of [['GET', `/message-templates?propertyId=${nobody}`], ['POST', '/message-templates'],
        ['GET', `/conversations?propertyId=${nobody}`], ['POST', '/conversations'], ['GET', `/conversations/${nobody}`],
        ['POST', `/conversations/${nobody}/messages`], ['POST', `/conversations/${nobody}/notes`], ['GET', `/reservations/${nobody}/messages`]]) {
        expect([path, (await e.call(m, path, m === 'POST' ? {} : undefined)).status]).toEqual([path, 401]);
      }
      for (const ch of ['email', 'sms', 'whatsapp']) {
        expect([401, 503]).toContain((await e.call('POST', `/webhooks/messages/${ch}`, '{}')).status);
      }
      expect([403, 503]).toContain((await e.call('GET', '/webhooks/messages/whatsapp?hub.mode=subscribe&hub.verify_token=guess&hub.challenge=1')).status);
      // The booking site: its settings need a session; the public site answers 404 for a host nobody claims.
      for (const [m, path] of [['GET', `/properties/${nobody}/booking-site`], ['PUT', `/properties/${nobody}/booking-site`]]) {
        expect([path, (await e.call(m, path, m === 'PUT' ? {} : undefined)).status]).toEqual([path, 401]);
      }
      expect((await e.call('GET', '/public/booking/site?site=nobody-claims-this.example')).status).toBe(404);
      expect((await e.call('GET', '/public/booking/site?site=Bad%20Key')).status).toBe(400);
      // Calendar sync and reports need a session; an export calendar nobody holds the token for is 404.
      for (const [m, path] of [['GET', `/ical?propertyId=${nobody}`], ['POST', '/ical/feeds'], ['PATCH', `/ical/feeds/${nobody}`],
        ['POST', `/ical/feeds/${nobody}/sync`], ['POST', `/ical/events/${nobody}/dismiss`], ['POST', `/ical/rooms/${nobody}/rotate`],
        ['GET', `/reports/performance?propertyId=${nobody}&from=2026-12-01&to=2026-12-02`],
        ['GET', `/reports/pace?propertyId=${nobody}&from=2026-12-01&to=2026-12-02`]]) {
        expect([path, (await e.call(m, path, m === 'GET' ? undefined : {})).status]).toEqual([path, 401]);
      }
      expect((await e.call('GET', `/public/ical/${'0'.repeat(48)}/all.ics`)).status).toBe(404);
      expect((await e.call('GET', '/public/ical/short/all.ics')).status).toBe(404);
    });
  });

  describe('property owner', () => {
    it('signs in to the right property', () => {
      expect(claims(ownerToken)).toMatchObject({ vendorId, roles: ['vendor_owner'] });
    });

    it('reads and updates branding settings through RLS', async () => {
      expect((await e.call('GET', '/settings/branding', undefined, ownerToken)).status).toBe(200);
      const put = await e.call('PUT', '/settings/branding', { tagline: 'Smoke and mirrors' }, ownerToken);
      expect(put.status).toBe(200);
      expect(put.body.tagline).toBe('Smoke and mirrors');
      expect((await e.call('GET', `/branding/${slug}`)).body.tagline).toBe('Smoke and mirrors');
    });

    it('issues an API key that authenticates as this property, until revoked', async () => {
      const made = await e.call('POST', '/api-keys', { name: 'smoke' }, ownerToken);
      expect(made.status).toBe(201);
      expect(made.body.apiKey).toMatch(/^suave_/);
      const who = await e.call('GET', '/v1/whoami', undefined, undefined, { 'x-api-key': made.body.apiKey });
      expect(who).toEqual({ status: 200, body: { vendorId } });
      const list = await e.call('GET', '/api-keys', undefined, ownerToken);
      expect(list.body.map((k: any) => k.id)).toContain(made.body.id);
      expect(JSON.stringify(list.body)).not.toContain('keyHash');
      expect((await e.call('POST', `/api-keys/${made.body.id}/revoke`, {}, ownerToken)).status).toBe(201);
      expect((await e.call('GET', '/v1/whoami', undefined, undefined, { 'x-api-key': made.body.apiKey })).status).toBe(401);
    });

    it('is refused the platform console', async () => {
      expect((await e.call('GET', '/admin/agencies', undefined, ownerToken)).status).toBe(403);
    });
  });

  describe('platform admin', () => {
    it('signs in with no property context', () => {
      expect(claims(adminToken)).toMatchObject({ vendorId: null, roles: ['platform_admin'] });
    });

    it('lists properties with camelCase ids', async () => {
      const res = await e.call('GET', '/admin/agencies', undefined, adminToken);
      expect(res.status).toBe(200);
      expect(res.body).toContainEqual(expect.objectContaining({ vendorId, slug }));
    });

    it('sets a custom domain, which the TLS allowlist then serves', async () => {
      const put = await e.call('PUT', `/admin/agencies/${vendorId}/domain`, { domain: `https://app.${domain}/` }, adminToken);
      expect(put.status).toBe(200);
      const got = await e.call('GET', `/admin/agencies/${vendorId}/domain`, undefined, adminToken);
      expect(got.body).toMatchObject({ vendorId, customDomain: domain });
      expect(got.body.hosts).toEqual([domain, `www.${domain}`, `app.${domain}`, `api.${domain}`, `book.${domain}`]);
      expect((await e.call('GET', `/public/tls-check?domain=book.${domain}`)).status).toBe(200);
    });

    it('sees operators, and what granting the owner would take away', async () => {
      const list = await e.call('GET', '/admin/operators', undefined, adminToken);
      expect(list.status).toBe(200);
      expect(list.body.bootstrap).toContain(adminEmail);
      const check = await e.call('GET', `/admin/operators/check?email=${encodeURIComponent(ownerEmail)}`, undefined, adminToken);
      expect(check.body.conflicts).toEqual([{ kind: 'property', label: `Smoke ${suffix}`, role: 'vendor_owner' }]);
    });

    it('impersonates a property as manager, audited, and returns', async () => {
      const imp = await e.call('POST', '/admin/impersonate', { vendorId, reason: 'smoke test' }, adminToken);
      expect(imp.status).toBe(201);
      const c = claims(imp.body.accessToken);
      expect(c).toMatchObject({ vendorId, roles: ['manager'], act: expect.objectContaining({ agency: `Smoke ${suffix}` }) });
      expect((await e.call('GET', '/settings/branding', undefined, imp.body.accessToken)).status).toBe(200);
      const back = await e.call('POST', '/auth/impersonate/stop', {}, imp.body.accessToken);
      expect(back.status).toBe(201);
      expect(claims(back.body.accessToken)).toMatchObject({ vendorId: null, roles: ['platform_admin'] });
      const events = await e.call('GET', '/admin/impersonation-events', undefined, back.body.accessToken);
      const ev = events.body.find((x: any) => x.reason === 'smoke test');
      expect(ev).toMatchObject({ agency: `Smoke ${suffix}`, endedAt: expect.any(String) });
    });
  });
});
