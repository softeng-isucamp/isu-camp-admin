import { useEffect } from 'react'

/** The admin shell sets body { min-width: 1080px }; a public page must reflow to phone width. */
export function usePublicPageChrome(pageTitle: string) {
  useEffect(() => {
    const body = document.body
    const html = document.documentElement
    const prev = { minWidth: body.style.minWidth, bg: body.style.background, scroll: html.style.scrollBehavior }
    body.style.minWidth = '0'
    body.style.background = '#08241a'
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) html.style.scrollBehavior = 'smooth'
    const title = document.title
    document.title = pageTitle
    // Phones: paint edge to edge past the notch (the page pads itself with env(safe-area-inset-*)) and
    // tint the browser chrome to match the nav. Scoped to this page; the portal's head is restored on leave.
    const viewport = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')
    const prevViewport = viewport?.content
    if (viewport && !/viewport-fit/.test(viewport.content)) viewport.content = `${viewport.content}, viewport-fit=cover`
    const theme = document.createElement('meta')
    theme.name = 'theme-color'
    theme.content = '#0a2b1c'
    document.head.appendChild(theme)
    return () => {
      body.style.minWidth = prev.minWidth
      body.style.background = prev.bg
      html.style.scrollBehavior = prev.scroll
      document.title = title
      if (viewport && prevViewport !== undefined) viewport.content = prevViewport
      theme.remove()
    }
  }, [pageTitle])
}
