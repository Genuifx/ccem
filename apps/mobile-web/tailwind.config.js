import desktop from '../desktop/tailwind.config.js';

// Same design tokens as the desktop app so the shared transcript components
// render identically; content also scans the desktop components we import.
/** @type {import('tailwindcss').Config} */
export default {
  ...desktop,
  content: [
    './index.html',
    './src/**/*.{ts,tsx}',
    '../desktop/src/components/workspace/**/*.{ts,tsx}',
    '../desktop/src/components/history/**/*.{ts,tsx}',
    '../desktop/src/components/conversation/**/*.{ts,tsx}',
    '../desktop/src/components/ui/**/*.{ts,tsx}',
  ],
};
