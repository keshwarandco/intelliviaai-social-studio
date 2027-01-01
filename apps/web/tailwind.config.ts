import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          ink: '#0F172A',
          sky: '#0284C7',
          mint: '#10B981',
        },
      },
    },
  },
  plugins: [],
};

export default config;
