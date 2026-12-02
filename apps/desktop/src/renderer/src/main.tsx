import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { installErrorReporting } from './error-reporting';
import './styles.css';

// M8: uncaught errors and unhandled rejections go to main's log file.
if (window.smuggler) installErrorReporting(window.smuggler, window);

const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('#root element missing');

createRoot(rootEl).render(
  <StrictMode>
    <App api={window.smuggler} />
  </StrictMode>,
);
