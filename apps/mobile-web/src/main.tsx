import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './index.css';
import { registerServiceWorker } from './lib/push';

registerServiceWorker();

// Desktop tokens default to dark; `.light` on <html> switches to the light theme.
const scheme = window.matchMedia('(prefers-color-scheme: dark)');
const applyScheme = () => document.documentElement.classList.toggle('light', !scheme.matches);
applyScheme();
scheme.addEventListener('change', applyScheme);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
