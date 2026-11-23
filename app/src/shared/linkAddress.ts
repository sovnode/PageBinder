/**
 * Addresses for links: what the link dialog accepts, and what PageBinder opens. A link goes to a web
 * page (http, https) or an email address (mailto) and nowhere else, so a link can never start a
 * program, open a file, or run a script. Used by the page (the link dialog, the right-click menu, the
 * hover tip) and by the main process, which checks again before it opens anything.
 */

export type AddressCheck = { ok: true; href: string } | { ok: false; message: string }

/** One or more host name labels and a top-level domain of letters ("example.com", "www.bücher.de"). */
const HOST = String.raw`(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+\p{L}{2,}`
const PORT_AND_PATH = String.raw`(?::\d{1,5})?(?:[/?#]\S*)?`
const BARE_HOST = new RegExp(`^${HOST}${PORT_AND_PATH}$`, 'iu')
const BARE_IP = new RegExp(String.raw`^\d{1,3}(?:\.\d{1,3}){3}${PORT_AND_PATH}$`, 'u')
const WWW = /^www\.[^\s/?#]+\S*$/i
const EMAIL = new RegExp(`^[^\\s@/:?#]+@${HOST}$`, 'iu')
const WEB_OR_MAIL = /^(?:https?:\/\/|mailto:)/i
const ANY_SCHEME = /^[a-z][a-z0-9+.-]*:/i

export const ADDRESS_MESSAGES = {
  empty: 'Type the address the link goes to.',
  spaces: 'An address cannot contain spaces.',
  scheme: 'A link can go to a web page (http, https) or an email address (mailto) only.',
  unknown: 'That is not a web or email address. Type one such as www.example.com or name@example.com.'
} as const

/**
 * The address typed in the link dialog, as the link will hold it. Web and email addresses written in
 * full are kept as typed; "www.example.com" and "example.com/page" get https://, and "name@example.com"
 * gets mailto:. Anything else is refused, with a one-line reason.
 */
export function normaliseAddress(input: string): AddressCheck {
  const s = input.trim()
  if (!s) return { ok: false, message: ADDRESS_MESSAGES.empty }
  if (/\s/u.test(s)) return { ok: false, message: ADDRESS_MESSAGES.spaces }
  if (/^(?:https?|mailto):/i.test(s)) return opens(s)
  if (EMAIL.test(s)) return opens(`mailto:${s}`)
  // Before the scheme check: "example.com:8080/page" starts with what looks like a scheme.
  if (WWW.test(s) || BARE_HOST.test(s) || BARE_IP.test(s)) return opens(`https://${s}`)
  if (ANY_SCHEME.test(s)) return { ok: false, message: ADDRESS_MESSAGES.scheme }
  return { ok: false, message: ADDRESS_MESSAGES.unknown }
}

/**
 * Accepted only when PageBinder opens it as it is, so the dialog never makes a link that cannot be
 * opened ("example.com:99999", "999.1.1.1", a control character).
 */
function opens(href: string): AddressCheck {
  return openableAddress(href) === href ? { ok: true, href } : { ok: false, message: ADDRESS_MESSAGES.unknown }
}

/**
 * A press that opens the link under it, as in Microsoft Office: Ctrl+click, or Cmd+click on macOS
 * (where Ctrl+click is a right-click). The left button only.
 */
export function isOpenClick(e: { button: number; ctrlKey: boolean; metaKey: boolean }, mac: boolean): boolean {
  return e.button === 0 && (mac ? e.metaKey : e.ctrlKey)
}

/** Whether the key that turns a click into Open link is held (for the hand pointer over links). */
export function openKeyHeld(e: { ctrlKey: boolean; metaKey: boolean }, mac: boolean): boolean {
  return mac ? e.metaKey : e.ctrlKey
}

/** The second line of a link's hover tip, under its address. */
export function linkTipHint(href: unknown, mac: boolean): string {
  return canOpenAddress(href) ? `${mac ? 'Cmd' : 'Ctrl'}+click to open` : 'This link cannot be opened from PageBinder.'
}

/**
 * Whether PageBinder opens this link's address: a web address with a host, or an email address.
 * Links pasted from elsewhere or kept from older pages can hold anything (another scheme, a path
 * relative to some web page), and those are not opened.
 */
export function canOpenAddress(href: unknown): href is string {
  return openableAddress(href) !== null
}

/**
 * The address PageBinder opens for a link, or null when it opens none (see canOpenAddress). Links
 * pasted from web pages and email can hold line breaks and spaces ("mailto:…?subject=Order enquiry"),
 * which browsers accept: as they do, line breaks and tabs are dropped, spaces around the address
 * trimmed, and a space inside it written as %20. Any other address is opened as the link holds it.
 */
export function openableAddress(href: unknown): string | null {
  if (typeof href !== 'string') return null
  const s = href.replace(/[\t\n\r]/g, '').trim().replace(/ /g, '%20')
  if (!s || /[\s\u0000-\u001f\u007f]/u.test(s) || !WEB_OR_MAIL.test(s)) return null
  try {
    const url = new URL(s)
    if (url.protocol === 'mailto:') return url.pathname.length > 0 ? s : null
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname.length > 0 ? s : null
  } catch {
    return null
  }
}

const WORD_CHAR = /[\p{L}\p{M}\p{N}_]/u
const APOSTROPHE = /['’]/u

/**
 * The word in this text that touches this offset (a word character just before or just after it),
 * as start and end offsets, or null. An apostrophe between letters belongs to the word ("don't").
 * Add link with nothing highlighted links the word at the caret, as Word does, rather than putting
 * the address in the middle of it.
 */
export function wordBounds(text: string, offset: number): { start: number; end: number } | null {
  const isWord = (i: number): boolean => {
    const c = text[i]
    if (c === undefined) return false
    if (WORD_CHAR.test(c)) return true
    return APOSTROPHE.test(c) && WORD_CHAR.test(text[i - 1] ?? '') && WORD_CHAR.test(text[i + 1] ?? '')
  }
  if (offset < 0 || offset > text.length || (!isWord(offset - 1) && !isWord(offset))) return null
  let start = offset
  while (start > 0 && isWord(start - 1)) start -= 1
  let end = offset
  while (end < text.length && isWord(end)) end += 1
  return { start, end }
}
