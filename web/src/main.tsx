import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router/dom';

import { bootstrapSession } from './features/auth/sessionStore';
import { queryClient } from './lib/queryClient';
import { router } from './router';
import './index.css';

const rootElement = document.getElementById('root');

if (rootElement === null) {
    throw new Error('index.html is missing the #root element');
}

// Starts before React mounts and outside StrictMode, so exactly one silent refresh runs per page load
void bootstrapSession();

createRoot(rootElement).render(
    <StrictMode>
        <QueryClientProvider client={queryClient}>
            <RouterProvider router={router} />
        </QueryClientProvider>
    </StrictMode>,
);
