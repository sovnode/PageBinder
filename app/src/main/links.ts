import { shell } from 'electron'
import { appendFileSync } from 'node:fs'
import { openableAddress } from '../shared/linkAddress'

/**
 * Open a link's address in the default browser or mail program: web pages (http, https) and email
 * addresses (mailto) only, checked here again whatever the page asked, so a link can never start a
 * program or open a file. A space inside a pasted address goes as %20, as a browser sends it (see
 * openableAddress). Returns whether the address was opened.
 *
 * Test seam: with PAGEBINDER_TEST_OPENED_LINKS=<file>, each address is added to that file, one per
 * line, instead of being opened, so automated tests never start a browser or mail program.
 */
export async function openLink(href: unknown): Promise<boolean> {
  const url = openableAddress(href)
  if (!url) return false
  const record = process.env['PAGEBINDER_TEST_OPENED_LINKS']
  try {
    if (record) appendFileSync(record, `${url}\n`)
    else await shell.openExternal(url)
    return true
  } catch {
    return false
  }
}
