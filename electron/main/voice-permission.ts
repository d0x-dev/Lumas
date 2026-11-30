import type { BrowserWindow, Session } from 'electron'
import { APP_ORIGIN } from './protocol'

export function allowVoiceMicrophone(session: Session, getWindow: () => BrowserWindow | null, devUrl?: string) {
  const trusted = (url: string) => url === APP_ORIGIN || url.startsWith(APP_ORIGIN + '/') ||
    Boolean(devUrl && (url === new URL(devUrl).origin || url.startsWith(new URL(devUrl).origin + '/')))
  session.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(contents === getWindow()?.webContents && permission === 'media' && details.isMainFrame &&
      trusted(details.requestingUrl) && 'mediaTypes' in details && details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio')
  })
  session.setPermissionCheckHandler((contents, permission, origin, details) =>
    contents === getWindow()?.webContents && permission === 'media' && trusted(origin) && details.mediaType === 'audio')
}
