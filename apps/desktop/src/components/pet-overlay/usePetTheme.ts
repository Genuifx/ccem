import { useEffect } from 'react';

const SETTINGS_KEY = 'ccem-settings';

function readTheme(): string {
  try {
    return JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}').theme || 'system';
  } catch {
    return 'system';
  }
}

/**
 * index.html resolves the theme once at load, but the pet window outlives theme
 * changes made in the main window, so follow both the setting and the system.
 */
export function usePetTheme() {
  useEffect(() => {
    const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const theme = readTheme();
      const light = theme === 'light' || (theme !== 'dark' && !systemDark.matches);
      document.documentElement.classList.toggle('light', light);
    };
    const handleStorage = (event: StorageEvent) => {
      if (event.key === SETTINGS_KEY) apply();
    };

    apply();
    window.addEventListener('storage', handleStorage);
    systemDark.addEventListener('change', apply);
    return () => {
      window.removeEventListener('storage', handleStorage);
      systemDark.removeEventListener('change', apply);
    };
  }, []);
}
