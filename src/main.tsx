import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import './styles.css';
import App from './App';
import { applyTheme, getThemePref, watchSystemTheme } from './lib/theme';

// Legacy hash URLs (/#/likes) become real paths (/likes) once, silently, so
// old shared links keep working — and nothing ever writes a `#` again.
import { installLinkInterceptor } from './lib/router';
import { registerServiceWorker } from './lib/pwa';
import { initAccount } from './lib/account';

if (window.location.hash.startsWith('#/')) {
  const legacy = window.location.hash.slice(1);
  window.history.replaceState(null, '', legacy || '/');
} else if (window.location.hash === '#') {
  window.history.replaceState(null, '', window.location.pathname || '/');
}

// Theme: apply before first paint to avoid a flash of the wrong theme.
applyTheme(getThemePref());
watchSystemTheme();

installLinkInterceptor();
registerServiceWorker();
void initAccount();

const container = document.getElementById('root');
if (!container) throw new Error('Missing #root element');
createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
