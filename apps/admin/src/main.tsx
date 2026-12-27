import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { boot } from './analytics';
import { signOperator } from './api';
import { forgetRetiredApiBase } from './api-base';
import { App, INITIAL_TAB } from './App';
import { ErrorBoundary } from './ErrorBoundary';
import './styles.css';

// The panel always calls the agent that serves it, so the API base an older
// panel saved is dropped rather than left behind.
forgetRetiredApiBase(localStorage);

// Before render, so the trace id exists by the time the first page's poll
// issues its first request. The operator is identified once the agent has let
// their Google sign-in in, with the signature it makes for their id.
boot(INITIAL_TAB, signOperator);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
