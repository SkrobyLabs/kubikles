import React from 'react'
import { createRoot } from 'react-dom/client'
import loader from '@monaco-editor/loader'
import { WindowToggleMaximise } from 'wailsjs/runtime/runtime'
import './fonts/core.css'
import './index.css'
import { startFontLoading } from './utils/fontLoader'
import { startDefaultBackendVisibilitySync } from './utils/backendVisibility'
import { scheduleBulkProbe } from './lib/bulk/probe'
import App from './App'
import { GetPlugins } from 'wailsjs/go/app/App'
import { PluginHost } from './plugins/PluginHost'
import { pluginCatalog } from './plugins/catalog'
import { loadPluginRuntime } from './plugins/runtime'
import ErrorBoundary from './components/shared/ErrorBoundary'

// Keep Monaco offline. Its blob workers need an absolute URL to fetch the
// bundled JSON and JavaScript language services.
loader.config({
    paths: {
        vs: new URL('/monaco-editor/min/vs', window.location.href).href
    }
})

// Double-click on titlebar to maximize/restore window (macOS behavior)
document.addEventListener('dblclick', (e) => {
    // Check if clicked element or any parent has titlebar-drag class
    let el = e.target as HTMLElement | null
    while (el && el !== document.body) {
        if (el.classList && el.classList.contains('titlebar-drag')) {
            // Don't maximize if clicking on interactive elements
            const target = e.target as HTMLElement
            const tagName = target.tagName.toLowerCase()
            if (['button', 'input', 'select', 'textarea', 'a'].includes(tagName)) {
                return
            }
            if (target.closest('[role="button"]') || target.closest('.no-drag')) {
                return
            }
            WindowToggleMaximise()
            return
        }
        el = el.parentElement
    }
})

startFontLoading()

const container = document.getElementById('root')

const root = createRoot(container!)

// Resolve startup modules before mounting any feature providers.
loadPluginRuntime(GetPlugins, pluginCatalog).then(runtime => {
    startDefaultBackendVisibilitySync()
    root.render(
        <React.StrictMode>
            <ErrorBoundary>
                <PluginHost runtime={runtime}>
                    <App />
                </PluginHost>
            </ErrorBoundary>
        </React.StrictMode>
    )
    scheduleBulkProbe()
})
