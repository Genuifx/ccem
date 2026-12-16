// iOS Safari does not shrink the page when the keyboard opens: it overlays the
// keyboard and scrolls the whole document, so a bottom composer ends up behind
// it. Size the app to the *visual* viewport instead and keep the document
// pinned, so the composer always sits right above the keyboard.
export function trackVisualViewport() {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const root = document.documentElement;
  let frame = 0;
  const apply = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      root.style.setProperty('--app-height', `${Math.round(viewport.height)}px`);
      root.style.setProperty('--app-top', `${Math.round(viewport.offsetTop)}px`);
      // The home-indicator inset stays reported while the keyboard is up;
      // drop it then, or the composer floats a gap above the keyboard.
      const keyboardOpen = window.innerHeight - viewport.height > 120;
      root.style.setProperty('--safe-bottom', keyboardOpen ? '0px' : 'env(safe-area-inset-bottom)');
      // iOS scrolls the layout viewport to reveal the focused field; undo it.
      if (window.scrollY !== 0) window.scrollTo(0, 0);
    });
  };
  viewport.addEventListener('resize', apply);
  viewport.addEventListener('scroll', apply);
  apply();
}
