import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Toaster } from 'sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { LocaleProvider } from '@/locales';
import { App } from './App';
import './index.css';
import { registerServiceWorker } from './lib/push';
import { trackVisualViewport } from './lib/viewport';
import { watchForUpdates } from './lib/updates';

registerServiceWorker();
trackVisualViewport();
watchForUpdates();

// Desktop tokens default to dark; `.light` on <html> switches to the light theme.
const scheme = window.matchMedia('(prefers-color-scheme: dark)');
const applyScheme = () => document.documentElement.classList.toggle('light', !scheme.matches);
applyScheme();
scheme.addEventListener('change', applyScheme);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* Shared desktop components (transcript, composer) read these contexts. */}
    <LocaleProvider>
      <TooltipProvider delayDuration={300}>
        <App />
        <Toaster position="top-center" richColors />
      </TooltipProvider>
    </LocaleProvider>
  </StrictMode>,
);
