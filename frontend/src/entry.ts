import { initializeDesktop } from './lib/wailsjs-adapter/desktop';

// The adapters select the event transport at module load. Never fall back to
// the browser API if loading the native bridge failed.
initializeDesktop().then(() => import('./main')).catch(error => {
    console.error('Failed to start Kubikles', error);
    const root = document.getElementById('root');
    if (root) {
        root.style.color = 'white';
        root.textContent = 'Kubikles could not start. Please restart the application.';
    }
});
