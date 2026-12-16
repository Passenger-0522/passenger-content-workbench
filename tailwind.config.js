const token = name => `rgb(var(--${name}) / <alpha-value>)`;

/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Plus Jakarta Sans"', '"Noto Sans SC"', '"PingFang SC"', 'system-ui', 'sans-serif'],
      },
      colors: {
        canvas: token('canvas'),
        sidebar: token('sidebar'),
        surface: {
          DEFAULT: token('surface'), subtle: token('surface-subtle'),
          elevated: token('surface-elevated'), hover: token('surface-hover'),
        },
        primary: token('text-primary'), secondary: token('text-secondary'), muted: token('text-muted'),
        accent: {
          DEFAULT: token('accent'), soft: token('accent-soft'),
          solid: token('accent-solid'), hover: token('accent-hover'),
        },
        'on-accent': token('on-accent'),
        success: token('success'), warning: token('warning'), danger: token('danger'), info: token('info'),
        scrim: token('scrim'), media: token('media'), paper: token('paper'),
      },
      borderColor: { DEFAULT: token('border-subtle'), subtle: token('border-subtle'), strong: token('border-strong') },
      divideColor: { subtle: token('border-subtle') },
      borderRadius: { lg: '8px', xl: '12px', '2xl': '14px' },
      boxShadow: { panel: 'var(--shadow-panel)', popover: 'var(--shadow-popover)' },
    },
  },
  plugins: [],
};
