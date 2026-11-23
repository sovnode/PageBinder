/// <reference lib="dom" />
/**
 * Phase 3 and formatting checks through the real Electron window.
 *   npx tsx scripts/e2e-phase3.ts
 */
import { _electron as electron, type Page } from 'playwright'
import { useApp, saveViaMenu } from './e2e-save'
import { waitForNewTable } from './e2e-editor'
import { promises as fs } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createNotebook } from '../src/main/storage/notebook'
import { createSection } from '../src/main/storage/section'
import { createPage, savePage } from '../src/main/storage/page'
import type { PageDoc } from '../src/shared/types'

async function newBox(page: Page, x: number, y: number): Promise<void> {
  await page.locator('.canvas').click({ button: 'right', position: { x, y } })
  await page.locator('.context-item', { hasText: /^Text box$/ }).click()
  // The new box takes focus a moment after it appears.
  await page.waitForTimeout(250)
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERT: ${msg}`)
}
const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
// The caret to the start or end of its line. On macOS Home and End scroll the page instead.
const lineStart = process.platform === 'darwin' ? 'Meta+ArrowLeft' : 'Home'
const lineEnd = process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End'
async function save(page: Page): Promise<void> {
  await saveViaMenu(page)
}

async function main(): Promise<void> {
  const base = join(tmpdir(), `pagebinder-e2e3-${Date.now()}`)
  await fs.mkdir(base, { recursive: true })
  const root = await createNotebook(base, 'Phase 3 notebook')
  const sec = await createSection(root, '', 'Files', '#1D9E75')
  const rel = (await createPage(root, sec, 'Attachments')).relPath
  // A page of text in several looks, for the ribbon following the caret (step 8). The second
  // paragraph has a font and a size the ribbon's lists lack, as text pasted from elsewhere can; the
  // third has Calibri written the way Outlook writes it.
  const ribbonPage = await createPage(root, sec, 'Ribbon')
  const run = (text: string, marks: object[] = []): object => ({ type: 'text', text, ...(marks.length ? { marks } : {}) })
  const look = (fontFamily: string, fontSize: string): object => ({ type: 'textStyle', attrs: { fontFamily, fontSize } })
  const para = (...content: object[]): object => ({ type: 'paragraph', content })
  await savePage(root, ribbonPage.relPath, {
    ...ribbonPage.doc,
    objects: [
      { kind: 'text', id: 'ribbon-a', x: 96, y: 200, width: 560, content: { type: 'doc', content: [para(run('Calibri fifteen bold', [{ type: 'bold' }, look('Calibri, "Segoe UI", sans-serif', '15px')]), run(' then plain words '), run('Georgia eighteen italic', [{ type: 'italic' }, look('Georgia, serif', '18px')])), para(run('Pasted in another font', [look('Aptos, sans-serif', '11pt')])), para(run('Outlook wrote this Calibri', [look('"Calibri",sans-serif', '14px')]))] } },
      { kind: 'text', id: 'ribbon-b', x: 96, y: 420, width: 560, content: { type: 'doc', content: [para(run('Courier twelve underlined', [{ type: 'underline' }, look('"Courier New", Courier, monospace', '12px')]))] } }
    ]
  })
  // A page with links saved the way 1.2.5 saved them, for step 9: one with part of its text bold,
  // and one that ends its paragraph.
  const linksPage = await createPage(root, sec, 'Links')
  const imported = 'https://example.com/imported'
  const linked = (href: string): object => ({ type: 'link', attrs: { href, target: '_blank', rel: 'noopener noreferrer nofollow', class: null, title: null } })
  await savePage(root, linksPage.relPath, {
    ...linksPage.doc,
    objects: [
      { kind: 'text', id: 'links-a', x: 96, y: 200, width: 560, content: { type: 'doc', content: [para(run('Before '), run('Imported ', [linked(imported)]), run('link', [linked(imported), { type: 'bold' }]), run(' after.')), para(run('Plain words only.')), para(run('Ends with '), run('Last link', [linked('https://example.com/last')]))] } }
    ]
  })
  // A page for making and opening links (step 9b): text in several looks, a link to edit, two links
  // side by side, a link PageBinder does not open, and a table.
  const makerPage = await createPage(root, sec, 'Link maker')
  const cellOf = (text: string): object => ({ type: 'tableCell', content: [para(run(text))] })
  await savePage(root, makerPage.relPath, {
    ...makerPage.doc,
    objects: [
      {
        kind: 'text',
        id: 'make-a',
        x: 96,
        y: 120,
        width: 560,
        content: {
          type: 'doc',
          content: [
            para(run('Make '), run('bold words', [{ type: 'bold' }]), run(' here.')),
            para(run('Second line.')),
            para(run('Caret goes here:')),
            para(run('Edit '), run('Old site', [linked('https://example.com/old')]), run(' end.')),
            para(run('Pair '), run('Alpha', [linked('https://example.com/alpha')]), run(' with '), run('Beta', [linked('https://example.com/beta')]), run(' done.')),
            para(run('Fetch '), run('FTP copy', [linked('ftp://example.com/file.txt')]), run(' there.'))
          ]
        }
      },
      { kind: 'text', id: 'make-t', x: 96, y: 400, width: 480, content: { type: 'doc', content: [{ type: 'table', content: [{ type: 'tableRow', content: [cellOf('Cell text'), cellOf('Other cell')] }] }, { type: 'paragraph' }] } },
      // A link pasted from a web page or an email whose address holds a space, as browsers open them.
      { kind: 'text', id: 'make-m', x: 96, y: 520, width: 480, content: { type: 'doc', content: [para(run('Write to '), run('Order desk', [linked('mailto:orders@example.com?subject=Order enquiry')]), run(' today.'))] } }
    ]
  })
  // Test seam: the addresses PageBinder would open in the browser or mail program, one per line.
  const openedFile = join(base, 'opened-links.txt')
  const shots = process.env['E2E_SHOTS'] ?? base
  await fs.mkdir(shots, { recursive: true })
  const step = (s: string): void => {
    process.stdout.write(`  ✓ ${s}\n`)
  }
  const html = (): Promise<string> => fs.readFile(join(root, rel, 'page.html'), 'utf8')
  const doc = async (): Promise<PageDoc> => JSON.parse(await fs.readFile(join(root, rel, 'page.json'), 'utf8')) as PageDoc

  // Files to attach through the (test-seamed) picker.
  const eml = join(base, 'Ridge Road quote.eml')
  await fs.writeFile(eml, 'From: Sam Rivers <sam@example.com>\r\nSubject: Ridge Road quote\r\nDate: Mon, 14 Sep 2026 09:42:11 +0000\r\n\r\nPlease find the quote attached.\r\n')
  // Windows cannot hold ':' or '?' in a file name, so there the awkward name uses what it does
  // allow and the app still cleans up (a double space, a space before the extension).
  const awkward = process.platform === 'win32' ? 'RE  field notes day 1 .txt' : 'RE: field notes day 1?.txt'
  const txt = join(base, awkward)
  await fs.writeFile(txt, 'x'.repeat(4096))

  const app = await electron.launch({
    args: [resolve(process.env['E2E_OUT'] ?? 'out-e2e', 'main/index.js'), `--user-data-dir=${join(tmpdir(), 'pagebinder-e2e-userdata')}`],
    cwd: resolve('.'),
    env: { ...process.env, PAGEBINDER_OPEN: root, PAGEBINDER_TEST_PICK_FILES: `${eml}\n${txt}`, PAGEBINDER_TEST_OPENED_LINKS: openedFile }
  })
  const page = await app.firstWindow()
  useApp(app)
  await page.waitForSelector('.section-tabs')

  // 1. Page number shows in the editor, lower right of the sheet.
  const num = page.locator('.page-number')
  assert((await num.count()) === 1 && (await num.textContent()) === 'Page 1 of 1', 'page number drawn on the sheet')
  const numBox = (await num.boundingBox())!
  const paperBox = (await page.locator('.paper').boundingBox())!
  assert(numBox.y > paperBox.y + paperBox.height * 0.9 && numBox.x + numBox.width > paperBox.x + paperBox.width * 0.7, 'page number sits in the lower right corner')
  step('page numbers appear in the editor where they will print')

  // 2. Text formatting: font, size, colour, highlight, underline, alignment.
  await page.locator('.text-container .tiptap').first().click()
  await page.keyboard.type('Formatted line')
  await page.waitForTimeout(150)
  await page.keyboard.press(`${mod}+a`)
  await page.waitForTimeout(150)
  await page.locator('.tb-select.font').selectOption('Georgia, serif')
  await page.waitForTimeout(150)
  await page.locator('.tb-select.size').selectOption('18')
  await page.waitForTimeout(150)
  await page.locator('.tb.color[title="Text colour"]').click()
  await page.locator('.context-swatches.grid button[aria-label="Colour #a32d2d"]').click()
  await page.locator('.tb.color[title="Highlight"]').click()
  await page.locator('.context-swatches.grid button[aria-label="Colour #fac775"]').click()
  await page.locator('.tb.underline').click()
  await page.locator('.tb[title="Center"]').click()
  await save(page)
  const j = JSON.stringify((await doc()).objects)
  assert(j.includes('"fontFamily":"Georgia, serif"'), `font family saved: ${j.slice(0, 700)}`)
  assert(j.includes('"fontSize":"18px"'), 'font size saved')
  assert(j.includes('"color":"#a32d2d"'), 'text colour saved')
  assert(j.includes('"backgroundColor":"#fac775"'), 'highlight saved')
  assert(j.includes('"type":"underline"'), 'underline saved')
  assert(j.includes('"textAlign":"center"'), 'alignment saved')
  const h = await html()
  assert(h.includes('font-family: Georgia, serif') && h.includes('background-color: #fac775') && h.includes('text-align: center'), 'formatting rendered in page.html')
  step('font, size, colour, highlight, underline, and alignment are saved and rendered')

  // The four alignment buttons: each one saves and prints. None is shown as selected (the user
  // asked for no highlight on these buttons).
  assert((await page.locator('.tb.tb-icon:not(.painter) svg').count()) === 4, 'four alignment buttons, each with a drawn symbol')
  for (const [title, value] of [['Justify', 'justify'], ['Align right', 'right'], ['Align left', 'left'], ['Center', 'center']] as const) {
    await page.locator(`.tb[title="${title}"]`).click()
    await save(page)
    assert(JSON.stringify((await doc()).objects).includes(`"textAlign":"${value}"`) && (await html()).includes(`text-align: ${value}`), `${title} is saved and rendered in page.html`)
    assert((await page.locator('.tb.tb-icon.active:not(.painter)').count()) === 0, `no alignment button is highlighted after ${title}`)
  }
  step('Align left, Center, Align right, and Justify each save and print, with no highlight')

  // Highlighted text is unhighlighted by a click anywhere outside its text box: clear space, or
  // another object (here a second text box's frame).
  const highlightFirstBox = async (): Promise<void> => {
    await page.locator('.canvas .tiptap p').first().click()
    await page.waitForFunction(() => {
      const ed = (document.querySelector('.canvas .tiptap') as HTMLElement & { editor?: { state: { selection: { empty: boolean } } } }).editor
      return !!ed && ed.state.selection.empty
    })
    await page.keyboard.press(`${mod}+a`)
    await page.waitForFunction(() => (window.getSelection()?.toString() ?? '') !== '')
  }
  const leftOver = async (): Promise<string> => {
    await page.waitForTimeout(150)
    return page.evaluate(() => window.getSelection()?.toString() ?? '')
  }
  await highlightFirstBox()
  // Clear space on the paper itself: with the page centred, the page area beside the paper is narrower.
  await page.locator('.canvas').click({ position: { x: 780, y: 900 } })
  const afterSpace = await leftOver()
  assert(afterSpace === '', `a click in clear space clears the text highlight (still: ${JSON.stringify(afterSpace.slice(0, 40))})`)
  await newBox(page, 700, 950)
  await page.keyboard.type('Other box')
  await highlightFirstBox()
  await page.locator('.text-container', { hasText: 'Other box' }).click({ position: { x: 3, y: 3 } })
  const afterObject = await leftOver()
  assert(afterObject === '', `a click on another object clears the text highlight (still: ${JSON.stringify(afterObject.slice(0, 40))})`)
  await page.locator('.text-container', { hasText: 'Other box' }).locator('.tiptap').click()
  await page.keyboard.press(`${mod}+a`)
  await page.keyboard.press('Backspace')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Delete')
  await page.waitForFunction(() => !Array.from(document.querySelectorAll('.text-container')).some((b) => b.textContent?.includes('Other box')))
  step('a click in clear space or on another object clears highlighted text')

  // 3. Table tools: insert, add a row, fill a cell.
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.locator('.canvas').click({ button: 'right', position: { x: 120, y: 400 } })
  await page.locator('.context-item', { hasText: 'Table (3' }).click()
  await waitForNewTable(page)
  await page.locator('.tiptap table td').first().click()
  await page.keyboard.type('Cell A1')
  await page.locator('.tiptap table td').first().click({ button: 'right' })
  await page.locator('.context-item', { hasText: 'Insert row below' }).click()
  await page.locator('.tiptap table td').first().click({ button: 'right' })
  await page.locator('.context-item', { hasText: 'Cell fill colour' }).click()
  await page.locator('.context-menu .context-swatches.grid button[aria-label="Colour #c0dd97"]').click()
  await save(page)
  const d3 = await doc()
  const t = JSON.stringify(d3.objects)
  assert((t.match(/"type":"tableRow"/g) ?? []).length === 4, 'table has four rows after Row below')
  assert(t.includes('"backgroundColor":"#c0dd97"'), 'cell fill saved')
  assert((await html()).includes('background-color: #c0dd97'), 'cell fill rendered in page.html')
  // Borders from the cell menu: all borders thin, then none, both rendered in page.html.
  await page.locator('.tiptap table td').first().click({ button: 'right' })
  await page.locator('.context-item', { hasText: /^Borders/ }).click()
  await page.locator('.context-item', { hasText: /^All \(thin\)/ }).click()
  await save(page)
  const withBorders = JSON.stringify((await doc()).objects)
  assert(withBorders.includes('"borders":{"top":"thin","right":"thin","bottom":"thin","left":"thin"}'), 'all borders stored on the cell')
  assert((await html()).includes('border-top: 1px solid'), 'borders rendered in page.html')
  await page.locator('.tiptap table td').first().click({ button: 'right' })
  await page.locator('.context-item', { hasText: /^Borders/ }).click()
  await page.locator('.context-item', { hasText: 'Weight: thin' }).click()
  assert(await page.locator('.context-item', { hasText: 'Weight: medium' }).count(), 'changing the border weight keeps the menu open and updates it')
  await page.locator('.context-item', { hasText: /^None$/ }).click()
  await save(page)
  assert(JSON.stringify((await doc()).objects).includes('"top":"none"'), 'borders can be removed')
  step('table rows, fill, and borders are set from the cell right-click menu')

  // 4. Delete a text box: Escape selects it, Delete removes it; Backspace in an empty box removes it.
  const before = await page.locator('.text-container').count()
  await newBox(page, 560, 700)
  await page.waitForTimeout(150)
  await page.keyboard.type('temporary')
  assert((await page.locator('.text-container').count()) === before + 1, 'second text box created')
  await page.keyboard.press('Escape')
  await page.waitForSelector('.text-container.selected')
  await page.keyboard.press('Delete')
  await page.waitForTimeout(150)
  assert((await page.locator('.text-container').count()) === before, 'Delete removed the selected text box')
  await newBox(page, 560, 760)
  await page.waitForTimeout(150)
  await page.keyboard.press('Backspace')
  await page.waitForTimeout(150)
  assert((await page.locator('.text-container').count()) === before, 'Backspace in an empty text box removes it')
  step('text boxes can be deleted with Escape then Delete, or Backspace when empty')

  // 5. Attach files: an email and a text file with an awkward name.
  await page.locator('.canvas').click({ button: 'right', position: { x: 700, y: 900 } })
  await page.locator('.context-item', { hasText: 'File attachment' }).click()
  await page.waitForSelector('.file-card')
  await page.waitForFunction(() => document.querySelectorAll('.file-card').length === 2)
  await saveViaMenu(page)
  const d5 = await doc()
  const files = d5.objects.filter((o) => o.kind === 'file')
  assert(files.length === 2, 'two file objects on the page')
  const mail = files.find((o) => o.kind === 'file' && o.mail)
  assert(mail && mail.kind === 'file' && mail.mail?.subject === 'Ridge Road quote' && mail.mail.from.includes('Sam Rivers'), 'email card carries subject and sender')
  assert(d5.manifest.attachments.some((e) => e.name === 'RE field notes day 1.txt' && e.originalName === awkward), 'awkward filename sanitised, original kept')
  const names = await fs.readdir(join(root, rel, 'attachments'))
  assert(names.sort().join('|') === 'RE field notes day 1.txt|Ridge Road quote.eml', `attachments folder holds the files (${names.join(', ')})`)
  const h5 = await html()
  assert(h5.includes('class="file-card"') && h5.includes('Ridge Road quote') && h5.includes('href="attachments/Ridge%20Road%20quote.eml"'), 'cards rendered in page.html with relative links')
  assert(await page.locator('.file-card', { hasText: 'Sam Rivers' }).count(), 'email card shows the sender in the editor')
  step('files attach as cards with sanitised names; emails show subject and sender')

  // 6. Right-click a card offers Open in default application; Delete removes a selected card.
  await page.locator('.file-card').first().click({ button: 'right' })
  assert(await page.locator('.context-item', { hasText: 'Open in default application' }).count(), 'context menu offers Open in default application')
  const reveal = process.platform === 'win32' ? 'Show in Explorer' : 'Show in Finder'
  assert(await page.locator('.context-item', { hasText: reveal }).count(), `context menu offers ${reveal}`)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(100)
  await page.screenshot({ path: join(shots, 'phase3-cards.png') })
  await page.locator('.file-card').first().click()
  await page.keyboard.press('Delete')
  await page.waitForTimeout(200)
  assert((await page.locator('.file-card').count()) === 1, 'Delete removed the selected card')
  await save(page)
  step('cards can be opened from the context menu and deleted with the Delete key')

  // 6b. Undo restores the deleted card; redo removes it again.
  await page.keyboard.press(`${mod}+z`)
  await page.waitForTimeout(200)
  assert((await page.locator('.file-card').count()) === 2, 'Cmd+Z restored the deleted card')
  await page.keyboard.press(`Shift+${mod}+z`)
  await page.waitForTimeout(200)
  assert((await page.locator('.file-card').count()) === 1, 'Shift+Cmd+Z removed it again')
  // A drag is one undo step, no matter how many mouse moves it took.
  // Positions are compared in the saved document, not the viewport, because the canvas may scroll.
  await save(page)
  const cardBefore = (await doc()).objects.find((o) => o.kind === 'file')!
  const cardBox = (await page.locator('.file-card').first().boundingBox())!
  await page.mouse.move(cardBox.x + 30, cardBox.y + 10)
  await page.mouse.down()
  await page.mouse.move(cardBox.x + 230, cardBox.y + 210, { steps: 12 })
  await page.mouse.up()
  await page.waitForTimeout(200)
  await save(page)
  const cardMoved = (await doc()).objects.find((o) => o.kind === 'file')!
  assert(cardMoved.x > cardBefore.x + 100 && cardMoved.y > cardBefore.y + 100, 'card moved by dragging')
  await newBox(page, 700, 60)
  await page.waitForTimeout(150)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(100)
  await page.keyboard.press(`${mod}+z`)
  await page.waitForTimeout(200)
  await page.keyboard.press(`${mod}+z`)
  await page.waitForTimeout(200)
  await save(page)
  const cardBack = (await doc()).objects.find((o) => o.kind === 'file')!
  assert(cardBack.x === cardBefore.x && cardBack.y === cardBefore.y, `undo put the card back (${cardBack.x},${cardBack.y} vs ${cardBefore.x},${cardBefore.y})`)
  step('undo and redo cover deleting and moving objects, one step per drag')

  // 6b2. A fresh text box with the cursor inside: Cmd+Z undoes its creation; redo must not grab the cursor.
  const boxes0 = await page.locator('.text-container').count()
  await newBox(page, 700, 160)
  await page.waitForTimeout(400)
  assert((await page.locator('.text-container').count()) === boxes0 + 1, 'box created with cursor inside')
  await page.keyboard.press(`${mod}+z`)
  await page.waitForTimeout(200)
  assert((await page.locator('.text-container').count()) === boxes0, 'Cmd+Z inside an untouched box undid its creation')
  await page.keyboard.press(`Shift+${mod}+z`)
  await page.waitForTimeout(400)
  assert((await page.locator('.text-container').count()) === boxes0 + 1, 'redo recreated the box')
  const focusedInBox = await page.evaluate(() => !!document.activeElement?.closest('.tiptap'))
  assert(!focusedInBox, 'redo did not move the cursor into the recreated box')
  await page.keyboard.press(`${mod}+z`)
  await page.waitForTimeout(200)
  assert((await page.locator('.text-container').count()) === boxes0, 'a second Cmd+Z still reaches the page history')
  step('undo works from inside an untouched text box, and redo does not steal focus')

  // 6b3. Right-click a cell: row height and column width dialogs apply to the cell or the selection.
  await page.locator('.tiptap table td').first().click({ button: 'right' })
  await page.waitForTimeout(300)
  process.stdout.write(`    menu: ${JSON.stringify(await page.locator('.context-item').allTextContents())} tds=${await page.locator('.tiptap table td').count()} containers=${await page.locator('.text-container').count()}\n`)
  await page.locator('.context-item', { hasText: 'Row height' }).click()
  await page.locator('.dialog input').fill('72')
  await page.locator('.dialog button[type=submit]').click()
  await page.waitForTimeout(200)
  await page.locator('.tiptap table td').first().click({ button: 'right' })
  await page.locator('.context-item', { hasText: 'Column width' }).click()
  await page.locator('.dialog input').fill('210')
  await page.locator('.dialog button[type=submit]').click()
  await page.waitForTimeout(200)
  await save(page)
  const sized = JSON.stringify((await doc()).objects)
  assert(sized.includes('"height":72'), 'row height applied from the cell menu')
  assert(sized.includes('"colwidth":[210]'), 'column width applied from the cell menu')
  const firstCellBox = (await page.locator('.tiptap table td').first().boundingBox())!
  assert(Math.abs(firstCellBox.width - 210) < 4 && firstCellBox.height >= 70, `cell sized on screen (${Math.round(firstCellBox.width)}×${Math.round(firstCellBox.height)})`)
  step('row height and column width can be set from the cell right-click menu')

  // 6c. Ctrl+wheel zooms the canvas; the toolbar shows the level and resets it.
  const scroll = page.locator('.canvas-scroll')
  const sb = (await scroll.boundingBox())!
  await page.mouse.move(sb.x + 200, sb.y + 200)
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, -300)
  await page.keyboard.up('Control')
  await page.waitForTimeout(200)
  const zoomLabel = await page.locator('.tb.zoom').textContent()
  const transform = await page.locator('.canvas').evaluate((el) => (el as HTMLElement).style.transform)
  assert(zoomLabel !== '100%' && transform.startsWith('scale(') && !transform.startsWith('scale(1)'), `zoom changed (${zoomLabel}, ${transform})`)
  await page.locator('.tb.zoom').click()
  await page.waitForTimeout(100)
  assert((await page.locator('.tb.zoom').textContent()) === '100%', 'zoom reset to 100%')
  step('Ctrl+wheel zooms the page and the toolbar resets it')

  // 6d. Dragging the bottom edge of a table row changes its height.
  const firstCell = page.locator('.tiptap table td').first()
  const cb = (await firstCell.boundingBox())!
  await page.mouse.move(cb.x + 20, cb.y + cb.height - 2)
  await page.mouse.down()
  await page.mouse.move(cb.x + 20, cb.y + cb.height + 60, { steps: 6 })
  await page.mouse.up()
  await page.waitForTimeout(200)
  await save(page)
  const rowJson = JSON.stringify((await doc()).objects)
  const m = /"height":(\d+)/.exec(rowJson)
  assert(m && Number(m[1]) >= cb.height + 40, `row height saved (${m?.[1] ?? 'none'})`)
  assert((await html()).includes('<tr style="height:'), 'row height rendered in page.html')
  step('table rows resize by dragging their bottom edge')

  // 6e. Draw a nearly horizontal line: it snaps to horizontal; fill a rectangle from the toolbar; both print.
  const cb2 = (await page.locator('.canvas').boundingBox())!
  await page.locator('.canvas').click({ button: 'right', position: { x: 300, y: 900 } })
  await page.locator('.context-item', { hasText: 'Draw line' }).click()
  await page.mouse.move(cb2.x + 620, cb2.y + 300)
  await page.mouse.down()
  await page.mouse.move(cb2.x + 900, cb2.y + 312, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(200)
  await page.locator('.canvas').click({ button: 'right', position: { x: 300, y: 900 } })
  await page.locator('.context-item', { hasText: 'Draw rectangle' }).click()
  await page.mouse.move(cb2.x + 620, cb2.y + 360)
  await page.mouse.down()
  await page.mouse.move(cb2.x + 780, cb2.y + 460, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(200)
  // The rectangle is selected after drawing; the highlight tool now sets its fill.
  await page.locator('.tb.color[title="Fill colour of the selected shapes"]').click()
  await page.locator('.context-swatches.grid button[aria-label="Colour #9fe1cb"]').click()
  await save(page)
  const shapes = (await doc()).objects.filter((o) => o.kind === 'shape')
  assert(shapes.length === 2, `two shapes saved (${shapes.length})`)
  const line = shapes.find((o) => o.kind === 'shape' && o.shape === 'line')
  assert(line && line.kind === 'shape' && line.a && line.b && line.a.y === line.b.y, 'a nearly horizontal line snapped to horizontal')
  const rect = shapes.find((o) => o.kind === 'shape' && o.shape === 'rect')
  assert(rect && rect.kind === 'shape' && rect.fill === '#9fe1cb', 'rectangle filled from the toolbar')
  const h6 = await html()
  assert(h6.includes('<svg class="shape-svg"') && h6.includes('<rect') && h6.includes('<line'), 'shapes rendered in page.html')
  step('lines snap to horizontal, shapes take a fill from the toolbar, and both print')

  // 6f. Margin presets in Page setup.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.send('menu:pageSetup'))
  await page.waitForSelector('.dialog select')
  await page.locator('.dialog select').nth(2).selectOption('narrow')
  await page.locator('.dialog button[type=submit]').click()
  await save(page)
  const mg = (await doc()).paper.margins
  assert(mg.top === 0.5 && mg.left === 0.5, 'narrow preset applied')
  step('margin presets apply from Page setup')

  // 7. A missing attachment is reported when the page is reopened.
  await fs.rm(join(root, rel, 'attachments', 'RE field notes day 1.txt'))
  await page.locator('.page-row.add').click()
  await page.waitForSelector('.page-row.renaming input')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)
  await page.locator('.page-row', { hasText: 'Attachments' }).click()
  await page.waitForSelector('.notice.missing-files')
  const remaining = await page.locator('.file-card').count()
  const missingCards = await page.locator('.file-card.missing').count()
  assert(remaining >= 1 && (missingCards === 1 || (await page.locator('.file-card', { hasText: 'Ridge Road quote' }).count()) === 1), 'page reopens with the missing file flagged')
  step('a missing attachment is flagged on reopen without affecting the rest of the page')

  // 8. The ribbon shows the look of the text at the caret wherever the caret goes: clicked or moved
  // with the keyboard, in the same text box or another (the user's report, 2026-11-01: the font,
  // size, and bold kept showing the place before). A font or size its lists lack shows as it is.
  await page.locator('.page-row', { hasText: 'Ribbon' }).click()
  await page.waitForSelector('.text-container[data-object-id="ribbon-b"] .tiptap')
  const ribbon = (): Promise<string> =>
    page.evaluate(() => {
      const font = document.querySelector('.tb-select.font') as HTMLSelectElement
      const size = document.querySelector('.tb-select.size') as HTMLSelectElement
      const on = ['bold', 'italic', 'underline'].filter((c) => document.querySelector(`.tb.${c}`)?.classList.contains('active'))
      return [font.selectedOptions[0]?.textContent ?? '(none)', size.selectedOptions[0]?.textContent ?? '(none)', ...on].join(' / ')
    })
  const expectRibbon = async (want: string, where: string): Promise<void> => {
    let got = await ribbon()
    for (let i = 0; i < 20 && got !== want; i++) {
      await page.waitForTimeout(50)
      got = await ribbon()
    }
    assert(got === want, `the ribbon shows ${want} ${where} (it shows ${got})`)
  }
  // The middle of a word on the canvas, scrolled into view first.
  const wordCentre = async (word: string): Promise<{ x: number; y: number }> => {
    const at = await page.evaluate((w) => {
      const walker = document.createTreeWalker(document.querySelector('.canvas')!, NodeFilter.SHOW_TEXT)
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const i = n.textContent!.indexOf(w)
        if (i < 0) continue
        n.parentElement!.scrollIntoView({ block: 'center' })
        const range = document.createRange()
        range.setStart(n, i)
        range.setEnd(n, i + w.length)
        const r = range.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      }
      return null
    }, word)
    assert(at, `"${word}" is on the page`)
    return at
  }
  // Click in the middle of a word on the canvas.
  const clickWord = async (word: string): Promise<void> => {
    const at = await wordCentre(word)
    await page.mouse.click(at.x, at.y)
  }
  const optionCounts = (): Promise<string> => page.evaluate(() => `${document.querySelectorAll('.tb-select.font option').length} fonts, ${document.querySelectorAll('.tb-select.size option').length} sizes`)
  await clickWord('eighteen')
  await expectRibbon('Georgia / 18 / italic', 'after a click in "Georgia eighteen italic"')
  const listed = await optionCounts()
  await page.evaluate(() => ((window as unknown as Record<string, unknown>)['__fontList'] = document.querySelector('.tb-select.font')))
  await clickWord('fifteen')
  await expectRibbon('Calibri / 15 / bold', 'after a click in "Calibri fifteen bold" in the same text box')
  // The ribbon redraws as the caret moves, keeping its controls: a control replaced while it is
  // pressed loses the click (the zoom reset in step 6c) or the list it was opening.
  assert(await page.evaluate(() => document.querySelector('.tb-select.font') === (window as unknown as Record<string, unknown>)['__fontList']), 'the font list is the same element after the ribbon redraws')
  await page.keyboard.press('ArrowDown')
  await expectRibbon('Aptos / 11pt', 'after the Down arrow moves the caret into text in a font and size the lists lack')
  await clickWord('Outlook')
  await expectRibbon('Calibri / 14', 'in Calibri written as Outlook writes it')
  assert((await optionCounts()) === listed, `a pasted font named like a listed one shows as that entry, not as a second one (${await optionCounts()}, not ${listed})`)
  await clickWord('plain')
  await expectRibbon('System / 14', 'after a click in plain text')
  await page.locator('.tb.bold').click()
  await expectRibbon('System / 14 / bold', 'after Bold is pressed with nothing highlighted')
  await page.locator('.tb.bold').click()
  await expectRibbon('System / 14', 'after Bold is pressed again')
  await clickWord('Courier')
  await expectRibbon('Courier New / 12 / underline', 'after a click in another text box')
  await clickWord('eighteen')
  await expectRibbon('Georgia / 18 / italic', 'after a click back in the first text box, away from where its caret was')
  assert((await optionCounts()) === listed, `the lists drop the font and size they lacked once the caret leaves that text (${await optionCounts()}, not ${listed})`)
  // Back into the second box at the very spot its caret already was: the click moves no caret, so
  // only the focus tells the ribbon which box it is in now.
  await clickWord('Courier')
  await expectRibbon('Courier New / 12 / underline', 'after a click back in the second text box where its caret already was')
  step('the ribbon shows the font, size, and style at the caret wherever it goes, including ones its lists lack')

  // 9. Web addresses that are typed or pasted stay plain text, and text after a link stays out of
  // it (the user's request for 1.2.6: an address turned into a link, and the text after it joined
  // the link). Links already in a page, or in pasted HTML, stay links; right-click > Remove link
  // takes one off in full, and Ctrl+Z puts it back.
  await page.locator('.page-row', { hasText: 'Links' }).click()
  await page.waitForSelector('.text-container[data-object-id="links-a"] .tiptap a')
  const linksHtml = (): Promise<string> => fs.readFile(join(root, linksPage.relPath, 'page.html'), 'utf8')
  // Every linked piece of text in the saved page, with its address, in order.
  const savedLinks = async (): Promise<string[]> => {
    const d = JSON.parse(await fs.readFile(join(root, linksPage.relPath, 'page.json'), 'utf8')) as PageDoc
    const out: string[] = []
    type Node = { text?: string; marks?: { type: string; attrs?: { href?: string } }[]; content?: Node[] }
    const walk = (n: Node): void => {
      const l = n.marks?.find((m) => m.type === 'link')
      if (n.text !== undefined && l) out.push(`[${n.text}](${l.attrs?.href})`)
      for (const c of n.content ?? []) walk(c)
    }
    for (const o of d.objects) if (o.kind === 'text') walk(o.content as Node)
    return out
  }
  const shownLinks = (): Promise<string[]> => page.locator('.canvas .tiptap a').allTextContents()
  const importedHtml = `<a target="_blank" rel="noopener noreferrer nofollow" href="${imported}">Imported <strong>link</strong></a>`
  assert((await linksHtml()).includes(importedHtml) && (await shownLinks()).join('|') === 'Imported link|Last link', `the seeded links show (${(await shownLinks()).join('|')})`)
  // What the menu's Paste does with text or HTML on the clipboard (a test's Ctrl+V does not reach it).
  const paste = async (text: string, html?: string): Promise<void> => {
    await page.evaluate(
      (d) => {
        const dt = new DataTransfer()
        dt.setData('text/plain', d.text)
        if (d.html) dt.setData('text/html', d.html)
        ;(document.activeElement ?? document.body).dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
      },
      { text, html }
    )
    await page.waitForTimeout(150)
  }
  await newBox(page, 120, 480)
  const typedBox = page.locator('.text-container:not([data-object-id="links-a"]) .tiptap')
  // A space or Enter after an address made it a link in 1.2.5.
  await page.keyboard.type('see www.example.com now')
  await page.keyboard.press('Enter')
  await page.keyboard.type('visit https://example.org')
  await page.keyboard.press('Enter')
  // Pasted text that ends with an address left the caret inside a link, so what came next joined it.
  await paste('go to www.example.net')
  await page.keyboard.type('x')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(150)
  assert((await typedBox.locator('a').count()) === 0, `typed and pasted web addresses stay plain text (${await typedBox.innerHTML()})`)
  assert((await typedBox.locator('p').nth(2).textContent()) === 'go to www.example.netx', `the pasted text and the letter typed after it (${await typedBox.locator('p').nth(2).textContent()})`)
  // A real link in pasted HTML stays a link, and text typed straight after it does not join it.
  await paste('Real link', '<a href="https://example.com/real">Real link</a>')
  await page.keyboard.type(' after')
  await page.waitForTimeout(150)
  const realLink = typedBox.locator('a[href="https://example.com/real"]')
  assert((await realLink.count()) === 1 && (await realLink.textContent()) === 'Real link', `a link in pasted HTML stays a link, without the text typed after it (${await typedBox.innerHTML()})`)
  // Typing at the end of a link already in the page stays outside it too.
  await clickWord('Last')
  await page.keyboard.press(lineEnd)
  await page.keyboard.type(' more')
  await page.waitForTimeout(150)
  assert((await shownLinks()).join('|') === 'Imported link|Last link|Real link', `text typed at the end of a link stays outside it (${(await shownLinks()).join('|')})`)
  await save(page)
  const expectedLinks = [`[Imported ](${imported})`, `[link](${imported})`, '[Last link](https://example.com/last)', '[Real link](https://example.com/real)']
  assert((await savedLinks()).join('|') === expectedLinks.join('|'), `only the existing and pasted links are saved as links (${(await savedLinks()).join('|')})`)
  assert((await linksHtml()).includes(importedHtml), 'the existing link prints as before')
  // Saved and opened again, the links are still links.
  await page.locator('.page-row', { hasText: 'Ribbon' }).click()
  await page.waitForSelector('.text-container[data-object-id="ribbon-b"] .tiptap')
  await page.locator('.page-row', { hasText: 'Links' }).click()
  await page.waitForSelector('.text-container[data-object-id="links-a"] .tiptap a')
  assert((await shownLinks()).join('|') === 'Imported link|Last link|Real link', `the links are still links after the page is opened again (${(await shownLinks()).join('|')})`)
  step('typed and pasted web addresses stay plain text; existing and pasted links stay links, and text typed after one stays outside it')

  // Right-click: Remove link only on a link, or with highlighted text that touches one. On Windows
  // the browser reports the word under a right-click a moment after the menu opens, and the menu
  // can change then (see e2e-spelling.ts), so the reports are counted and waited for.
  await app.evaluate(({ BrowserWindow }) => {
    const g = globalThis as Record<string, unknown>
    g['__rightClicks'] = 0
    for (const w of BrowserWindow.getAllWindows()) w.webContents.on('context-menu', () => (g['__rightClicks'] = ((g['__rightClicks'] as number | undefined) ?? 0) + 1))
  })
  const rightClicks = (): Promise<number> => app.evaluate(() => ((globalThis as Record<string, unknown>)['__rightClicks'] as number | undefined) ?? 0)
  const menuAtPoint = async (at: { x: number; y: number }, what: string): Promise<string[]> => {
    const before = await rightClicks()
    await page.mouse.click(at.x, at.y, { button: 'right' })
    await page.waitForSelector('.context-menu')
    if (process.platform === 'win32') {
      const deadline = Date.now() + 5000
      while ((await rightClicks()) === before) {
        assert(Date.now() < deadline, `the right-click on ${what} was reported to the main process`)
        await page.waitForTimeout(50)
      }
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
    }
    return page.locator('.context-menu .context-item').allTextContents()
  }
  const menuAt = async (word: string): Promise<string[]> => menuAtPoint(await wordCentre(word), `"${word}"`)
  const closeMenu = async (): Promise<void> => {
    await page.keyboard.press('Escape')
    await page.waitForSelector('.context-menu', { state: 'detached' })
  }
  const firstLine = page.locator('.text-container[data-object-id="links-a"] .tiptap p').first()
  const firstLineHtml = 'Before Imported <strong>link</strong> after.'
  // A menu about one link starts as Office's does: Open, Edit, Copy, Remove.
  const LINK_ITEMS = 'Open link|Edit link…|Copy link|Remove link'
  const startsWithLinkItems = (items: string[]): boolean => items.slice(0, 4).join('|') === LINK_ITEMS
  await clickWord('Plain')
  let items = await menuAt('Plain')
  assert(!items.includes('Remove link') && !items.includes('Open link') && items.includes('Add link…'), `a plain word's menu has Add link… and no link items (${items.join(' | ')})`)
  await closeMenu()
  items = await menuAt('Imported')
  assert(startsWithLinkItems(items) && !items.includes('Add link…'), `a link's menu starts with Open link, Edit link…, Copy link, Remove link (${items.join(' | ')})`)
  await page.locator('.context-menu .context-item', { hasText: /^Remove link$/ }).click()
  await page.waitForFunction(() => !Array.from(document.querySelectorAll('.canvas .tiptap a')).some((a) => a.textContent?.includes('Imported')))
  assert((await firstLine.innerHTML()) === firstLineHtml, `Remove link keeps the text and its bold (${await firstLine.innerHTML()})`)
  assert((await shownLinks()).join('|') === 'Last link|Real link', `only that link was removed (${(await shownLinks()).join('|')})`)
  await save(page)
  assert((await savedLinks()).join('|') === expectedLinks.slice(2).join('|'), `the removed link is gone from the saved page (${(await savedLinks()).join('|')})`)
  const removedHtml = await linksHtml()
  assert(!removedHtml.includes(imported) && removedHtml.includes(`<p>${firstLineHtml}</p>`), 'the removed link no longer prints, and its text does')
  await page.keyboard.press(`${mod}+z`)
  await page.waitForFunction(() => Array.from(document.querySelectorAll('.canvas .tiptap a')).some((a) => a.textContent === 'Imported link'))
  await save(page)
  assert((await savedLinks()).join('|') === expectedLinks.join('|'), `Ctrl+Z puts the link back (${(await savedLinks()).join('|')})`)
  // Highlighted text that takes in only part of a link: the whole link goes, in one undo step, and
  // no other link.
  // The editor takes up a caret moved by a click or a key a moment after the browser does. In a table
  // cell Shift+Arrow is the editor's own (at a cell's end it highlights whole cells), so it must first
  // know where the caret is. A person is never this quick.
  const caretSettled = (): Promise<unknown> =>
    page.waitForFunction(() => {
      const ed = (document.activeElement as HTMLElement & { editor?: { view: { posAtDOM: (n: Node, o: number) => number }; state: { selection: { head: number } } } }).editor
      const s = window.getSelection()
      return !!ed && !!s?.focusNode && ed.view.posAtDOM(s.focusNode, s.focusOffset) === ed.state.selection.head
    })
  const highlight = async (word: string, text: string): Promise<void> => {
    await clickWord(word)
    await caretSettled()
    await page.keyboard.press(lineStart)
    await caretSettled()
    for (let i = 0; i < text.length; i++) await page.keyboard.press('Shift+ArrowRight')
    const shown = await page.evaluate(() => window.getSelection()?.toString())
    assert(shown === text, `"${text}" is highlighted (${shown})`)
  }
  await highlight('Before', 'Before Imp')
  items = await menuAt('Before')
  assert(startsWithLinkItems(items), `highlighted text touching a link offers that link's items, Remove link among them (${items.join(' | ')})`)
  await page.locator('.context-menu .context-item', { hasText: /^Remove link$/ }).click()
  await page.waitForFunction(() => !Array.from(document.querySelectorAll('.canvas .tiptap a')).some((a) => a.textContent?.includes('Imported')))
  assert((await firstLine.innerHTML()) === firstLineHtml, `the whole link was removed, keeping its text (${await firstLine.innerHTML()})`)
  assert((await shownLinks()).join('|') === 'Last link|Real link', `no link outside the highlight was removed (${(await shownLinks()).join('|')})`)
  await page.keyboard.press(`${mod}+z`)
  await page.waitForFunction(() => Array.from(document.querySelectorAll('.canvas .tiptap a')).some((a) => a.textContent === 'Imported link'))
  await save(page)
  assert((await savedLinks()).join('|') === expectedLinks.join('|'), `one Ctrl+Z puts the whole link back (${(await savedLinks()).join('|')})`)
  step('right-click > Remove link takes a link off in full, keeping its text, and Ctrl+Z puts it back')

  // A right-click outside the highlight is about what is under the pointer, as in a word processor:
  // the link right-clicked is the one removed, and a plain word offers no Remove link.
  await highlight('Before', 'Before Imp')
  items = await menuAt('Last')
  assert(startsWithLinkItems(items), `a link right-clicked outside the highlight offers its link items (${items.join(' | ')})`)
  await page.locator('.context-menu .context-item', { hasText: /^Remove link$/ }).click()
  await page.waitForFunction(() => !Array.from(document.querySelectorAll('.canvas .tiptap a')).some((a) => a.textContent === 'Last link'))
  assert((await shownLinks()).join('|') === 'Imported link|Real link', `the link right-clicked is removed, not the highlighted one (${(await shownLinks()).join('|')})`)
  await page.keyboard.press(`${mod}+z`)
  await page.waitForFunction(() => Array.from(document.querySelectorAll('.canvas .tiptap a')).some((a) => a.textContent === 'Last link'))
  await highlight('Before', 'Before Imp')
  items = await menuAt('Plain')
  assert(!items.includes('Remove link'), `a plain word right-clicked outside the highlight offers no Remove link (${items.join(' | ')})`)
  // The caret moves to the right-click, as in a word processor, so no highlight is left showing that
  // the menu does not act on (Add link… puts its link where the box was pressed).
  type Held = { state: { selection: { empty: boolean } } }
  const highlightGone = (): Promise<{ shown: boolean; held: boolean }> =>
    page.evaluate(() => ({ shown: window.getSelection()?.isCollapsed ?? false, held: (document.querySelector('.text-container[data-object-id="links-a"] .tiptap') as HTMLElement & { editor: Held }).editor.state.selection.empty }))
  const gone = await highlightGone()
  assert(gone.shown && gone.held, `a right-click outside the highlight moves the caret there, and the highlight goes (${JSON.stringify(gone)})`)
  await closeMenu()
  // A right-click beside highlighted text, past the end of its line, is in the highlight, as in a word
  // processor: the highlight stays, and Add link… offers that text.
  await highlight('Plain', 'Plain words only.')
  const lineEndAt = await wordCentre('only.')
  items = await menuAtPoint({ x: lineEndAt.x + 90, y: lineEndAt.y }, 'the space after "only."')
  assert(items.includes('Add link…') && !(await highlightGone()).shown, `a right-click past the end of a highlighted line keeps the highlight (${items.join(' | ')})`)
  await page.locator('.context-menu .context-item', { hasText: /^Add link…$/ }).click()
  const besideDialog = page.locator('.dialog.link-dialog')
  await besideDialog.waitFor()
  const besideText = await besideDialog.locator('input[name="text"]').inputValue()
  await page.keyboard.press('Escape')
  await besideDialog.waitFor({ state: 'detached' })
  assert(besideText === 'Plain words only.', `Add link… there offers the highlighted text (${besideText})`)
  // The text can change while the menu is open (typing still reaches the text box). Remove link then
  // leaves a link that has moved alone, rather than unlinking part of it and what took its place.
  type Commands = { commands: { insertContentAt: (at: number, text: string) => boolean; deleteRange: (range: { from: number; to: number }) => boolean } }
  const linksEditor = '.text-container[data-object-id="links-a"] .tiptap'
  items = await menuAt('Imported')
  assert(startsWithLinkItems(items), `a link's menu starts with its link items (${items.join(' | ')})`)
  await page.evaluate((sel) => (document.querySelector(sel) as HTMLElement & { editor: Commands }).editor.commands.insertContentAt(1, 'abc'), linksEditor)
  await page.locator('.context-menu .context-item', { hasText: /^Remove link$/ }).click()
  await page.waitForTimeout(150)
  assert((await shownLinks()).join('|') === 'Imported link|Last link|Real link', `a link that moved while the menu was open is left whole (${(await shownLinks()).join('|')})`)
  await page.evaluate((sel) => (document.querySelector(sel) as HTMLElement & { editor: Commands }).editor.commands.deleteRange({ from: 1, to: 4 }), linksEditor)
  assert((await firstLine.textContent()) === 'Before Imported link after.', `the text is back as it was (${await firstLine.textContent()})`)
  // In a table cell too: a right-click inside highlighted text keeps it, and Remove link takes off
  // the links it touches.
  await page.locator('.canvas').click({ button: 'right', position: { x: 120, y: 760 } })
  await page.locator('.context-item', { hasText: 'Table (3' }).click()
  await waitForNewTable(page)
  const cell = page.locator('.canvas .tiptap table td').first()
  await cell.click()
  await page.keyboard.type('Tabled entry ')
  await paste('Cell link', '<a href="https://example.com/cell">Cell link</a>')
  await page.waitForFunction(() => document.querySelector('.canvas .tiptap table td a')?.textContent === 'Cell link')
  await highlight('Tabled', 'Tabled entry Ce')
  items = await menuAt('entry')
  assert(startsWithLinkItems(items), `highlighted text in a table cell that touches a link offers its link items (${items.join(' | ')})`)
  await page.locator('.context-menu .context-item', { hasText: /^Remove link$/ }).click()
  await page.waitForFunction(() => !document.querySelector('.canvas .tiptap table a'))
  assert((await cell.textContent()) === 'Tabled entry Cell link', `the cell keeps its text (${await cell.textContent()})`)
  assert((await shownLinks()).join('|') === 'Imported link|Last link|Real link', `no link outside the cell was removed (${(await shownLinks()).join('|')})`)
  await page.keyboard.press(`${mod}+z`)
  await page.waitForFunction(() => document.querySelector('.canvas .tiptap table td a')?.textContent === 'Cell link')
  await save(page)
  assert((await savedLinks()).join('|') === [...expectedLinks, '[Cell link](https://example.com/cell)'].join('|'), `Ctrl+Z puts the cell's link back (${(await savedLinks()).join('|')})`)
  step('Remove link follows the highlight only when the right-click lands in it, in a table cell too')

  // 9b. Links as in Office: Insert > Link… (Ctrl+K) and Add link… make one, on highlighted text or at
  // the caret; Edit link… and Ctrl+K inside a link change one; Ctrl+click (Cmd+click on macOS) opens
  // one, exactly once, without moving the caret; Open link and Copy link are on the right-click menu;
  // a tip shows the address. Nothing opens for real: the test seam records the addresses instead. In
  // GitHub's smaller macOS window, as there.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.isVisible())!.setSize(1024, 642))
  await page.locator('.page-row', { hasText: 'Link maker' }).click()
  await page.waitForSelector('.text-container[data-object-id="make-a"] .tiptap a')
  const maker = '.text-container[data-object-id="make-a"] .tiptap'
  const table = '.text-container[data-object-id="make-t"] .tiptap'
  type LinkEditor = {
    state: { doc: { descendants: (f: (n: { isTextblock: boolean; type: { name: string }; textContent: string }, pos: number) => boolean | void) => void }; selection: { from: number; to: number } }
    chain: () => { focus: () => { setTextSelection: (r: { from: number; to: number }) => { run: () => boolean }; setCellSelection: (r: { anchorCell: number; headCell: number }) => { run: () => boolean } } }
    getJSON: () => unknown
  }
  // Highlight text in a text box the way the editor holds it (a person drags or uses Shift+Arrow).
  const selectText = async (box: string, text: string): Promise<void> => {
    await page.evaluate(
      (d) => {
        const ed = (document.querySelector(d.box) as HTMLElement & { editor: LinkEditor }).editor
        let at = -1
        ed.state.doc.descendants((n, pos) => {
          if (at >= 0) return false
          if (!n.isTextblock) return true
          const i = n.textContent.indexOf(d.text)
          if (i >= 0) at = pos + 1 + i
          return false
        })
        if (at < 0) throw new Error(`"${d.text}" is not in ${d.box}`)
        ed.chain().focus().setTextSelection({ from: at, to: at + d.text.length }).run()
      },
      { box, text }
    )
    await page.waitForFunction((d) => window.getSelection()?.toString() === d.text && document.activeElement === document.querySelector(d.box), { box, text })
  }
  // Every linked piece of text in a box, with its address, in order.
  const boxLinks = (box: string): Promise<string[]> =>
    page.evaluate((sel) => {
      // No named functions in here (tsx would wrap them in a helper the page lacks).
      type N = { text?: string; marks?: { type: string; attrs?: { href?: string } }[]; content?: N[] }
      const out: string[] = []
      const stack: N[] = [(document.querySelector(sel) as HTMLElement & { editor: LinkEditor }).editor.getJSON() as N]
      while (stack.length) {
        const n = stack.shift()!
        const l = n.marks?.find((m) => m.type === 'link')
        if (n.text !== undefined && l) out.push(`[${n.text}](${l.attrs?.href})`)
        stack.unshift(...(n.content ?? []))
      }
      return out
    }, box)
  const paraText = (i: number): Promise<string | null> => page.locator(`${maker} p`).nth(i).textContent()
  const selection = (box: string): Promise<string> => page.evaluate((sel) => JSON.stringify((document.querySelector(sel) as HTMLElement & { editor: LinkEditor }).editor.state.selection), box)
  const focusedBox = (): Promise<string | null> => page.evaluate(() => document.activeElement?.closest('.text-container')?.getAttribute('data-object-id') ?? null)
  const insertLink = (): Promise<void> => app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('insertLink')!.click())
  const linkDialog = page.locator('.dialog.link-dialog')
  const textField = linkDialog.locator('input[name="text"]')
  const addressField = linkDialog.locator('input[name="address"]')
  const focusedField = (): Promise<string | null> => page.evaluate(() => document.activeElement?.getAttribute('name') ?? null)
  const opened = async (): Promise<string[]> => (await fs.readFile(openedFile, 'utf8').catch(() => '')).split('\n').filter(Boolean)
  // Ctrl+click opens through the main process a moment later: wait for it, then make sure no second open follows.
  const expectOpened = async (before: number, href: string, what: string): Promise<void> => {
    const deadline = Date.now() + 4000
    while ((await opened()).length === before && Date.now() < deadline) await page.waitForTimeout(50)
    await page.waitForTimeout(400)
    const now = await opened()
    assert(now.length === before + 1 && now[before] === href, `${what} opens ${href} exactly once (${JSON.stringify(now.slice(before))})`)
  }
  const expectNothingOpened = async (before: number, what: string): Promise<void> => {
    await page.waitForTimeout(500)
    const now = await opened()
    assert(now.length === before, `${what} opens nothing (${JSON.stringify(now.slice(before))})`)
  }
  const linkCentre = async (text: string): Promise<{ x: number; y: number }> => {
    const a = page.locator('.canvas .tiptap a', { hasText: text })
    await a.scrollIntoViewIfNeeded()
    const box = (await a.boundingBox())!
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  }
  const ctrlClick = async (text: string): Promise<void> => {
    const at = await linkCentre(text)
    await page.mouse.move(at.x, at.y)
    await page.keyboard.down('ControlOrMeta')
    await page.mouse.click(at.x, at.y)
    await page.keyboard.up('ControlOrMeta')
  }
  assert((await opened()).length === 0, 'nothing was opened before the link steps')

  // The menu item and its shortcut.
  const menuItem = await app.evaluate(({ Menu }) => {
    const insert = Menu.getApplicationMenu()!.items.find((i) => i.label === 'Insert')
    const item = insert?.submenu?.items.find((i) => i.id === 'insertLink')
    return item ? { label: item.label, accelerator: item.accelerator ?? '' } : null
  })
  assert(menuItem?.label === 'Link…' && menuItem.accelerator === 'CmdOrCtrl+K', `Insert > Link… with Ctrl+K (Cmd+K on macOS) (${JSON.stringify(menuItem)})`)
  // With no text box being typed in, it says what to do and opens nothing.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await insertLink()
  await page.waitForSelector('.error-bar')
  assert(((await page.locator('.error-bar').textContent()) ?? '').includes('To add a link, click in a text box') && (await linkDialog.count()) === 0, 'Insert > Link outside a text box explains itself')
  await page.locator('.error-bar button', { hasText: 'Dismiss' }).click()

  // Highlighted text: Text to show holds it and the keyboard starts in Address. Left as it is, only
  // the link is added and the text keeps its bold; one Ctrl+Z takes the link off again.
  await selectText(maker, 'bold words')
  await insertLink()
  await linkDialog.waitFor()
  assert((await linkDialog.locator('h2').textContent()) === 'Add link' && (await textField.inputValue()) === 'bold words' && (await focusedField()) === 'address', `the dialog offers the highlighted text, with the keyboard in Address (${await textField.inputValue()}, ${await focusedField()})`)
  await addressField.fill('example.com/bold')
  await addressField.press('Enter')
  await linkDialog.waitFor({ state: 'detached' })
  const boldHtml = 'Make <a target="_blank" rel="noopener noreferrer nofollow" href="https://example.com/bold"><strong>bold words</strong></a> here.'
  assert((await page.locator(`${maker} p`).first().innerHTML()) === boldHtml, `only the link was added and the bold stays (${await page.locator(`${maker} p`).first().innerHTML()})`)
  assert((await focusedBox()) === 'make-a', 'the keyboard is back in the text box')
  await page.keyboard.press(`${mod}+z`)
  await page.waitForFunction((sel) => !document.querySelector(`${sel} a[href="https://example.com/bold"]`), maker)
  assert((await page.locator(`${maker} p`).first().innerHTML()) === 'Make <strong>bold words</strong> here.', `one Ctrl+Z takes the new link off and keeps the bold (${await page.locator(`${maker} p`).first().innerHTML()})`)
  await page.keyboard.press(`${mod}+Shift+z`)
  await page.waitForFunction((sel) => !!document.querySelector(`${sel} a[href="https://example.com/bold"]`), maker)
  // Text to show changed: the highlighted words are replaced by the new ones, linked; Ctrl+Z brings them back.
  await selectText(maker, 'Second line')
  await insertLink()
  await linkDialog.waitFor()
  await textField.fill('Row two')
  await addressField.fill('https://example.com/second')
  await linkDialog.locator('button[type="submit"]', { hasText: 'Add' }).click()
  await linkDialog.waitFor({ state: 'detached' })
  assert((await paraText(1)) === 'Row two.' && (await boxLinks(maker)).includes('[Row two](https://example.com/second)'), `the new Text to show replaces the highlighted text as a link (${await paraText(1)})`)
  await page.keyboard.press(`${mod}+z`)
  await page.waitForFunction((sel) => document.querySelectorAll(`${sel} p`)[1]?.textContent === 'Second line.', maker)
  assert(!(await boxLinks(maker)).some((l) => l.includes('/second')), 'one Ctrl+Z brings back the replaced text, unlinked')
  step('Insert > Link on highlighted text adds only the link, keeping its formatting, or replaces it with the Text to show; one Ctrl+Z undoes it')

  // At the caret, Text to show left empty: the address is the text, and what is typed next is not linked.
  await clickWord('Caret')
  await page.keyboard.press(lineEnd)
  await page.keyboard.type(' ')
  await insertLink()
  await linkDialog.waitFor()
  assert((await textField.inputValue()) === '' && (await focusedField()) === 'text', `at the caret the keyboard starts in an empty Text to show (${await focusedField()})`)
  await addressField.fill('www.example.org')
  await addressField.press('Enter')
  await linkDialog.waitFor({ state: 'detached' })
  await page.keyboard.type('!')
  await page.waitForTimeout(100)
  assert((await paraText(2)) === 'Caret goes here: www.example.org!' && (await boxLinks(maker)).includes('[www.example.org](https://www.example.org)'), `the address goes in as the link's text, and typing after it is plain (${await paraText(2)}; ${(await boxLinks(maker)).join(' ')})`)
  // What is typed straight after the link is an undo step of its own: one Ctrl+Z takes out the typing
  // and leaves the link, as in Office.
  await page.keyboard.press(`${mod}+z`)
  await page.waitForFunction((sel) => document.querySelectorAll(`${sel} p`)[2]?.textContent !== 'Caret goes here: www.example.org!', maker)
  assert((await paraText(2)) === 'Caret goes here: www.example.org' && (await boxLinks(maker)).includes('[www.example.org](https://www.example.org)'), `one Ctrl+Z takes out only what was typed after the new link (${await paraText(2)})`)
  await page.keyboard.press(`${mod}+Shift+z`)
  await page.waitForFunction((sel) => document.querySelectorAll(`${sel} p`)[2]?.textContent === 'Caret goes here: www.example.org!', maker)
  // With Text to show, and a plain email address: the words go in as a link to mailto:. One Ctrl+Z takes them out.
  await page.keyboard.type(' and ')
  await page.waitForTimeout(100)
  await insertLink()
  await linkDialog.waitFor()
  await textField.fill('the guide')
  await addressField.fill('help@example.com')
  await addressField.press('Enter')
  await linkDialog.waitFor({ state: 'detached' })
  assert((await paraText(2)) === 'Caret goes here: www.example.org! and the guide' && (await boxLinks(maker)).includes('[the guide](mailto:help@example.com)'), `Text to show goes in at the caret as a link (${await paraText(2)})`)
  await page.keyboard.press(`${mod}+z`)
  await page.waitForFunction((sel) => document.querySelectorAll(`${sel} p`)[2]?.textContent === 'Caret goes here: www.example.org! and ', maker)
  await page.keyboard.press(`${mod}+Shift+z`)
  await page.waitForFunction((sel) => !!document.querySelector(`${sel} a[href="mailto:help@example.com"]`), maker)
  // A refused address keeps the dialog open with the reason; Escape leaves everything as it was.
  await clickWord('Caret')
  const linksBefore = await boxLinks(maker)
  await insertLink()
  await linkDialog.waitFor()
  await addressField.fill('javascript:alert(1)')
  await addressField.press('Enter')
  await linkDialog.locator('.dialog-message').waitFor()
  assert(((await linkDialog.locator('.dialog-message').textContent()) ?? '').includes('web page (http, https) or an email address (mailto) only') && (await focusedField()) === 'address', 'a script address is refused, and the dialog stays open')
  await addressField.fill('two words.com')
  await addressField.press('Enter')
  await linkDialog.locator('.dialog-message', { hasText: 'cannot contain spaces' }).waitFor()
  await page.keyboard.press('Escape')
  await linkDialog.waitFor({ state: 'detached' })
  assert((await boxLinks(maker)).join(' ') === linksBefore.join(' ') && (await focusedBox()) === 'make-a', 'Escape changes nothing and returns to the text box')
  // So does a click outside the dialog.
  await insertLink()
  await linkDialog.waitFor()
  await page.mouse.click(12, 12)
  await linkDialog.waitFor({ state: 'detached' })
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  assert((await boxLinks(maker)).join(' ') === linksBefore.join(' ') && (await focusedBox()) === 'make-a', `a click outside the dialog changes nothing and returns to the text box (keyboard in ${await focusedBox()})`)
  step('Add link at the caret, with and without Text to show; a refused address keeps the dialog open with the reason')

  // Nothing highlighted, the caret inside a word: the whole word is the link's text, as in Word, and
  // the address never goes in the middle of it. Left as it is, only the link is added.
  await clickWord('Second')
  await caretSettled()
  await insertLink()
  await linkDialog.waitFor()
  assert((await textField.inputValue()) === 'Second' && (await focusedField()) === 'address', `the caret inside a word offers that word, with the keyboard in Address (${await textField.inputValue()}, ${await focusedField()})`)
  await addressField.fill('example.com/word')
  await addressField.press('Enter')
  await linkDialog.waitFor({ state: 'detached' })
  assert((await paraText(1)) === 'Second line.' && (await boxLinks(maker)).includes('[Second](https://example.com/word)'), `the whole word becomes the link, its text unchanged (${await paraText(1)}; ${(await boxLinks(maker)).join(' ')})`)
  await page.keyboard.press(`${mod}+z`)
  await page.waitForFunction((sel) => !document.querySelector(`${sel} a[href="https://example.com/word"]`), maker)
  assert((await paraText(1)) === 'Second line.', `one Ctrl+Z takes the word's link off (${await paraText(1)})`)
  // The caret at the end of a word is a place for a new link after it, not the word.
  await clickWord('Second')
  await caretSettled()
  await page.keyboard.press(lineStart)
  await caretSettled()
  for (let i = 0; i < 'Second'.length; i++) await page.keyboard.press('ArrowRight')
  await caretSettled()
  await insertLink()
  await linkDialog.waitFor()
  assert((await textField.inputValue()) === '', `the caret just after a word offers an empty Text to show (${await textField.inputValue()})`)
  await page.keyboard.press('Escape')
  await linkDialog.waitFor({ state: 'detached' })
  // A right-click on a word: Add link… takes that word.
  items = await menuAt('line')
  assert(items.includes('Add link…'), `a plain word's menu offers Add link… (${items.join(' | ')})`)
  await page.locator('.context-menu .context-item', { hasText: /^Add link…$/ }).click()
  await linkDialog.waitFor()
  assert((await textField.inputValue()) === 'line', `right-click > Add link… on a word offers that word (${await textField.inputValue()})`)
  await addressField.fill('example.com/line')
  await addressField.press('Enter')
  await linkDialog.waitFor({ state: 'detached' })
  assert((await paraText(1)) === 'Second line.' && (await boxLinks(maker)).includes('[line](https://example.com/line)'), `the right-clicked word becomes the link (${await paraText(1)}; ${(await boxLinks(maker)).join(' ')})`)
  await page.keyboard.press(`${mod}+z`)
  await page.waitForFunction((sel) => !document.querySelector(`${sel} a[href="https://example.com/line"]`), maker)
  // A right-click in the blank space beside the words is not on a word: the link goes in at that place.
  const besideLine = await wordCentre('line.')
  items = await menuAtPoint({ x: besideLine.x + 120, y: besideLine.y }, 'the space after "line."')
  await page.locator('.context-menu .context-item', { hasText: /^Add link…$/ }).click()
  await linkDialog.waitFor()
  assert((await textField.inputValue()) === '', `a right-click beside the words offers an empty Text to show (${await textField.inputValue()})`)
  await page.keyboard.press('Escape')
  await linkDialog.waitFor({ state: 'detached' })
  assert((await paraText(1)) === 'Second line.' && !(await boxLinks(maker)).some((l) => l.includes('/word') || l.includes('/line')), `nothing changed in that line (${await paraText(1)})`)
  step('with nothing highlighted, Add link takes the word the caret is in or the word right-clicked, as in Word')

  // Ctrl+K (Insert > Link…) with the caret inside a link edits that link.
  await clickWord('Old')
  await insertLink()
  await linkDialog.waitFor()
  assert((await linkDialog.locator('h2').textContent()) === 'Edit link' && (await textField.inputValue()) === 'Old site' && (await addressField.inputValue()) === 'https://example.com/old', `Ctrl+K inside a link edits it (${await textField.inputValue()} ${await addressField.inputValue()})`)
  await addressField.fill('https://example.com/new')
  await linkDialog.locator('button[type="submit"]', { hasText: 'Save' }).click()
  await linkDialog.waitFor({ state: 'detached' })
  assert((await boxLinks(maker)).includes('[Old site](https://example.com/new)'), `the whole link takes the new address (${(await boxLinks(maker)).join(' ')})`)
  // Right-click > Edit link… changes its text and address together, as one undo step.
  items = await menuAt('site')
  assert(startsWithLinkItems(items), `the link's menu (${items.join(' | ')})`)
  await page.locator('.context-menu .context-item', { hasText: /^Edit link…$/ }).click()
  await linkDialog.waitFor()
  await textField.fill('New site')
  await addressField.fill('www.example.net')
  await addressField.press('Enter')
  await linkDialog.waitFor({ state: 'detached' })
  assert((await paraText(3)) === 'Edit New site end.' && (await boxLinks(maker)).includes('[New site](https://www.example.net)'), `Edit link… changes the text and the address (${await paraText(3)})`)
  await page.keyboard.press(`${mod}+z`)
  await page.waitForFunction((sel) => document.querySelectorAll(`${sel} p`)[3]?.textContent === 'Edit Old site end.', maker)
  assert((await boxLinks(maker)).includes('[Old site](https://example.com/new)'), 'one Ctrl+Z puts the link back as it was')
  await page.keyboard.press(`${mod}+Shift+z`)
  await page.waitForFunction((sel) => !!document.querySelector(`${sel} a[href="https://www.example.net"]`), maker)
  step('Ctrl+K inside a link and right-click > Edit link… change its address and text, as one undo step')

  // Right-click > Open link and Copy link. A link PageBinder does not open (another scheme) cannot be opened from the menu.
  let count = (await opened()).length
  items = await menuAt('site')
  await page.locator('.context-menu .context-item', { hasText: /^Open link$/ }).click()
  await expectOpened(count, 'https://www.example.net', 'right-click > Open link')
  items = await menuAt('site')
  await page.locator('.context-menu .context-item', { hasText: /^Copy link$/ }).click()
  await page.waitForTimeout(200)
  assert((await app.evaluate(({ clipboard }) => clipboard.readText())) === 'https://www.example.net', 'Copy link puts the address on the clipboard')
  items = await menuAt('FTP')
  const ftpOpen = page.locator('.context-menu .context-item', { hasText: /^Open link$/ })
  assert(items.includes('Open link') && (await ftpOpen.isDisabled()), `Open link is not offered for a link to another kind of address (${items.join(' | ')})`)
  await closeMenu()
  // Highlighted text touching two links: Remove link only, for both.
  await selectText(maker, 'Alpha with Beta')
  items = await menuAt('Beta')
  assert(items[0] === 'Remove link' && !items.includes('Open link') && !items.includes('Add link…'), `highlighted text touching two links offers Remove link only (${items.join(' | ')})`)
  await closeMenu()
  step('right-click > Open link and Copy link work on a link; several links offer Remove link only')

  // Ctrl+click opens the link once and leaves the caret, the keyboard, and the box as they were; the
  // pointer is a hand while the key is held. A plain click only places the caret.
  await clickWord('Make')
  await caretSettled()
  const caret = await selection(maker)
  const site = page.locator(`${maker} a`, { hasText: 'New site' })
  const cursor = (): Promise<string> => site.evaluate((a) => getComputedStyle(a).cursor)
  const cursorBefore = await cursor()
  count = (await opened()).length
  const at = await linkCentre('New site')
  await page.mouse.move(at.x, at.y)
  await page.keyboard.down('ControlOrMeta')
  await page.mouse.move(at.x + 1, at.y)
  assert((await cursor()) === 'pointer', `the pointer is a hand over a link while Ctrl is held (${await cursor()})`)
  await page.mouse.click(at.x + 1, at.y)
  await page.keyboard.up('ControlOrMeta')
  await expectOpened(count, 'https://www.example.net', 'Ctrl+click')
  assert((await cursor()) === cursorBefore, `the pointer is as before once Ctrl is let go (${await cursor()})`)
  assert((await selection(maker)) === caret && (await focusedBox()) === 'make-a', `Ctrl+click leaves the caret where it was (${await selection(maker)}, not ${caret})`)
  assert((await page.locator('.text-container.selected').count()) === 0, 'Ctrl+click selects no box')
  count = (await opened()).length
  await ctrlClick('FTP copy')
  await expectNothingOpened(count, 'Ctrl+click on a link to another kind of address')
  assert((await selection(maker)) === caret, 'and leaves the caret where it was')
  // A pasted link whose address holds a space opens as a browser opens it, with the space as %20.
  await ctrlClick('Order desk')
  await expectOpened(count, 'mailto:orders@example.com?subject=Order%20enquiry', 'Ctrl+click on a link whose address holds a space')
  assert((await selection(maker)) === caret && (await focusedBox()) === 'make-a', 'and leaves the caret, in the other box, where it was')
  count = (await opened()).length
  // Not being typed in, the box stays that way.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await ctrlClick('New site')
  await expectOpened(count, 'https://www.example.net', 'Ctrl+click in a box not being typed in')
  assert((await focusedBox()) === null, 'Ctrl+click does not start typing in the box')
  count = (await opened()).length
  const plain = await linkCentre('New site')
  await page.mouse.click(plain.x, plain.y)
  await expectNothingOpened(count, 'a plain click on a link')
  await caretSettled()
  const placed = JSON.parse(await selection(maker)) as { anchor: number; head: number }
  assert((await focusedBox()) === 'make-a' && placed.anchor === placed.head && (await paraText(3)) === 'Edit New site end.', `a plain click places the caret in the link (${JSON.stringify(placed)})`)
  step('Ctrl+click opens a link exactly once without moving the caret, with a hand pointer; a plain click opens nothing')

  // The tip: after resting on a link, its address and how to open it, outside the text; gone when the pointer leaves or a key is pressed.
  const tip = page.locator('.link-tip')
  const off = await wordCentre('Pair')
  await page.mouse.move(off.x, off.y)
  const over = await linkCentre('New site')
  await page.mouse.move(over.x, over.y)
  await tip.waitFor({ timeout: 3000 })
  const hint = process.platform === 'darwin' ? 'Cmd+click to open' : 'Ctrl+click to open'
  assert((await tip.textContent()) === `https://www.example.net${hint}`, `the tip shows the address and ${hint} (${await tip.textContent()})`)
  assert(await tip.evaluate((t) => !t.closest('.tiptap') && !t.closest('.text-container')), 'the tip is drawn outside the text')
  assert((await site.evaluate((a) => a.getAttributeNames().sort().join(' '))) === 'href rel target', `the link's own element is untouched (${await site.evaluate((a) => a.getAttributeNames().join(' '))})`)
  await page.mouse.move(off.x, off.y)
  await tip.waitFor({ state: 'detached' })
  const ftp = await linkCentre('FTP copy')
  await page.mouse.move(ftp.x, ftp.y)
  await tip.waitFor({ timeout: 3000 })
  assert((await tip.textContent()) === 'ftp://example.com/file.txtThis link cannot be opened from PageBinder.', `the tip says a link to another kind of address does not open (${await tip.textContent()})`)
  await page.keyboard.press('ArrowRight')
  await tip.waitFor({ state: 'detached' })
  await page.mouse.move(off.x, off.y)
  step('resting on a link shows its address and how to open it, outside the text')

  // Edit link… on a link to another kind of address (pasted, or kept from an older page): its Text to
  // show can be changed while its own address stays as it is.
  items = await menuAt('FTP')
  await page.locator('.context-menu .context-item', { hasText: /^Edit link…$/ }).click()
  await linkDialog.waitFor()
  const ftpAddress = await addressField.inputValue()
  await textField.fill('FTP file')
  await addressField.press('Enter')
  await linkDialog.waitFor({ state: 'detached', timeout: 3000 }).catch(() => undefined)
  const ftpRefused = await linkDialog.locator('.dialog-message').allTextContents()
  if (await linkDialog.count()) await page.keyboard.press('Escape')
  assert(ftpAddress === 'ftp://example.com/file.txt' && !ftpRefused.length && (await paraText(5)) === 'Fetch FTP file there.' && (await boxLinks(maker)).includes('[FTP file](ftp://example.com/file.txt)'), `Edit link… changes the text of a link to another kind of address and keeps the address (${ftpRefused.join(' ')}; ${await paraText(5)})`)
  step('Edit link… changes the text of a pasted or older link whose address PageBinder does not open')

  // A table cell: Add link… on the highlighted text in a cell, then Ctrl+click opens it. Highlighted
  // cells take the address on all their text, with no Text to show.
  await selectText(table, 'Cell text')
  items = await menuAt('Cell')
  assert(items.includes('Add link…') && !items.includes('Remove link'), `a cell's highlighted text offers Add link… (${items.join(' | ')})`)
  await page.locator('.context-menu .context-item', { hasText: /^Add link…$/ }).click()
  await linkDialog.waitFor()
  assert((await textField.inputValue()) === 'Cell text', 'the cell text is offered as Text to show')
  await addressField.fill('example.com/cell')
  await addressField.press('Enter')
  await linkDialog.waitFor({ state: 'detached' })
  assert((await page.locator(`${table} td`).first().innerHTML()) === '<p><a target="_blank" rel="noopener noreferrer nofollow" href="https://example.com/cell">Cell text</a></p>', `the cell's text is linked (${await page.locator(`${table} td`).first().innerHTML()})`)
  count = (await opened()).length
  await ctrlClick('Cell text')
  await expectOpened(count, 'https://example.com/cell', 'Ctrl+click in a table cell')
  await page.evaluate((sel) => {
    const ed = (document.querySelector(sel) as HTMLElement & { editor: LinkEditor }).editor
    const cells: number[] = []
    ed.state.doc.descendants((n, pos) => {
      if (n.type.name === 'tableCell') cells.push(pos)
      return n.type.name !== 'tableCell'
    })
    ed.chain().focus().setCellSelection({ anchorCell: cells[0]!, headCell: cells[1]! }).run()
  }, table)
  await page.waitForFunction((sel) => document.querySelectorAll(`${sel} .selectedCell`).length === 2 && document.activeElement === document.querySelector(sel), table)
  await insertLink()
  await linkDialog.waitFor()
  assert((await textField.isDisabled()) && (await textField.inputValue()) === 'Cell text Other cell' && (await focusedField()) === 'address', `highlighted cells offer no Text to show (${await textField.inputValue()})`)
  await addressField.fill('https://example.com/both')
  await addressField.press('Enter')
  await linkDialog.waitFor({ state: 'detached' })
  assert((await boxLinks(table)).join(' ') === '[Cell text](https://example.com/both) [Other cell](https://example.com/both)', `the address goes on the text of every highlighted cell (${(await boxLinks(table)).join(' ')})`)
  step('Add link… and Ctrl+click work in table cells; highlighted cells all take the address')

  // Saved, the new links are the same link as 1.2.5 saved and pasted HTML makes: same attributes in
  // page.json, same <a> in page.html.
  await save(page)
  type SavedNode = { text?: string; marks?: { type: string; attrs?: Record<string, unknown> }[]; content?: SavedNode[] }
  const savedMarks = async (relPath: string): Promise<{ text: string; attrs: Record<string, unknown> }[]> => {
    const d = JSON.parse(await fs.readFile(join(root, relPath, 'page.json'), 'utf8')) as PageDoc
    const out: { text: string; attrs: Record<string, unknown> }[] = []
    const walk = (n: SavedNode): void => {
      const l = n.marks?.find((m) => m.type === 'link')
      if (n.text !== undefined && l) out.push({ text: n.text, attrs: l.attrs ?? {} })
      for (const c of n.content ?? []) walk(c)
    }
    for (const o of d.objects) if (o.kind === 'text') walk(o.content as SavedNode)
    return out
  }
  const made = await savedMarks(makerPage.relPath)
  assert(
    made.map((m) => `[${m.text}](${String(m.attrs['href'])})`).join(' ') ===
      '[bold words](https://example.com/bold) [www.example.org](https://www.example.org) [the guide](mailto:help@example.com) [New site](https://www.example.net) [Alpha](https://example.com/alpha) [Beta](https://example.com/beta) [FTP file](ftp://example.com/file.txt) [Cell text](https://example.com/both) [Other cell](https://example.com/both) [Order desk](mailto:orders@example.com?subject=Order enquiry)',
    `the saved links (${made.map((m) => `[${m.text}](${String(m.attrs['href'])})`).join(' ')})`
  )
  const shape = (attrs: Record<string, unknown>): string => JSON.stringify({ ...attrs, href: '' })
  const seeded = made.find((m) => m.text === 'Alpha')!
  const pasted = (await savedMarks(linksPage.relPath)).find((m) => m.text === 'Real link')
  assert(pasted && shape(pasted.attrs) === shape(seeded.attrs) && shape(seeded.attrs) === JSON.stringify({ href: '', target: '_blank', rel: 'noopener noreferrer nofollow', class: null, title: null }), `a 1.2.5 link and a pasted one have the same attributes (${shape(seeded.attrs)}, ${pasted && shape(pasted.attrs)})`)
  for (const m of made) assert(shape(m.attrs) === shape(seeded.attrs), `the link on "${m.text}" has the attributes 1.2.5 saves (${JSON.stringify(m.attrs)})`)
  const makerHtml = await fs.readFile(join(root, makerPage.relPath, 'page.html'), 'utf8')
  for (const a of [
    '<a target="_blank" rel="noopener noreferrer nofollow" href="https://example.com/bold"><strong>bold words</strong></a>',
    '<a target="_blank" rel="noopener noreferrer nofollow" href="https://www.example.org">www.example.org</a>!',
    '<a target="_blank" rel="noopener noreferrer nofollow" href="mailto:help@example.com">the guide</a>',
    '<a target="_blank" rel="noopener noreferrer nofollow" href="https://www.example.net">New site</a>',
    '<a target="_blank" rel="noopener noreferrer nofollow" href="https://example.com/both">Cell text</a>'
  ])
    assert(makerHtml.includes(a), `page.html holds ${a}`)
  step('the new links save to page.json and page.html exactly as 1.2.5 and pasted links do')

  await app.close()
  process.stdout.write(`\nPASS. Notebook kept at ${root}\n`)
}

main().catch((err) => {
  process.stderr.write(`FAIL: ${(err as Error).stack ?? String(err)}\n`)
  process.exit(1)
})
