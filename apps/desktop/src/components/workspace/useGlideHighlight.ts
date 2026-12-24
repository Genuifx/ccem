import { useCallback, useRef, type PointerEvent } from 'react';

/**
 * One hover highlight that glides between rows instead of each row lighting up
 * by itself. It writes styles directly: hovering a long list must not render it.
 */
export function useGlideHighlight<T extends HTMLElement = HTMLDivElement>() {
  const lensRef = useRef<HTMLSpanElement | null>(null);
  const visible = useRef(false);

  const onPointerOver = useCallback((event: PointerEvent<T>) => {
    const lens = lensRef.current;
    if (!lens) return;
    const row = (event.target as Element).closest<HTMLElement>('[data-glide-row]');
    if (!row || !event.currentTarget.contains(row)) return;
    const top = row.getBoundingClientRect().top - event.currentTarget.getBoundingClientRect().top;
    // Appearing in place reads as a hover; flying in from the last row does not.
    if (!visible.current) {
      lens.style.transition = 'none';
      lens.style.transform = `translateY(${top}px)`;
      lens.style.height = `${row.offsetHeight}px`;
      void lens.offsetHeight;
      lens.style.transition = '';
    }
    lens.style.transform = `translateY(${top}px)`;
    lens.style.height = `${row.offsetHeight}px`;
    lens.style.opacity = '1';
    visible.current = true;
  }, []);

  const onPointerLeave = useCallback(() => {
    visible.current = false;
    if (lensRef.current) lensRef.current.style.opacity = '0';
  }, []);

  return { lensRef, glide: { onPointerOver, onPointerLeave } };
}
