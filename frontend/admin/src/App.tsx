import { lazy, Suspense, useEffect } from 'react'
import { Profile } from './features/profile/Profile'
import { Link, Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom'
import { Shell } from './components/Shell'
import { Card, LoadingState } from './components/UI'
import logo from './assets/figma/brand/kumpas-logo.png'
import { AuthProvider, useAuth } from './features/auth/AuthContext'
import { Login } from './features/auth/AuthPages'
import { ForgotPassword } from './features/auth/ForgotPassword'
import { ForgotUsername } from './features/auth/ForgotUsername'
import { Dashboard } from './features/dashboard/Dashboard'
import { AnalyticsPage } from './features/analytics/AnalyticsPage'
import { Locations } from './features/locations/Locations'
import { MapEditor } from './features/map/MapEditor'
import { Users } from './features/users/Users'
import { Logs } from './features/logs/Logs'
import { PRIVACY_PATH, adminUrlFor, isLandingHost } from './features/landing/links'
import { landingAfterSignIn, returnPointOf } from './features/auth/returnPath'

/** The public landing page is its own chunk: admins who go straight to a page never download its map and screenshots. */
const Landing = lazy(() => import('./features/landing/Landing').then(m => ({ default: m.Landing })))
const Privacy = lazy(() => import('./features/landing/Privacy').then(m => ({ default: m.Privacy })))

function RestoringSession() { return <div style={{ display: 'grid', placeItems: 'center', minHeight: '100vh' }}><LoadingState size={26}>Restoring your session…</LoadingState></div> }
/** Every admin page: signed out, the visitor goes to sign-in with the page remembered, so sign-in can bring them back to it. */
function Guard() { const { session, loading } = useAuth(); const location = useLocation(); if (loading) return <RestoringSession />; return session ? <Shell><Outlet /></Shell> : <Navigate to="/login" replace state={{ from: returnPointOf(location) }} /> }
/** Sign-in and password recovery: a signed-in administrator is sent on to the page they asked for, or the Dashboard. */
function GuestOnly() { const { session, loading } = useAuth(); const location = useLocation(); if (loading) return <RestoringSession />; return session ? <Navigate to={landingAfterSignIn(location.state)} replace /> : <Outlet /> }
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
function AppRoutes() { return <Routes><Route element={<GuestOnly />}><Route path="/login" element={<Login />} /><Route path="/forgot-password" element={<ForgotPassword />} /><Route path="/forgot-username" element={<ForgotUsername />} /></Route><Route path="/reset-password" element={<Navigate to="/forgot-password" replace />} /><Route path="/home" element={<Suspense fallback={null}><Landing /></Suspense>} /><Route path={PRIVACY_PATH} element={<Suspense fallback={null}><Privacy /></Suspense>} /><Route element={<Guard />}><Route index element={<Navigate to="/dashboard" replace />} /><Route path="/dashboard" element={<Dashboard />} /><Route path="/analytics" element={<AnalyticsPage />} /><Route path="/map-editor" element={<MapEditor />} /><Route path="/locations" element={<Locations />} /><Route path="/users" element={<Users />} /><Route path="/profile" element={<Profile />} /><Route path="/system-logs" element={<Logs />} /></Route><Route path="*" element={<MissingRoute />} /></Routes> }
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
    if (pathname === '/') return <Suspense fallback={null}><Landing /></Suspense>
    if (pathname === PRIVACY_PATH) return <Suspense fallback={null}><Privacy /></Suspense>
    return <RedirectToAdmin />
  }
  return <AuthProvider><AppRoutes /></AuthProvider>
}
