// Settings page entry. Styles: Astryx base, the limenn theme (generated from design/tokens.json via the theme
// editor), and limenn's bundled fonts and tokens. No font or style is fetched from the network.
import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';
import '../themes/limenn/limenn.css';
import '../shared/fonts.css';
import '../shared/tokens.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Theme } from '@astryxdesign/core/theme';
import { limennTheme } from '../themes/limenn/limenn.js';

import SettingsPage from './SettingsPage';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Theme theme={limennTheme} mode="light">
      <SettingsPage />
    </Theme>
  </StrictMode>,
);
