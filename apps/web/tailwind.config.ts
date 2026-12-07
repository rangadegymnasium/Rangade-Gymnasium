import type { Config } from 'tailwindcss';
import forms from '@tailwindcss/forms';
import plugin from 'tailwindcss/plugin';

/**
 * Rangade Gymnasium design tokens (DSD 4.1 / PRD 8.1).
 *
 * Semantic colours (canvas, surface, line, fg, muted, positive-fg, info-fg, warn-fg, danger-fg, focus)
 * are CSS variables that switch with the `.theme-dark` (Staff/Member mobile, admin sidebar) and
 * `.theme-light` (admin workspace) scopes defined in src/styles.css. Brand accents are fixed.
 */
const v = (name: string) => `rgb(var(--c-${name}) / <alpha-value>)`;

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // Fixed palette
        ink: {
          DEFAULT: '#1A1A1A',
          950: '#0F1112',
          900: '#141618',
          800: '#1A1A1A',
          700: '#202427',
        },
        brand: {
          DEFAULT: '#F9C541',
          50: '#FEF7E1',
          100: '#FDEDBF',
          400: '#FBD46B',
          500: '#F9C541',
          600: '#E5AF25',
          700: '#B98714',
        },
        mint: { DEFAULT: '#ABD4BF', 600: '#6FAF8F', 800: '#1F6B4A' },
        teal: { DEFAULT: '#29B8C8', 600: '#1C93A1', 800: '#0E6F7A' },
        danger: { DEFAULT: '#E4634C', 600: '#C94A33', 800: '#A3341F' },
        warn: { DEFAULT: '#E5A33A', 800: '#8A5A00' },
        paper: '#FFFFFF',
        // Member app (reference design): gradient stops and accents. Used under .member-shell only.
        glow: { mint: '#A8D5BA', peach: '#F2C38B' },
        // Legacy admin aliases kept for existing pages
        adminink: '#14201F',
        adminmuted: '#687674',
        adminline: '#E1E8E8',
        // Theme-aware semantic tokens
        canvas: v('canvas'),
        surface: {
          DEFAULT: v('surface'),
          raised: v('surface-raised'),
          sunken: v('surface-sunken'),
          line: v('line'),
        },
        line: v('line'),
        fg: v('fg'),
        muted: v('muted'),
        subtle: v('subtle'),
        focus: v('focus'),
        'positive-fg': v('positive-fg'),
        'info-fg': v('info-fg'),
        'warn-fg': v('warn-fg'),
        'danger-fg': v('danger-fg'),
      },
      backgroundImage: {
        // Member hero banner / active tab bubble / primary CTA: mint → peach. Ink text on it (AA).
        'member-glow': 'linear-gradient(100deg, #A8D5BA 0%, #CFCCA2 45%, #F2C38B 100%)',
      },
      fontFamily: {
        // Devanagari (hi/mr) falls through Inter/Space Grotesk (Latin-only) to the device's Devanagari font.
        display: ['"Space Grotesk"', '"Noto Sans Devanagari"', '"Kohinoor Devanagari"', '"Nirmala UI"', 'Mangal', 'system-ui', 'sans-serif'],
        sans: ['Inter', '"Noto Sans Devanagari"', '"Kohinoor Devanagari"', '"Nirmala UI"', 'Mangal', 'system-ui', 'sans-serif'],
      },
      borderRadius: {
        '2.5xl': '1.25rem',
        '3xl': '1.5rem',
        '4xl': '2rem',
        card: 'var(--radius-card)',
      },
      boxShadow: {
        card: 'var(--shadow-card)',
        lift: '0 18px 40px -24px rgba(10, 18, 20, 0.45)',
        phone: '0 40px 90px -30px rgba(0, 0, 0, 0.65)',
        dock: '0 20px 40px -12px rgba(0, 0, 0, 0.7)',
      },
      spacing: {
        'safe-t': 'env(safe-area-inset-top)',
        'safe-b': 'env(safe-area-inset-bottom)',
        'safe-l': 'env(safe-area-inset-left)',
        'safe-r': 'env(safe-area-inset-right)',
        touch: '2.75rem',
      },
      minHeight: { touch: '2.75rem' },
      minWidth: { touch: '2.75rem' },
      keyframes: {
        // Centred dialogs: keep the -50%/-50% centring inside the animation, otherwise the
        // final frame's transform overrides Tailwind's translate classes.
        'dialog-in': {
          '0%': { opacity: '0', transform: 'translate(-50%, calc(-50% + 8px))' },
          '100%': { opacity: '1', transform: 'translate(-50%, -50%)' },
        },
        'fade-up': {
          '0%': { opacity: '0', transform: 'translateY(8px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        'fade-in': { '0%': { opacity: '0' }, '100%': { opacity: '1' } },
        'slide-up': {
          '0%': { transform: 'translateY(100%)' },
          '100%': { transform: 'translateY(0)' },
        },
        'slide-in-left': {
          '0%': { transform: 'translateX(-100%)' },
          '100%': { transform: 'translateX(0)' },
        },
        'slide-in-right': {
          '0%': { transform: 'translateX(100%)' },
          '100%': { transform: 'translateX(0)' },
        },
        shimmer: {
          '0%': { backgroundPosition: '-400px 0' },
          '100%': { backgroundPosition: '400px 0' },
        },
      },
      animation: {
        'dialog-in': 'dialog-in 0.3s cubic-bezier(0.22, 1, 0.36, 1) both',
        'fade-up': 'fade-up 0.35s cubic-bezier(0.22, 1, 0.36, 1) both',
        'fade-in': 'fade-in 0.2s ease-out both',
        'slide-up': 'slide-up 0.28s cubic-bezier(0.22, 1, 0.36, 1) both',
        'slide-in-left': 'slide-in-left 0.25s cubic-bezier(0.22, 1, 0.36, 1) both',
        'slide-in-right': 'slide-in-right 0.25s cubic-bezier(0.22, 1, 0.36, 1) both',
        shimmer: 'shimmer 1.4s linear infinite',
      },
    },
  },
  plugins: [
    forms,
    plugin(({ addVariant }) => {
      // Touch-first screens (phones, tablets, touch laptops): dense desktop sizes (lg:h-9 …) are undone with
      // `coarse:h-11` so targets stay ≥ 44px on a 1024px+ iPad. Plugin variants are emitted before the screen
      // variants, so the selector is doubled (`.x.x`, higher specificity) to win over lg:/xl: regardless of order.
      addVariant('coarse', '@media (pointer: coarse) { &&}');
      // Short landscape phones (e.g. 844×390): compact chrome so content still has room.
      addVariant('short', '@media (max-height: 500px)');
    }),
  ],
} satisfies Config;
