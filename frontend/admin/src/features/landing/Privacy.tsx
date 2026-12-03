import { usePublicPageChrome } from './publicPage'
import './landing.css'
import { isLandingHost } from './links'
import logo from './assets/kumpas-logo.webp'

/** Shown on the page and kept in step with the text below whenever it changes. */
export const PRIVACY_UPDATED = '3 December 2026'

/**
 * The public privacy notice. It lives beside the landing page because Google's OAuth consent screen for the
 * server backups ("Celeron Backups") links here, and that link must stay on a kumpas.live host.
 * Every statement must match what the code and servers actually do; update it when they change.
 */
export function Privacy() {
  usePublicPageChrome('Privacy · Kumpas')
  const home = isLandingHost() ? '/' : '/home'
  return (
    <div className="lp lp-legal-page">
      <header className="lp-legal-head">
        <div className="lp-container lp-legal-width">
          <a className="lp-brand" href={home}><img src={logo} alt="" width={26} height={34} /><span>Kumpas</span></a>
        </div>
      </header>
      <main className="lp-legal-main">
        <div className="lp-container lp-legal">
        <h1>Privacy</h1>
        <p className="lp-legal-updated">Last updated {PRIVACY_UPDATED}</p>
        <p>Kumpas is campus navigation for Isabela State University, Echague. This page explains what the Kumpas services keep about you, and why.</p>

        <h2>This website</h2>
        <p>You don't need an account to read it. It sets no cookies and runs no analytics or advertising scripts.</p>

        <h2>The Kumpas app</h2>
        <ul>
          <li>If you create an account, we keep your email address and when the account was made.</li>
          <li>When you choose a destination, we record which building or room you chose and when, linked to your account. We use these records to count which places people look for, so staff know which places to keep accurate.</li>
        </ul>

        <h2>The admin portal</h2>
        <ul>
          <li>Staff accounts hold a username and email address.</li>
          <li>Signing in sets one cookie that keeps you signed in. It is used for nothing else.</li>
          <li>Changes staff make are recorded in an activity log with their username.</li>
          <li>Repeated failed account-recovery attempts are recorded for a while to stop abuse.</li>
        </ul>

        <h2>Server backups</h2>
        <p>Every night the Kumpas server backs up its database exports and its own configuration to the project owner's Google Drive, using an app called Celeron Backups.</p>
        <ul>
          <li>Backups are encrypted on the server before they are uploaded, so Google cannot read them.</li>
          <li>Celeron Backups can only see the files it created. It cannot open any other file in that Drive.</li>
          <li>Only the Kumpas server signs in to it. Backups are kept for up to 12 months.</li>
        </ul>

        <h2>Who else handles data</h2>
        <p>We don't sell data or show ads. These services handle it for us:</p>
        <ul>
          <li><strong>Cloudflare</strong> delivers our websites.</li>
          <li><strong>Supabase</strong> hosts the Kumpas database.</li>
          <li><strong>Google Drive</strong> stores the encrypted backups.</li>
        </ul>

        <h2>Changes</h2>
        <p>If what we keep changes, we update this page and the date at the top.</p>
        </div>
      </main>
      <footer className="lp-legal-foot">
        <div className="lp-container lp-legal-width">
          <span>© {new Date().getFullYear()} Kumpas</span>
          <a href={home}>Back to Kumpas</a>
        </div>
      </footer>
    </div>
  )
}
