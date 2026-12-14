import tailwindcss from 'tailwindcss';
import autoprefixer from 'autoprefixer';

// The shared desktop stylesheet pulls a Google Fonts URL that the relay's CSP
// (and mainland networks) block; the H5 never uses that font, so drop it.
const dropRemoteFontImport = {
  postcssPlugin: 'ccem-drop-remote-font-import',
  AtRule: {
    import(rule) {
      if (rule.params.includes('fonts.googleapis.com')) rule.remove();
    },
  },
};

export default { plugins: [dropRemoteFontImport, tailwindcss, autoprefixer] };
