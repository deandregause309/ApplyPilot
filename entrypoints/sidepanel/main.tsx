import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { PanelErrorBoundary } from './PanelErrorBoundary';
import './style.css';

const root = document.getElementById('root');
if (!root) throw new Error('The ApplyPilot panel root is missing.');

createRoot(root).render(
  <StrictMode>
    <PanelErrorBoundary>
      <App />
    </PanelErrorBoundary>
  </StrictMode>,
);
