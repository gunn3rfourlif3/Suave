/**
 * "Seal in Cypress".
 *
 * Two layers. The semantic names (brand, bg, card, line …) read CSS variables,
 * so a property's own branding repaints the app without a rebuild. The literal
 * palette names (cypress, bone, brass …) are for the few places that must stay
 * Suave's regardless of the property, such as the seal.
 *
 * Square corners, no shadows: the radius and shadow scales are REPLACED, not
 * extended, so `rounded-xl` or `shadow-lg` simply do nothing instead of
 * quietly drifting the look.
 */
/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}', './lib/**/*.{ts,tsx}'],
  theme: {
    borderRadius: { none: '0', DEFAULT: '0', full: '9999px' },
    boxShadow: { none: 'none' },
    extend: {
      colors: {
        brand: 'var(--brand)',
        onbrand: 'var(--onbrand)',
        tint: 'var(--tint)',
        accent: 'var(--accent)',
        ink: 'var(--ink)',
        muted: 'var(--muted)',
        line: 'var(--line)',
        bg: 'var(--bg)',
        card: 'var(--card)',
        danger: 'var(--danger)',
        dangerbg: 'var(--dangerbg)',
        success: 'var(--success)',

        cypress: '#1F2A24',
        bone: '#F2EDE4',
        paper: '#FBF8F3',
        linen: '#E3DACB',
        // Accent only. Never text on Bone: it fails contrast.
        brass: '#B08D57',
        clay: '#8C5A3C',
        hold: '#EADBC1',
        'ink-muted': '#5E625B',
        // Mist and Sand are for text on Cypress.
        mist: '#A9B3AA',
        sand: '#C9BFAE',
      },
      fontFamily: {
        sans: ['var(--font)', 'system-ui', 'sans-serif'],
        display: ['var(--font-display)', 'Georgia', 'serif'],
      },
      letterSpacing: { wordmark: '0.32em' },
      spacing: { page: '44px', bar: '76px' },
    },
  },
  plugins: [],
};
