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
    env: { ...process.env, PAGEBINDER_OPEN: root, PAGEBINDER_TEST_PICK_FILES: `${eml}\n${txt}` }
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
  const menuAt = async (word: string): Promise<string[]> => {
    const before = await rightClicks()
    const at = await wordCentre(word)
    await page.mouse.click(at.x, at.y, { button: 'right' })
    await page.waitForSelector('.context-menu')
    if (process.platform === 'win32') {
      const deadline = Date.now() + 5000
      while ((await rightClicks()) === before) {
        assert(Date.now() < deadline, `the right-click on "${word}" was reported to the main process`)
        await page.waitForTimeout(50)
      }
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
    }
    return page.locator('.context-menu .context-item').allTextContents()
  }
  const closeMenu = async (): Promise<void> => {
    await page.keyboard.press('Escape')
    await page.waitForSelector('.context-menu', { state: 'detached' })
  }
  const firstLine = page.locator('.text-container[data-object-id="links-a"] .tiptap p').first()
  const firstLineHtml = 'Before Imported <strong>link</strong> after.'
  await clickWord('Plain')
  let items = await menuAt('Plain')
  assert(!items.includes('Remove link'), `a plain word's menu has no Remove link (${items.join(' | ')})`)
  await closeMenu()
  items = await menuAt('Imported')
  assert(items[0] === 'Remove link', `a link's menu starts with Remove link (${items.join(' | ')})`)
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
  assert(items[0] === 'Remove link', `highlighted text touching a link offers Remove link (${items.join(' | ')})`)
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
  assert(items[0] === 'Remove link', `a link right-clicked outside the highlight offers Remove link (${items.join(' | ')})`)
  await page.locator('.context-menu .context-item', { hasText: /^Remove link$/ }).click()
  await page.waitForFunction(() => !Array.from(document.querySelectorAll('.canvas .tiptap a')).some((a) => a.textContent === 'Last link'))
  assert((await shownLinks()).join('|') === 'Imported link|Real link', `the link right-clicked is removed, not the highlighted one (${(await shownLinks()).join('|')})`)
  await page.keyboard.press(`${mod}+z`)
  await page.waitForFunction(() => Array.from(document.querySelectorAll('.canvas .tiptap a')).some((a) => a.textContent === 'Last link'))
  await highlight('Before', 'Before Imp')
  items = await menuAt('Plain')
  assert(!items.includes('Remove link'), `a plain word right-clicked outside the highlight offers no Remove link (${items.join(' | ')})`)
  await closeMenu()
  // The text can change while the menu is open (typing still reaches the text box). Remove link then
  // leaves a link that has moved alone, rather than unlinking part of it and what took its place.
  type Commands = { commands: { insertContentAt: (at: number, text: string) => boolean; deleteRange: (range: { from: number; to: number }) => boolean } }
  const linksEditor = '.text-container[data-object-id="links-a"] .tiptap'
  items = await menuAt('Imported')
  assert(items[0] === 'Remove link', `a link's menu starts with Remove link (${items.join(' | ')})`)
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
  assert(items[0] === 'Remove link', `highlighted text in a table cell that touches a link offers Remove link (${items.join(' | ')})`)
  await page.locator('.context-menu .context-item', { hasText: /^Remove link$/ }).click()
  await page.waitForFunction(() => !document.querySelector('.canvas .tiptap table a'))
  assert((await cell.textContent()) === 'Tabled entry Cell link', `the cell keeps its text (${await cell.textContent()})`)
  assert((await shownLinks()).join('|') === 'Imported link|Last link|Real link', `no link outside the cell was removed (${(await shownLinks()).join('|')})`)
  await page.keyboard.press(`${mod}+z`)
  await page.waitForFunction(() => document.querySelector('.canvas .tiptap table td a')?.textContent === 'Cell link')
  await save(page)
  assert((await savedLinks()).join('|') === [...expectedLinks, '[Cell link](https://example.com/cell)'].join('|'), `Ctrl+Z puts the cell's link back (${(await savedLinks()).join('|')})`)
  step('Remove link follows the highlight only when the right-click lands in it, in a table cell too')

  await app.close()
  process.stdout.write(`\nPASS. Notebook kept at ${root}\n`)
}

main().catch((err) => {
  process.stderr.write(`FAIL: ${(err as Error).stack ?? String(err)}\n`)
  process.exit(1)
})
