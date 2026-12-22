// Font CSS loads from JS so Vite fingerprints the WOFF2 files; must precede tokens.css
import '@fontsource-variable/ibm-plex-sans/wdth.css';
import '@fontsource-variable/reddit-mono';
import './styles/tokens.css';

import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router/dom';

import { AppErrorBoundary } from './components/AppErrorBoundary';
import { ServerWakingNotice } from './components/ServerWakingNotice';
import { bootstrapSession } from './features/auth/sessionStore';
import { queryClient } from './lib/queryClient';
import { router } from './router';
import { ThemeProvider } from './theme/ThemeProvider';

const rootElement = document.getElementById('root');

if (rootElement === null) {
    throw new Error('index.html is missing the #root element');
}

// Starts before React mounts and outside StrictMode, so exactly one silent refresh runs per page load
void bootstrapSession();

createRoot(rootElement).render(
    <StrictMode>
        <AppErrorBoundary>
            <ThemeProvider>
                <QueryClientProvider client={queryClient}>
                    <RouterProvider router={router} />
                </QueryClientProvider>
                <ServerWakingNotice />
            </ThemeProvider>
        </AppErrorBoundary>
    </StrictMode>,
);
