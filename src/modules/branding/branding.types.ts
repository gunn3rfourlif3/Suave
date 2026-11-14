/**
 * White-label branding contract. A vendor stores a (partial) Branding blob in
 * vendors.config->'branding'; the public endpoint deep-merges it over
 * DEFAULT_BRANDING so every client always receives a complete, safe theme.
 */
export interface BrandColors {
  brand: string; // primary
  onBrand: string; // text/icons on a brand-colored surface
  tint: string; // pale brand wash (badges, chips)
  accent: string; // secondary accent
  ink: string; // primary text
  muted: string; // secondary text
  line: string; // hairline borders
  bg: string; // app background
  card: string; // card surface
  danger: string;
  dangerBg: string;
  success: string;
}

export interface BrandFont {
  family: string; // CSS/RN font family name
  headingFamily: string; // family for headings/logo
  webUrl?: string; // optional web font stylesheet to inject (e.g. Google Fonts)
}

export interface BrandContact {
  email?: string;
  phone?: string;
  website?: string;
  address?: string;
}

export interface Branding {
  name: string;
  slug: string;
  tagline?: string;
  logo: {
    text: string;
    /** Wide logo for headers and email. Any aspect ratio. */
    imageUrl?: string;
    /**
     * The same wide logo drawn for a DARK background. The public rentals
     * footer is ink, and a logo with baked-in dark type disappears on it.
     * Separate from `imageUrl` because that one is used on light surfaces —
     * the sidebar, the login card, the email header — so one field cannot
     * serve both. Falls back to `imageUrl` when unset.
     */
    inverseUrl?: string;
    /**
     * SQUARE mark, for the browser tab and app icons. Deliberately separate
     * from `imageUrl`: a wide logo squashed into 16px is illegible, so the
     * favicon prefers a generated lettered tile over guessing that a header
     * logo happens to be square.
     */
    markUrl?: string;
  };
  colors: BrandColors;
  font: BrandFont;
  contact: BrandContact;
}

/**
 * Suave's own theme, "Seal in Cypress". A property overrides any subset; the
 * public endpoint always hands clients a complete theme.
 */
export const DEFAULT_BRANDING: Branding = {
  name: 'Suave',
  slug: 'default',
  tagline: 'Hospitality, quietly run.',
  logo: { text: 'SUAVE' },
  colors: {
    brand: '#1F2A24', // Cypress
    onBrand: '#F2EDE4', // Bone
    tint: '#EADBC1', // Hold
    accent: '#B08D57', // Brass: never text on Bone
    ink: '#1F2A24',
    muted: '#5E625B',
    line: '#E3DACB', // Linen
    bg: '#F2EDE4', // Bone
    card: '#FBF8F3', // Paper
    danger: '#8C3B2E',
    dangerBg: '#F5E4DF',
    success: '#2F6B4A',
  },
  font: {
    family: 'Jost',
    headingFamily: 'Cormorant Garamond',
  },
  contact: {},
};

/** Deep-merge a partial branding blob over the default. Arrays/scalars replace. */
export function mergeBranding(partial: Partial<Branding> | null | undefined): Branding {
  const p = partial ?? {};
  return {
    ...DEFAULT_BRANDING,
    ...p,
    logo: { ...DEFAULT_BRANDING.logo, ...(p.logo ?? {}) },
    colors: { ...DEFAULT_BRANDING.colors, ...(p.colors ?? {}) },
    font: { ...DEFAULT_BRANDING.font, ...(p.font ?? {}) },
    contact: { ...DEFAULT_BRANDING.contact, ...(p.contact ?? {}) },
  };
}
