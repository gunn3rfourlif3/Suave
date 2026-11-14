import { AuthService } from '@modules/auth/auth.service';

/**
 * Regression (ported from PMS0.3): /auth/refresh must re-mint the FULL
 * identity, not just roles. An impersonation token that loses its act claim
 * silently exits impersonation and drops the audit trail with it.
 */
function makeAuth() {
  const jwt: any = { signAsync: jest.fn(async () => 'signed.jwt.token') };
  const sessions: any = { touch: jest.fn(), create: jest.fn() };
  // Only jwt and sessions are exercised by refresh(); the rest are unused stubs.
  const svc = new AuthService({} as any, {} as any, jwt, {} as any, sessions, {} as any);
  return { svc, jwt, sessions };
}
const signedPayload = (jwt: any) => (jwt.signAsync as jest.Mock).mock.calls[0][0];

describe('AuthService.refresh preserves identity', () => {
  it('carries the impersonation act claim through a refresh', async () => {
    const { svc, jwt } = makeAuth();
    const act = { id: 'a1', email: 'admin@suave.test', ev: 'ev1', agency: 'Kloof House' };
    await svc.refresh({ userId: 'admin', vendorId: 'v1', roles: ['manager'], act, jti: 'j2' });
    const p = signedPayload(jwt);
    expect(p.act).toEqual(act);
    expect(p.vendorId).toBe('v1');
    expect(p.roles).toEqual(['manager']);
  });

  it('keeps vendor, roles and session id for a plain staff session, with no act', async () => {
    const { svc, jwt } = makeAuth();
    await svc.refresh({ userId: 'u', vendorId: 'v', roles: ['vendor_owner'], jti: 'j3' });
    const p = signedPayload(jwt);
    expect(p).toMatchObject({ sub: 'u', vendorId: 'v', roles: ['vendor_owner'], jti: 'j3' });
    expect(p.act).toBeUndefined();
    // Suave has no partner context; Locare's claim must not reappear.
    expect(p).not.toHaveProperty('partnerId');
  });

  it('slides the existing session TTL rather than creating a new one', async () => {
    const { svc, sessions } = makeAuth();
    await svc.refresh({ userId: 'u', vendorId: null, roles: [], jti: 'j4' });
    expect(sessions.touch).toHaveBeenCalledWith('j4', expect.any(Number));
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it('upgrades a legacy token without a jti to a registered session', async () => {
    const { svc, jwt, sessions } = makeAuth();
    await svc.refresh({ userId: 'u', vendorId: 'v', roles: ['front_desk'] });
    expect(sessions.create).toHaveBeenCalledWith(expect.any(String), 'u', expect.any(Number));
    expect(signedPayload(jwt).jti).toEqual(expect.any(String));
  });
});
