import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import '@fontsource-variable/gabarito';
import '@fontsource-variable/nunito-sans';
import './styles.css';
import { AppProvider } from './app/context';
import { bootTheme } from './app/themeBoot';
import { App } from './App';

bootTheme();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <AppProvider>
        <App />
      </AppProvider>
    </BrowserRouter>
  </StrictMode>,
);
