/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['var(--font-sans)'],
        mono: ['var(--font-mono)'],
      },
      colors: {
        canvas: 'var(--bg-canvas)',
        surface: 'var(--bg-surface)',
        subtle: 'var(--bg-subtle)',
        hover: 'var(--bg-hover)',
        ink: {
          primary: 'var(--text-primary)',
          secondary: 'var(--text-secondary)',
          muted: 'var(--text-muted)',
        },
        line: {
          subtle: 'var(--border-subtle)',
          strong: 'var(--border-strong)',
        },
        brand: {
          600: 'var(--brand-600)',
          700: 'var(--brand-700)',
          soft: 'var(--brand-soft)',
          on: 'var(--brand-on)',
        },
        status: {
          'pass-bg': 'var(--status-pass-bg)',
          'pass-text': 'var(--status-pass-text)',
          'pass-border': 'var(--status-pass-border)',
          'fail-bg': 'var(--status-fail-bg)',
          'fail-text': 'var(--status-fail-text)',
          'fail-border': 'var(--status-fail-border)',
          'warn-bg': 'var(--status-warn-bg)',
          'warn-text': 'var(--status-warn-text)',
          'warn-border': 'var(--status-warn-border)',
          'compile-bg': 'var(--status-compile-bg)',
          'compile-text': 'var(--status-compile-text)',
          'compile-border': 'var(--status-compile-border)',
          'info-bg': 'var(--status-info-bg)',
          'info-text': 'var(--status-info-text)',
          'info-border': 'var(--status-info-border)',
        },
      },
      borderRadius: {
        sm: 'var(--radius-sm)',
        md: 'var(--radius-md)',
        lg: 'var(--radius-lg)',
      },
      boxShadow: {
        sm: 'var(--shadow-sm)',
        md: 'var(--shadow-md)',
      },
    },
  },
  plugins: [],
};
