import '@fontsource-variable/newsreader/standard.css'
import '@fontsource-variable/newsreader/standard-italic.css'
import '@fontsource-variable/manrope'
import '@fontsource/spline-sans-mono'
import '../assets/brand-fonts/fonts.css'
// The selfimpulse-ui catalog first: its @theme keys collide with globals.css and the
// app's declarations must win the cascade (later wins at equal specificity).
// The catalog's base layer is scoped to `.si-ui-scope`, so nothing here
// restyles the app document.
import '../selfimpulse-ui/selfimpulse-ui.css'
import '../assets/type/type.css'
import './globals.css'
import './scale.css'
import './lumen.css'
import './anodized.css'

import React, { useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { MotionConfig } from 'framer-motion'
import { isLightTheme } from '@/lib/themes'
import { applyTypeface, savedTypeface } from '@/lib/typeface'
import { useSelfImpulse } from '@/lib/stores/os-store'
import { ThemeProvider } from 'next-themes'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { OsShell } from '@/components/os/shell'
import { SearchPalette } from '@/components/os/overlays/search-palette'
import { OsShortcutsOverlay } from '@/components/os/overlays/os-shortcuts-overlay'
import { ensureSiLayerRoot } from '@/components/selfimpulse-ui-adapter/layer-root'
import { RootErrorBoundary } from '../selfimpulse/shell/RootErrorBoundary'
import { initMotion, useMotion } from '../lib/motion'

// Floating selfimpulse-ui surfaces portal into #si-layer-root on document.body, outside
// the inline tree: give that shared root the catalog scope once, here, so
// portaled content inherits `.si-ui-scope` instead of each surface re-applying
// it. Idempotent - selfimpulse-ui reuses the element by id when it creates the root.
ensureSiLayerRoot()

// The chosen pair of typefaces, before the first paint
applyTypeface(savedTypeface())
// Bind typography variables to match layout.tsx font stacks
const docStyle = document.documentElement.style
docStyle.setProperty('--font-mono-op', '"Spline Sans Mono", ui-monospace, monospace')

// Publish the resolved motion mode on <html> before the first paint and route
// every prefers-reduced-motion query through the app's own setting.
initMotion()

function App() {
  const reduced = useMotion((s) => s.resolved) === 'reduced'
  const theme = useSelfImpulse((state) => state.theme)
  useEffect(() => {
    const sync = () => {
      let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
      if (!meta) {
        meta = document.createElement('meta')
        meta.name = 'theme-color'
        document.head.appendChild(meta)
      }
      meta.content = getComputedStyle(document.body).backgroundColor
    }
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme', 'data-radiance'],
    })
    return () => observer.disconnect()
  }, [theme])
  return (
    <ThemeProvider
      attribute="class"
      enableSystem={false}
      enableColorScheme={false}
      /* the theme setting decides light or dark; left to its own default this
         forced dark over a light theme at every launch */
      forcedTheme={isLightTheme(theme) ? 'light' : 'dark'}
    >
      <MotionConfig reducedMotion={reduced ? 'always' : 'never'}>
        {/* one tooltip provider for the whole app: the 500ms-first / instant-
            follow-up skip window only works when every tip shares it */}
        <TooltipProvider>
          <OsShell />
          <SearchPalette />
          <OsShortcutsOverlay />
          <Toaster />
        </TooltipProvider>
      </MotionConfig>
    </ThemeProvider>
  )
}

const rootEl = document.getElementById('root')
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <RootErrorBoundary>
        <App />
      </RootErrorBoundary>
    </React.StrictMode>,
  )
}
