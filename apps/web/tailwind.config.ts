import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    fontSize: {
      sm: ["var(--text-sm)", { lineHeight: "1.45" }],
      base: ["var(--text-base)", { lineHeight: "1.55" }],
      lg: ["var(--text-lg)", { lineHeight: "1.4" }],
      xl: ["var(--text-xl)", { lineHeight: "1.3" }],
      "2xl": ["var(--text-2xl)", { lineHeight: "1.2" }],
      "3xl": ["var(--text-3xl)", { lineHeight: "1.15" }],
      "4xl": ["var(--text-4xl)", { lineHeight: "1.1" }],
    },
    extend: {
      colors: {
        brand: {
          main: "var(--color-brand-main)",
          accent: "var(--color-brand-accent)",
          light: "var(--color-brand-light)",
          dark: "var(--color-brand-dark)",
        },
        surface: {
          light: "var(--color-surface-light)",
          dark: "var(--color-surface-dark)",
        },
        on: {
          "brand-main": "var(--color-on-brand-main)",
          "brand-accent": "var(--color-on-brand-accent)",
          "brand-light": "var(--color-on-brand-light)",
          "brand-dark": "var(--color-on-brand-dark)",
          "surface-light": "var(--color-on-surface-light)",
          "surface-dark": "var(--color-on-surface-dark)",
        },
      },
      borderRadius: {
        panel: "32px",
        kpi: "24px",
        banner: "20px",
      },
    },
  },
  plugins: [],
};

export default config;
