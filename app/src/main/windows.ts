import { BrowserWindow, type WebContents } from 'electron'

/**
 * The window a request is about: the one whose page sent it, else the focused one, else the first
 * one on screen. The focused window alone is not enough: there may be none (a menu click or a test
 * while another program has focus), and the first of all windows can be a hidden window that is
 * printing or making a PDF (print.ts), which must never be chosen.
 */
export function appWindow(sender?: WebContents): BrowserWindow | undefined {
  const own = sender ? BrowserWindow.fromWebContents(sender) : null
  return own ?? BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.isVisible())
}
