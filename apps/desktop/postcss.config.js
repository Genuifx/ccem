import tailwindcss from 'tailwindcss';
import autoprefixer from 'autoprefixer';
import postcssZoomRem from './postcss-zoom-rem.js';

export default {
  plugins: [
    tailwindcss(),
    autoprefixer(),
    postcssZoomRem(),
  ],
};
