/** Claims embedded in the access token. */
export interface JwtPayload {
  sub: string;              // userId
  vendorId: string | null;  // active vendor context
  roles: string[];          // roles within that vendor, or 'platform_admin'
  jti?: string;             // session id — checked against the Redis registry for revocation
  /** Present only during platform-admin impersonation of a property. */
  act?: { id: string; email: string; ev: string; agency: string };
}
