import { parseHost } from '../src/modules/hosts/host-name';

// Fixed before import: brand-shared reads these once at module load.
process.env.NEXT_PUBLIC_PLATFORM_DOMAIN = 'suave.test';
process.env.NEXT_PUBLIC_VENDOR_SLUG = 'kloof-house';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { brandKeyFromHost, isPlatformHostFor } = require('../web/lib/brand-shared');

describe('web brandKeyFromHost', () => {
  it.each([
    ['localhost:3101', 'kloof-house'],
    ['127.0.0.1', 'kloof-house'],
    ['', 'kloof-house'],
    ['suave.test', 'suave.test'],
    ['app.suave.test', 'suave.test'],
    ['www.suave.test', 'suave.test'],
    ['kloof-house.suave.test', 'kloof-house'],
    ['app.kloof-house.suave.test', 'kloof-house'],
    ['book.kloof-house.suave.test:443', 'kloof-house'],
    ['a.b.suave.test', 'suave.test'],
    ['app.kloofhouse.co.za', 'kloofhouse.co.za'],
    ['kloofhouse.co.za', 'kloofhouse.co.za'],
    ['BOOK.KloofHouse.co.za.', 'kloofhouse.co.za'],
    ['app.co.za', 'app.co.za'],
  ])('%s -> %s', (host, key) => {
    expect(brandKeyFromHost(host)).toBe(key);
  });

  it('knows the platform host from a property host', () => {
    expect(isPlatformHostFor('app.suave.test')).toBe(true);
    expect(isPlatformHostFor('kloof-house.suave.test')).toBe(false);
    expect(isPlatformHostFor('app.kloofhouse.co.za')).toBe(false);
  });

  // The TLS allowlist (API) and the brand (web) must read every host the same
  // way, or a domain gets a certificate and then shows another property.
  it.each([
    'app.kloofhouse.co.za', 'kloofhouse.co.za', 'book.olive-villa.co.za', 'app.co.za',
    'kloof-house.suave.test', 'app.kloof-house.suave.test', 'book.kloof-house.suave.test',
  ])('agrees with the API host parser on %s', (host) => {
    const p = parseHost(host, 'suave.test');
    expect(brandKeyFromHost(host)).toBe(p.slug || p.base);
  });
});
