import { bookingPath, hostKind } from '../web/lib/booking-host';
import { parseHost } from '../src/modules/hosts/host-name';

/**
 * Which hosts the web app serves as the guest's booking site. The middleware
 * decides on this alone for `book.` hosts and asks the API only for bare
 * domains, so a wrong answer here either hides a property's site or puts the
 * back office on a guest-facing domain.
 */
describe('booking site hosts (web)', () => {
  it('book. in front of a property slug or a vendor domain is the booking site', () => {
    expect(hostKind('book.kloof-house.suave.test')).toBe('booking');
    expect(hostKind('BOOK.Kloof-House.suave.test:3101')).toBe('booking');
    expect(hostKind('book.kloofgroup.co.za')).toBe('booking');
  });

  it('the back office stays the back office', () => {
    for (const h of ['localhost:3101', '127.0.0.1', 'suave.test', 'app.suave.test', 'api.suave.test', 'kloof-house.suave.test',
      'app.kloof-house.suave.test', 'app.kloofgroup.co.za', 'book.suave.test', 'a.b.suave.test']) {
      expect([h, hostKind(h)]).toEqual([h, 'office']);
    }
  });

  it('book. is not a label in front of a public suffix', () => {
    // book.co.za is a domain in its own right; only the API can say whose.
    expect(hostKind('book.co.za')).toBe('ask');
  });

  it('a bare domain might be a property’s own site, so the API is asked', () => {
    for (const h of ['kloofhouse.co.za', 'www.kloofhouse.co.za', 'kloofgroup.co.za']) expect(hostKind(h)).toBe('ask');
  });

  it('agrees with the API on what the domain is, so the certificate and the site match', () => {
    for (const h of ['book.kloofgroup.co.za', 'www.kloofhouse.co.za', 'kloofhouse.co.za']) {
      expect(parseHost(h, 'suave.test').base).toMatch(/^kloof(group|house)\.co\.za$/);
    }
  });

  it('paths on a booking host land inside /book, except the guest’s payment pages and assets', () => {
    expect(bookingPath('/')).toBe('/book');
    expect(bookingPath('')).toBe('/book');
    expect(bookingPath('/login')).toBe('/book/login');
    expect(bookingPath('/calendar')).toBe('/book/calendar');
    expect(bookingPath('/booking')).toBe('/book/booking');
    for (const p of ['/book', '/book/x', '/pay/abc', '/pay/abc/done', '/_next/static/x.js', '/api/icon', '/favicon.ico', '/robots.txt']) {
      expect([p, bookingPath(p)]).toEqual([p, null]);
    }
  });
});
