const BASE_FONT_SIZE_PX = 16;

// Native macOS fullscreen traffic-light dots and GPU blur kernels stay anchored
// in logical host pixels rather than scaling with content typography.
const FIXED_PX_PROPS = new Set([
  '--ccem-window-controls-width',
  '--ccem-window-controls-inset-left',
  '--ccem-window-controls-size',
  '--ccem-window-controls-half-size',
  '--ccem-window-controls-gap',
  '--ccem-titlebar-control-max-size',
  '--ccem-titlebar-control-max-radius',
  '--ccem-titlebar-gap-max',
  '--ccem-titlebar-tight-gap-max',
  '--ccem-titlebar-icon-max-size',
  '--ccem-update-dot-max-size',
  '--ccem-update-dot-max-offset',
  'filter',
  '-webkit-filter',
  'backdrop-filter',
  '-webkit-backdrop-filter',
  'letter-spacing',
]);

const HAIRLINE_PROP_RE = /^(?:border|outline|box-shadow|text-shadow|stroke-width|column-rule)/i;
const AUX_WINDOW_SELECTOR_RE = /data-window=['"](?:desktop-pet|tray-cockpit)['"]/;
const PX_TOKEN_RE = /"[^"]*"|'[^']*'|url\([^)]*\)|(-?(?:\d+\.?\d*|\.\d+))px\b/g;

function formatRem(px) {
  return `${Number((px / BASE_FONT_SIZE_PX).toFixed(5))}rem`;
}

function replacePxWithRem(input, { preserveHairline = false } = {}) {
  if (!input || !input.includes('px')) return input;
  return input.replace(PX_TOKEN_RE, (match, rawNumber) => {
    if (rawNumber === undefined) return match;
    const value = Number.parseFloat(rawNumber);
    if (!Number.isFinite(value) || value === 0) return match;
    if (preserveHairline && Math.abs(value) <= 1) return match;
    return formatRem(value);
  });
}

function isInsideAuxWindowRule(node) {
  let current = node.parent;
  while (current) {
    if (current.type === 'rule' && AUX_WINDOW_SELECTOR_RE.test(current.selector || '')) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

/**
 * Converts authored/Tailwind arbitrary `px` lengths into `rem` at build time so
 * root font-size scaling (`useZoom`) scales the entire UI proportionally at
 * native Retina backing resolution without WebKit `pageZoom` / CSS `zoom`
 * subpixel layer blur or `em`/`vh` layout bugs.
 */
export default function postcssZoomRem() {
  return {
    postcssPlugin: 'ccem-postcss-zoom-rem',
    OnceExit(root) {
      const file = root.source?.input?.file ?? '';
      if (file.includes('node_modules')) {
        return;
      }

      root.walkDecls((decl) => {
        if (!decl.value || !decl.value.includes('px')) return;
        if (FIXED_PX_PROPS.has(decl.prop)) return;
        if (isInsideAuxWindowRule(decl)) return;
        const next = replacePxWithRem(decl.value, {
          preserveHairline: HAIRLINE_PROP_RE.test(decl.prop),
        });
        if (next !== decl.value) {
          decl.value = next;
        }
      });

      root.walkAtRules('media', (atRule) => {
        if (!atRule.params || !atRule.params.includes('px')) return;
        const next = replacePxWithRem(atRule.params);
        if (next !== atRule.params) {
          atRule.params = next;
        }
      });
    },
  };
}
postcssZoomRem.postcss = true;
