import { renderEmail } from '../src/common/email/email';
import { mailSafeLogo } from '../src/common/email/email-brand';
import { emailMarkPng } from '../src/common/email/email-mark';

const API = 'https://api.suave.test/api';

describe('mailSafeLogo', () => {
  it('accepts https raster images', () => {
    expect(mailSafeLogo('https://x.co.za/logo.png')).toBe('https://x.co.za/logo.png');
    expect(mailSafeLogo('https://x.co.za/logo.JPG?v=2')).toBe('https://x.co.za/logo.JPG?v=2');
  });

  // Each of these renders as a broken-image icon in Gmail or Outlook, which
  // looks worse than the wordmark it falls back to.
  it.each([
    ['svg', 'https://x.co.za/logo.svg'],
    ['plain http', 'http://x.co.za/logo.png'],
    ['relative', '/brand/logo.png'],
    ['empty', ''],
    ['undefined', undefined],
  ])('rejects %s', (_label, url) => {
    expect(mailSafeLogo(url as string)).toBeUndefined();
  });
});

describe('email header', () => {
  it('puts the fallback mark next to the name when there is no logo', () => {
    const html = renderEmail({ agencyName: 'Kloof House', markUrl: API, heading: 'Hi' });
    expect(html).toContain('/brand/email-mark-white.png'); // white: the bar is ink
    expect(html).toContain('Kloof House</td>'); // name stays live text
  });

  it('uses a real logo alone, on a light bar', () => {
    const html = renderEmail({
      agencyName: 'Kloof House', markUrl: API, logoUrl: 'https://x.co.za/logo.png', heading: 'Hi',
    });
    expect(html).not.toContain('email-mark');
    // An agency's stored logo is drawn on a white header in their apps, so it is
    // almost certainly dark — an ink bar would swallow it.
    expect(html).toContain('background-color:#FBF8F3');
    // …and specifically NOT the dark (Cypress) header treatment.
    expect(html).not.toContain('background-color:#1F2A24');
  });

  it('honours an explicit ink header for a light logo variant', () => {
    const html = renderEmail({
      logoUrl: 'https://kloofhouse.co.za/brand/logo-white.png',
      headerStyle: 'ink', heading: 'Hi',
    });
    // Cypress; the point is that an explicit 'ink' beats the
    // logo-implies-light default, whatever the shade is.
    expect(html).toContain('background-color:#1F2A24');
    expect(html).toContain('padding:22px 32px');
  });

  it('degrades to the wordmark when no mark URL is configured', () => {
    const html = renderEmail({ agencyName: 'Kloof House', heading: 'Hi' });
    expect(html).not.toContain('<img');
    expect(html).toContain('Kloof House</td>');
  });

  it('re-tints the whole template from brandColor', () => {
    const html = renderEmail({
      agencyName: 'Kloof House', brandColor: '#6B3FA0', heading: 'Hi',
      buttons: [{ label: 'Go', url: 'https://x' }],
    });
    // The button is the load-bearing case: it is the one element whose colour a
    // recipient reads as "this is from my agency".
    expect(html).toContain('background-color:#6B3FA0');
    // The brand is flat: no gradients anywhere, and no Locare colours left over.
    expect(html).not.toContain('linear-gradient');
    expect(html.toLowerCase()).not.toContain('#0f6e56'); // Locare green
    expect(html.toLowerCase()).not.toContain('#2d6a8f'); // Locare blue
    expect(html.toLowerCase()).not.toContain('#17455c'); // Locare header blue
  });
});

describe('emailMarkPng', () => {
  it.each(['white', 'ink'] as const)('%s is a real PNG', (variant) => {
    const png = emailMarkPng(variant);
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(png.length).toBeGreaterThan(500);
  });

  it('the two variants differ', () => {
    expect(emailMarkPng('white').equals(emailMarkPng('ink'))).toBe(false);
  });
});

describe('email media block', () => {
  const base = { agencyName: 'Suave', heading: 'Hi', markUrl: API };

  it('renders a linked poster with a caption', () => {
    const html = renderEmail({
      ...base,
      media: {
        imageUrl: 'https://suave.test/demo/poster.jpg',
        href: 'https://suave.test/demo',
        alt: 'Watch the walkthrough',
        caption: 'Two minutes',
      },
    });
    expect(html).toContain('src="https://suave.test/demo/poster.jpg"');
    expect(html).toContain('href="https://suave.test/demo"');
    expect(html).toContain('alt="Watch the walkthrough"');
    expect(html).toContain('Two minutes');
    // Outlook ignores max-width on images; the width attribute is what stops it
    // rendering the asset at its intrinsic size and bursting the 600px card.
    expect(html).toContain('width="536"');
  });

  // Same rule as the header logo: anything a mail client would show as a broken
  // image is better left out, because the copy already carries the link.
  it.each([
    ['svg', 'https://suave.test/demo/poster.svg'],
    ['plain http', 'http://suave.test/demo/poster.jpg'],
    ['relative', '/demo/poster.jpg'],
  ])('omits an unsafe %s image', (_label, url) => {
    const html = renderEmail({ ...base, media: { imageUrl: url, alt: 'x' } });
    expect(html).not.toContain(url);
  });
});
