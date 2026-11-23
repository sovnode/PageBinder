import { describe, it, expect } from 'vitest'
import { ADDRESS_MESSAGES, canOpenAddress, isOpenClick, linkTipHint, normaliseAddress, openableAddress, openKeyHeld, wordBounds } from '../src/shared/linkAddress'

const accepted = (input: string): string => {
  const r = normaliseAddress(input)
  if (!r.ok) throw new Error(`refused "${input}": ${r.message}`)
  return r.href
}
const refused = (input: string): string => {
  const r = normaliseAddress(input)
  if (r.ok) throw new Error(`accepted "${input}" as ${r.href}`)
  return r.message
}

describe('the address typed in the link dialog', () => {
  it('keeps web and email addresses written in full as they are typed, after trimming', () => {
    expect(accepted('https://example.com/page?a=1#top')).toBe('https://example.com/page?a=1#top')
    expect(accepted('  http://example.com  ')).toBe('http://example.com')
    expect(accepted('HTTPS://Example.com/Path')).toBe('HTTPS://Example.com/Path')
    expect(accepted('mailto:someone@example.com')).toBe('mailto:someone@example.com')
    expect(accepted('MailTo:someone@example.com?subject=Hello%20there')).toBe('MailTo:someone@example.com?subject=Hello%20there')
  })

  it('gives a web address without its scheme https://', () => {
    expect(accepted('www.example.com')).toBe('https://www.example.com')
    expect(accepted('www.example')).toBe('https://www.example')
    expect(accepted('example.com')).toBe('https://example.com')
    expect(accepted('example.com/page')).toBe('https://example.com/page')
    expect(accepted('docs.example.co.uk/a/b?c=d#e')).toBe('https://docs.example.co.uk/a/b?c=d#e')
    expect(accepted('example.com:8080/status')).toBe('https://example.com:8080/status')
    expect(accepted('192.168.1.20/admin')).toBe('https://192.168.1.20/admin')
    expect(accepted('bücher.de')).toBe('https://bücher.de')
  })

  it('gives a plain email address mailto:', () => {
    expect(accepted('someone@example.com')).toBe('mailto:someone@example.com')
    expect(accepted('first.last+tag@mail.example.org')).toBe('mailto:first.last+tag@mail.example.org')
  })

  it('refuses anything else, with a one-line reason', () => {
    expect(refused('')).toBe(ADDRESS_MESSAGES.empty)
    expect(refused('   ')).toBe(ADDRESS_MESSAGES.empty)
    expect(refused('example.com/a page')).toBe(ADDRESS_MESSAGES.spaces)
    expect(refused('https://example.com/a b')).toBe(ADDRESS_MESSAGES.spaces)
    for (const other of ['javascript:alert(1)', 'JavaScript:void(0)', 'file:///C:/Users/x.txt', 'data:text/html,<b>x</b>', 'ftp://example.com/file', 'tel:+15551234567', 'vbscript:x', 'localhost:3000']) {
      expect(refused(other)).toBe(ADDRESS_MESSAGES.scheme)
    }
    for (const junk of ['hello', 'v1.5', '1.5', '//example.com', 'https://', 'http:example.com', 'mailto:', '@example.com', 'example.c']) {
      expect(refused(junk)).toBe(ADDRESS_MESSAGES.unknown)
    }
    for (const message of Object.values(ADDRESS_MESSAGES)) expect(message).not.toMatch(/\n/)
  })

  // Each looks like a web or email address at first sight, but is not one a browser can open.
  const notOpenable = ['www.a:b', 'example.com:99999', 'www.example.com:65536', '999.1.1.1', '192.168.1.300', 'www.example.com:80x', 'www.javascript:alert(1)', 'www.exa\u0000mple.com', 'example.com/\u0001', 'some\u0007one@example.com']

  it('refuses an address that would make a link PageBinder cannot open', () => {
    for (const input of notOpenable) expect(refused(input)).toBe(ADDRESS_MESSAGES.unknown)
  })

  it('makes only addresses PageBinder will open', () => {
    for (const input of ['www.example.com', 'example.com/page', 'someone@example.com', 'https://example.com', 'mailto:a@b.cc', 'HTTP://EXAMPLE.COM', 'example.com:8080/status', '192.168.1.20/admin', ...notOpenable]) {
      const r = normaliseAddress(input)
      if (r.ok) expect(canOpenAddress(r.href)).toBe(true)
    }
  })
})

describe('which links PageBinder opens', () => {
  it('opens web pages with a host and email addresses', () => {
    expect(canOpenAddress('https://example.com')).toBe(true)
    expect(canOpenAddress('http://example.com/a?b#c')).toBe(true)
    expect(canOpenAddress('HTTPS://EXAMPLE.COM')).toBe(true)
    expect(canOpenAddress('mailto:someone@example.com')).toBe(true)
  })

  it('opens nothing else that old or pasted pages can hold', () => {
    for (const href of ['', ' ', 'javascript:alert(1)', ' javascript:alert(1)', 'java\nscript:alert(1)', 'file:///C:/x.txt', 'ftp://example.com/f', 'tel:123', 'data:text/plain,x', '/relative/page', 'page.html', 'www.example.com', 'https://', 'mailto:', 'mailto: ', 'https://exa mple.com', 'https://exa\u0000mple.com', 'https://example.com/\u0001', 'https://example.com/\u00a0x']) {
      expect(canOpenAddress(href)).toBe(false)
      expect(openableAddress(href)).toBeNull()
    }
    expect(canOpenAddress(null)).toBe(false)
    expect(canOpenAddress(undefined)).toBe(false)
    expect(canOpenAddress(42)).toBe(false)
  })

  it('opens a pasted address with spaces or line breaks in it as a browser does', () => {
    // Links pasted from web pages and email often hold them; a browser drops the line breaks and the
    // spaces around the address, and writes a space inside it as %20.
    expect(canOpenAddress('mailto:info@example.com?subject=Order enquiry')).toBe(true)
    expect(openableAddress('mailto:info@example.com?subject=Order enquiry')).toBe('mailto:info@example.com?subject=Order%20enquiry')
    expect(openableAddress('https://example.com/a b')).toBe('https://example.com/a%20b')
    expect(openableAddress(' https://example.com ')).toBe('https://example.com')
    expect(openableAddress('https://example.com/long/\r\n  path')).toBe('https://example.com/long/%20%20path')
    expect(openableAddress('https://example.com\n')).toBe('https://example.com')
    // Any other address is opened exactly as the link holds it.
    expect(openableAddress('https://example.com/page?a=1#top')).toBe('https://example.com/page?a=1#top')
    expect(openableAddress('mailto:someone@example.com')).toBe('mailto:someone@example.com')
  })
})

describe('Ctrl+click, as in Microsoft Office', () => {
  const press = (button: number, ctrlKey: boolean, metaKey: boolean): { button: number; ctrlKey: boolean; metaKey: boolean } => ({ button, ctrlKey, metaKey })
  it('opens with Ctrl+click on Windows and Linux, and Cmd+click on macOS', () => {
    expect(isOpenClick(press(0, true, false), false)).toBe(true)
    expect(isOpenClick(press(0, false, true), true)).toBe(true)
  })
  it('never opens on a plain click, another button, or the other platform key', () => {
    expect(isOpenClick(press(0, false, false), false)).toBe(false)
    expect(isOpenClick(press(0, false, false), true)).toBe(false)
    expect(isOpenClick(press(0, false, true), false)).toBe(false)
    // On macOS Ctrl+click is a right-click.
    expect(isOpenClick(press(0, true, false), true)).toBe(false)
    expect(isOpenClick(press(1, true, false), false)).toBe(false)
    expect(isOpenClick(press(2, true, false), false)).toBe(false)
  })
  it('shows the hand for the same key', () => {
    expect(openKeyHeld({ ctrlKey: true, metaKey: false }, false)).toBe(true)
    expect(openKeyHeld({ ctrlKey: false, metaKey: true }, true)).toBe(true)
    expect(openKeyHeld({ ctrlKey: false, metaKey: true }, false)).toBe(false)
    expect(openKeyHeld({ ctrlKey: true, metaKey: false }, true)).toBe(false)
  })
  it('names the key in the hover tip, or says the link does not open', () => {
    expect(linkTipHint('https://example.com', false)).toBe('Ctrl+click to open')
    expect(linkTipHint('mailto:a@b.cc', true)).toBe('Cmd+click to open')
    expect(linkTipHint('ftp://example.com/f', false)).toBe('This link cannot be opened from PageBinder.')
  })
})

describe('the word Add link takes when nothing is highlighted, as Word does', () => {
  const word = (text: string, offset: number): string | null => {
    const w = wordBounds(text, offset)
    return w ? text.slice(w.start, w.end) : null
  }
  it('takes the whole word around the caret', () => {
    expect(word('Plain words only.', 2)).toBe('Plain')
    expect(word('Plain words only.', 8)).toBe('words')
    expect(wordBounds('Plain words only.', 8)).toEqual({ start: 6, end: 11 })
  })
  it('takes a word the caret touches at its start or end', () => {
    expect(word('Plain words only.', 0)).toBe('Plain')
    expect(word('Plain words only.', 5)).toBe('Plain')
    expect(word('Plain words only.', 16)).toBe('only')
  })
  it('takes nothing in spaces or punctuation', () => {
    expect(word('Plain  words', 6)).toBeNull()
    expect(word('Caret goes here: ', 17)).toBeNull()
    expect(word('', 0)).toBeNull()
    expect(word('a', 5)).toBeNull()
  })
  it('keeps letters with accents, numbers, and apostrophes inside a word', () => {
    expect(word('Visit café 2025 now', 8)).toBe('café')
    expect(word('Visit café 2025 now', 13)).toBe('2025')
    expect(word("don't stop", 2)).toBe("don't")
    expect(word('don’t stop', 4)).toBe('don’t')
    expect(word("the dogs' bowl", 6)).toBe('dogs')
  })
  it('stops at characters that stand for something else in the text', () => {
    expect(wordBounds('foo￼bar', 2)).toEqual({ start: 0, end: 3 })
    expect(word('foo￼bar', 3)).toBe('foo')
    expect(wordBounds('foo￼bar', 5)).toEqual({ start: 4, end: 7 })
    expect(word('￼￼', 1)).toBeNull()
  })
})
