import { Component, Suspense, useEffect, type ReactNode } from 'react'
import { Link, Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom'
import { Shell } from './components/Shell'
import { Button, Card, LoadingState } from './components/UI'
import logo from './assets/figma/brand/kumpas-logo.webp'
import { AuthProvider, useAuth } from './features/auth/AuthContext'
import { PRIVACY_PATH, adminUrlFor, isLandingHost } from './features/landing/links'
import { landingAfterSignIn, returnPointOf } from './features/auth/returnPath'
import {
  AnalyticsRoute,
  DashboardRoute,
  ForgotPasswordRoute,
  ForgotUsernameRoute,
  LandingRoute,
  LocationsRoute,
  LoginRoute,
  LogsRoute,
  MapEditorRoute,
  PrivacyRoute,
  ProfileRoute,
  UsersRoute,
  preloadRouteChunk,
} from './routes/routeLoaders'

const CHUNK_RELOAD_KEY = 'kumpas_chunk_reload_at'
const isChunkLoadError = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /dynamically imported module|importing a module script failed|failed to fetch|loading chunk/i.test(message)
}

class RouteErrorBoundary extends Component<{ resetKey: string; children: ReactNode }, { hasError: boolean }> {
  state = { hasError: false }
  static getDerivedStateFromError() { return { hasError: true } }
  componentDidCatch(error: Error) {
    // Only auto-reload once for an actively navigated lazy route whose chunk hash went stale after a deploy.
    // Speculative hover/focus preloads catch their own errors and never reach this boundary.
    if (!isChunkLoadError(error)) return
    try {
      const last = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY) ?? 0)
      if (Date.now() - last > 30_000) {
        sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()))
        window.location.reload()
      }
    } catch {
      // Fall back to the manual reload UI below.
    }
  }
  componentDidUpdate(prevProps: { resetKey: string }) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false })
    }
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="page" style={{ display: 'grid', placeItems: 'center', minHeight: '45vh' }}>
          <Card className="not-found" role="alert">
            <h1>This page couldn&apos;t be loaded</h1>
            <p>A newer version of the portal may be available, or the network connection was interrupted.</p>
            <div className="not-found-actions">
              <Button type="button" onClick={() => window.location.reload()}>Reload page</Button>
            </div>
          </Card>
        </div>
      )
    }
    return this.props.children
  }
}

function RestoringSession() { return <div style={{ display: 'grid', placeItems: 'center', minHeight: '100vh' }}><LoadingState size={26}>Restoring your session…</LoadingState></div> }
function PageLoading() { return <div style={{ display: 'grid', placeItems: 'center', minHeight: '100vh' }}><LoadingState size={24}>Loading…</LoadingState></div> }
function RouteLoading() { return <div className="page" style={{ display: 'grid', placeItems: 'center', minHeight: '40vh' }}><LoadingState size={22}>Loading…</LoadingState></div> }
/** Every admin page: signed out, the visitor goes to sign-in with the page remembered, so sign-in can bring them back to it. */
function Guard() {
  const { session, loading } = useAuth()
  const location = useLocation()
  useEffect(() => {
    preloadRouteChunk(location.pathname === '/' ? '/dashboard' : location.pathname)
  }, [location.pathname])
  if (loading) return <RestoringSession />
  return session
    ? <Shell><RouteErrorBoundary resetKey={location.pathname}><Suspense fallback={<RouteLoading />}><Outlet /></Suspense></RouteErrorBoundary></Shell>
    : <Navigate to="/login" replace state={{ from: returnPointOf(location) }} />
}
/** Sign-in and password recovery: a signed-in administrator is sent on to the page they asked for, or the Dashboard. */
function GuestOnly() {
  const { session, loading } = useAuth()
  const location = useLocation()
  useEffect(() => {
    preloadRouteChunk(location.pathname)
  }, [location.pathname])
  if (loading) return <RestoringSession />
  return session
    ? <Navigate to={landingAfterSignIn(location.state)} replace />
    : <RouteErrorBoundary resetKey={location.pathname}><Suspense fallback={<PageLoading />}><Outlet /></Suspense></RouteErrorBoundary>
}
/** Unknown address. Signed in, it sits inside the sidebar layout; signed out, the only way forward is the login page. */
export function MissingRoute() {
  const { session, loading } = useAuth()
  if (loading) return <div style={{ display: 'grid', placeItems: 'center', minHeight: '100vh' }}><LoadingState size={26}>Restoring your session…</LoadingState></div>
  const card = (
    <Card className="not-found" role="region" aria-labelledby="not-found-title">
      <img src={logo} alt="" width={48} height={48} />
      <h1 id="not-found-title">Page not found</h1>
      <p>The requested administration page is unavailable. It may have moved, or the address may be mistyped.</p>
      <div className="not-found-actions">
        {session && <Link className="btn btn-primary btn-pill" to="/dashboard">Go to Dashboard</Link>}
        <Link className={`btn btn-pill ${session ? 'btn-subtle' : 'btn-primary'}`} to="/login">Back to Login</Link>
      </div>
    </Card>
  )
  if (session) return <Shell>{card}</Shell>
  return <div className="auth-page"><div className="ambient" />{card}</div>
}
function AppRoutes() { return <Routes><Route element={<GuestOnly />}><Route path="/login" element={<LoginRoute />} /><Route path="/forgot-password" element={<ForgotPasswordRoute />} /><Route path="/forgot-username" element={<ForgotUsernameRoute />} /></Route><Route path="/reset-password" element={<Navigate to="/forgot-password" replace />} /><Route path="/home" element={<Suspense fallback={null}><LandingRoute /></Suspense>} /><Route path={PRIVACY_PATH} element={<Suspense fallback={null}><PrivacyRoute /></Suspense>} /><Route element={<Guard />}><Route index element={<Navigate to="/dashboard" replace />} /><Route path="/dashboard" element={<DashboardRoute />} /><Route path="/analytics" element={<AnalyticsRoute />} /><Route path="/map-editor" element={<MapEditorRoute />} /><Route path="/locations" element={<LocationsRoute />} /><Route path="/users" element={<UsersRoute />} /><Route path="/profile" element={<ProfileRoute />} /><Route path="/system-logs" element={<LogsRoute />} /></Route><Route path="*" element={<MissingRoute />} /></Routes> }
/** The portal does not live on the landing host: send the visitor to the same address on the admin origin, as a full page load. */
function RedirectToAdmin() {
  const location = useLocation()
  useEffect(() => { window.location.replace(adminUrlFor(location)) }, [location])
  return null
}
/**
 * On the landing host (home.kumpas.live) `/` is the landing, `/privacy` the privacy notice, and every other path moves to the admin origin. That
 * branch sits outside AuthProvider, which asks the server for the session as soon as it mounts and would 401 on
 * every visit there. Anywhere else the portal runs as usual and the landing is the public `/home` page.
 */
export function App() {
  const { pathname } = useLocation()
  if (isLandingHost()) {
    if (pathname === '/') return <Suspense fallback={null}><LandingRoute /></Suspense>
    if (pathname === PRIVACY_PATH) return <Suspense fallback={null}><PrivacyRoute /></Suspense>
    return <RedirectToAdmin />
  }
  return <AuthProvider><AppRoutes /></AuthProvider>
}
