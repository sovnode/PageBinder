import { shell } from 'electron'
import { appendFileSync } from 'node:fs'
import { canOpenAddress } from '../shared/linkAddress'

/**
 * Open a link's address in the default browser or mail program: web pages (http, https) and email
 * addresses (mailto) only, checked here again whatever the page asked, so a link can never start a
 * program or open a file. Returns whether the address was opened.
 *
 * Test seam: with PAGEBINDER_TEST_OPENED_LINKS=<file>, each address is added to that file, one per
 * line, instead of being opened, so automated tests never start a browser or mail program.
 */
export async function openLink(href: unknown): Promise<boolean> {
  if (!canOpenAddress(href)) return false
  const record = process.env['PAGEBINDER_TEST_OPENED_LINKS']
  try {
    if (record) appendFileSync(record, `${href}\n`)
    else await shell.openExternal(href)
    return true
  } catch {
    return false
  }
}
