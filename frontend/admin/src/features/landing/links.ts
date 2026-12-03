/** Where the landing page sends people. Kept free of React so App.tsx can use it without loading the lazy landing chunk. */

/** The web app. This is the one place to change it; the QR in campusMap.ts encodes it too and must be regenerated. */
export const WEB_APP_URL = 'https://www.kumpas.live'
export const WEB_APP_HOST = new URL(WEB_APP_URL).host
export const APK_URL = 'https://github.com/softeng-isucamp/isu-camp-app/releases/latest/download/app-release.apk'

/** The host that holds the admin session cookie and serves the portal. */
export const ADMIN_ORIGIN = 'https://admin.kumpas.live'
export const ADMIN_LOGIN_URL = `${ADMIN_ORIGIN}/login`

/** The landing page's own host, served by the same container as the portal. kumpas.live and www are not touched. */
export const LANDING_HOST = 'home.kumpas.live'

/**
 * True on the landing host. There `/` is the landing and every other path belongs to the portal, which lives on
 * the admin host. Everywhere else (the admin host, localhost, previews) the landing is reachable at `/home`.
 */
export function isLandingHost(hostname: string = typeof window === 'undefined' ? '' : window.location.hostname): boolean {
  // A fully qualified name may end in one dot; DNS names are case-insensitive.
  return hostname.toLowerCase().replace(/\.$/, '') === LANDING_HOST
}

/** Same path, query and hash on the admin origin. */
export const adminUrlFor = (location: { pathname: string; search: string; hash: string }) => `${ADMIN_ORIGIN}${location.pathname}${location.search}${location.hash}`

/** The public privacy notice, on every host. Google's OAuth consent screen for the server backups links to it on the landing host. */
export const PRIVACY_PATH = '/privacy'
