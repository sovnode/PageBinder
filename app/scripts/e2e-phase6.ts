/// <reference lib="dom" />
/**
 * Phase 6 (templates, move and copy) through the real Electron window.
 *   npx tsx scripts/e2e-phase6.ts
 */
import { _electron as electron, type Page } from 'playwright'
import { useApp, saveViaMenu } from './e2e-save'
import { promises as fs } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createNotebook } from '../src/main/storage/notebook'
import { createSection, createGroup } from '../src/main/storage/section'
import { createPage, savePage } from '../src/main/storage/page'
import type { PageDoc, TextContainer } from '../src/shared/types'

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
async function save(page: Page): Promise<void> {
  await saveViaMenu(page)
}

/** The window, kept so a failure can be photographed (E2E_SHOTS) with its size on record. */
let shownPage: Page | undefined

async function main(): Promise<void> {
  const base = join(tmpdir(), `pagebinder-e2e6-${Date.now()}`)
  await fs.mkdir(base, { recursive: true })
  const userData = join(base, 'userData')
  const root = await createNotebook(base, 'Phase 6 notebook')
  const surveys = await createSection(root, '', 'Surveys', '#1D9E75')
  const archive = await createGroup(root, '', 'Archive')
  const old = await createSection(root, archive, 'Old', '#888780')
  const { relPath: formRel, doc } = await createPage(root, surveys, 'Survey form')
  const obj = doc.objects[0] as TextContainer
  await savePage(root, formRel, { ...doc, objects: [{ ...obj, content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Survey of {{section}} in {{notebook}}, made on {{date}}' }] }] } }] })
  await createPage(root, old, 'Old notes')
  const batch = await createSection(root, '', 'Batch', '#378ADD')
  for (const t of ['One', 'Two', 'Three', 'Four']) await createPage(root, batch, t)
  const target = await createSection(root, '', 'Target', '#D85A30')
  const step = (s: string): void => {
    process.stdout.write(`  ✓ ${s}\n`)
  }
  const pages = async (sec: string): Promise<string[]> => (await fs.readdir(join(root, sec))).filter((n) => n.endsWith('.page')).sort()

  const app = await electron.launch({
    args: [resolve(process.env['E2E_OUT'] ?? 'out-e2e', 'main/index.js'), `--user-data-dir=${userData}`],
    cwd: resolve('.'),
    env: { ...process.env, PAGEBINDER_OPEN: root }
  })
  const page = await app.firstWindow()
  useApp(app)
  shownPage = page
  await page.waitForSelector('.section-tabs')
  // Tabs are A to Z (1.2.5): the group Archive, then Batch, Surveys, and Target.
  const tabNames = await page.locator('.section-tabs .tab:not(.add)').allTextContents()
  assert(JSON.stringify(tabNames.map((t) => t.replace('▣', '').trim())) === JSON.stringify(['Archive', 'Batch', 'Surveys', 'Target']), `sections and groups are shown A to Z (${tabNames.join(' | ')})`)
  await page.locator('.section-tabs .tab', { hasText: /^Surveys$/ }).click()
  await page.waitForSelector('.page-row:has-text("Survey form")')

  // 1. Save the page as a template (a copy in the Templates notebook), then make a page from it:
  //    the template keeps its placeholders, and the new page has them filled.
  await page.locator('.page-row', { hasText: 'Survey form' }).click({ button: 'right' })
  await page.locator('.context-item', { hasText: 'Save as template' }).click()
  await page.locator('.dialog input').first().fill('Survey page')
  await page.waitForFunction(() => !(document.querySelector('.dialog button[type=submit]') as HTMLButtonElement | null)?.disabled)
  assert(!(await page.locator('.dialog select').count()), 'with one section in the Templates notebook, Save as template asks only for a name')
  await page.locator('.dialog button[type=submit]').click()
  await page.waitForSelector('.dialog', { state: 'detached' })
  const templateFile = join(userData, 'Templates notebook', 'General', 'Survey page.page', 'page.json')
  for (let i = 0; i < 50 && !(await fs.stat(templateFile).then(() => true, () => false)); i++) await page.waitForTimeout(100)
  assert(await fs.stat(templateFile).then(() => true, () => false), 'template written to the Templates notebook')
  assert(JSON.stringify((JSON.parse(await fs.readFile(templateFile, 'utf8')) as PageDoc).objects).includes('{{section}}'), 'the template keeps its placeholders')
  assert(!(await fs.stat(join(root, 'templates')).then(() => true, () => false)), 'nothing written to a template folder in the notebook')
  await page.locator('.page-list-head .icon').click()
  await page.locator('.context-item', { hasText: 'From template: Survey page' }).click()
  // Named after its first line of text, placeholders filled, the page needs no naming step.
  await page.waitForFunction(() => (document.querySelector('.page-row.on .page-title-text')?.textContent ?? '').startsWith('Survey of Surveys in Phase 6 notebook, made on '))
  assert(!(await page.locator('.page-row.renaming').count()), 'no naming step for a page named after its first line')
  await page.locator('.page-row.on').click({ button: 'right' })
  await page.locator('.context-item', { hasText: /^Rename/ }).click()
  await page.locator('.page-row.renaming input').fill('Ridge Road')
  await page.keyboard.press('Enter')
  await page.waitForSelector('.page-row.on:has-text("Ridge Road")')
  await page.waitForTimeout(300)
  const made = JSON.parse(await fs.readFile(join(root, surveys, 'Ridge Road.page', 'page.json'), 'utf8')) as PageDoc
  const text = JSON.stringify(made.objects)
  assert(text.includes('Survey of Surveys in Phase 6 notebook, made on ') && !text.includes('{{'), `placeholders filled (${text.slice(0, 120)})`)
  step('a page becomes a template and new pages from it have placeholders filled')

  // 2. Default template for the section: the plain + button uses it.
  await page.locator('.tab', { hasText: 'Surveys' }).click({ button: 'right' })
  await page.locator('.context-item', { hasText: 'Use “Survey page”' }).click()
  // Wait until the section has saved its new default (slow on some Windows runners).
  for (let i = 0; i < 100; i++) {
    const meta = JSON.parse(await fs.readFile(join(root, surveys, 'section.json'), 'utf8')) as { defaultTemplate?: string }
    if (meta.defaultTemplate) break
    await page.waitForTimeout(100)
  }
  await page.locator('.page-row.add').click()
  // A page from the default template is named after its first line too; rename it by hand.
  await page.waitForFunction(() => (document.querySelector('.page-row.on .page-title-text')?.textContent ?? '').startsWith('Survey of Surveys in Phase 6 notebook, made on ') && !document.querySelector('.page-row.renaming'))
  await page.locator('.page-row.on').click({ button: 'right' })
  await page.locator('.context-item', { hasText: /^Rename/ }).click()
  await page.locator('.page-row.renaming input').fill('North Field')
  await page.keyboard.press('Enter')
  await page.waitForSelector('.page-row.on:has-text("North Field")')
  await page.waitForTimeout(300)
  const def = JSON.parse(await fs.readFile(join(root, surveys, 'North Field.page', 'page.json'), 'utf8')) as PageDoc
  assert(JSON.stringify(def.objects).includes('Survey of Surveys'), 'the section default template was used for Add page')
  step('a section default template applies to Add page')

  // 3. Copy a page, then paste it into another section from the Add page menu.
  await page.locator('.page-row', { hasText: 'Ridge Road' }).click({ button: 'right' })
  await page.locator('.context-item', { hasText: 'Copy page' }).click()
  await page.locator('.tab.group', { hasText: 'Archive' }).click()
  await page.locator('.tab', { hasText: 'Old' }).click()
  await page.waitForSelector('.page-list-head .icon')
  await page.locator('.page-list-head .icon').click()
  await page.locator('.context-item', { hasText: 'Paste page here' }).click()
  await page.waitForSelector('.page-row.on:has-text("Ridge Road")')
  await page.waitForTimeout(300)
  assert((await pages(old)).includes('Ridge Road.page') && (await pages(surveys)).includes('Ridge Road.page'), 'the pasted copy exists in both sections')
  const copyDoc = JSON.parse(await fs.readFile(join(root, old, 'Ridge Road.page', 'page.json'), 'utf8')) as PageDoc
  assert(copyDoc.id !== made.id, 'copy has its own id')
  assert((await page.locator('.context-item', { hasText: 'Move or copy' }).count()) === 0, 'pages no longer offer Move')
  step('a page is copied with Copy page and pasted from the Add page menu')

  // 4. Undo removes the pasted page; redo brings it back.
  await page.keyboard.press('Escape')
  await page.keyboard.press(`${mod}+z`)
  await page.waitForFunction((sec) => !Array.from(document.querySelectorAll('.page-row')).some((r) => r.textContent?.includes('Ridge Road')), old)
  assert(!(await pages(old)).includes('Ridge Road.page'), 'undo removed the pasted page')
  await page.keyboard.press(`Shift+${mod}+z`)
  await page.waitForSelector('.page-row.on:has-text("Ridge Road")')
  step('pasting a page is undoable')
  // Search finds the pasted page's text: the paste, and the redo that restored it, both index it.
  await page.waitForFunction(() => !(document.querySelector('.search-field input') as HTMLInputElement).placeholder.startsWith('Indexing'), undefined, { timeout: 30000 })
  await page.locator('.search-field input').fill('Phase 6 notebook')
  await page.waitForFunction(() => Array.from(document.querySelectorAll('.search-group')).some((g) => g.textContent?.includes('In pages') && g.querySelectorAll('.search-hit').length >= 3), undefined, { timeout: 5000 }).catch(() => undefined)
  const found = (await page.locator('.search-group', { hasText: 'In pages' }).locator('.search-hit-where').allTextContents()).map((w) => w.replace(/^\W+/, ''))
  assert(found.includes('Old'), `search finds the pasted page's text (${found.join(', ')})`)
  await page.locator('.search-field input').fill('')
  await page.keyboard.press('Escape')
  step('search finds the text of a pasted and restored page')
  await page.locator('.crumb', { hasText: 'Phase 6 notebook' }).first().click()
  await page.locator('.tab.add').click()
  await page.locator('.context-item', { hasText: /^New section…$/ }).click()
  await page.locator('.dialog input').fill('Done')
  await page.locator('.dialog button[type=submit]').click()
  await page.waitForSelector('.tab.on:has-text("Done")')
  await page.locator('.page-row.add').click()
  await page.locator('.page-row.renaming input').fill('Done list')
  await page.keyboard.press('Enter')
  await page.waitForSelector('.page-row.on:has-text("Done list")')

  // 5. Move a section into a group, copy it back to the root, delete it, restore it.
  await page.locator('.tab', { hasText: 'Done' }).click({ button: 'right' })
  await page.locator('.context-item', { hasText: 'Move or copy' }).click()
  await page.locator('.target-row', { hasText: 'Archive' }).click()
  await page.locator('.dialog button', { hasText: 'Move' }).click()
  await page.waitForSelector('.dialog', { state: 'detached' })
  await page.waitForSelector('.crumb.current:has-text("Archive")')
  assert(await fs.stat(join(root, 'Archive', 'Done', 'section.json')).then(() => true, () => false), 'section moved into the group')
  await page.locator('.tab', { hasText: 'Done' }).click({ button: 'right' })
  await page.locator('.context-item', { hasText: 'Delete section' }).click()
  await page.locator('.dialog button[type=submit]').click()
  await page.waitForSelector('.dialog', { state: 'detached' })
  await page.waitForTimeout(300)
  assert(!(await fs.stat(join(root, 'Archive', 'Done')).then(() => true, () => false)), 'section moved to the recycle folder')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.send('menu:recycle'))
  await page.waitForSelector('.recycle-row:has-text("Section")')
  await page.locator('.recycle-row', { hasText: 'Done' }).locator('button', { hasText: 'Restore' }).click()
  // The restored section is shown as a section. Until 1.2.5 it was opened as a page, which wrote a
  // stray page.json into its folder. Wait until the window has done one or the other.
  const strayPage = join(root, 'Archive', 'Done', 'page.json')
  const stray = (): Promise<boolean> => fs.stat(strayPage).then(() => true, () => false)
  for (let i = 0; i < 100 && !(await page.locator('.tab.on', { hasText: 'Done' }).count()) && !(await stray()); i++) await page.waitForTimeout(100)
  assert(await fs.stat(join(root, 'Archive', 'Done', 'section.json')).then(() => true, () => false), 'section restored into its group')
  assert(!(await stray()), 'restoring a section writes no page into its folder')
  assert(await page.locator('.tab.on', { hasText: 'Done' }).count(), 'the restored section is opened')
  await page.waitForSelector('.page-row.on:has-text("Done list")', { timeout: 5000 }).catch(() => undefined)
  assert(await page.locator('.page-row.on', { hasText: 'Done list' }).count(), 'the restored section opens on its first page')
  await page.locator('.dialog button', { hasText: 'Close' }).click()
  await page.waitForSelector('.dialog', { state: 'detached' })
  // A restored section group opens with its sections, on the first one.
  await page.locator('.crumb', { hasText: 'Phase 6 notebook' }).first().click()
  await page.locator('.section-tabs .tab.group', { hasText: 'Archive' }).click({ button: 'right' })
  await page.locator('.context-item', { hasText: 'Delete section group' }).click()
  await page.locator('.dialog button[type=submit]').click()
  await page.waitForSelector('.dialog', { state: 'detached' })
  await page.waitForFunction(() => !Array.from(document.querySelectorAll('.section-tabs .tab')).some((t) => t.textContent?.includes('Archive')))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.send('menu:recycle'))
  await page.locator('.recycle-row', { hasText: /Group:\s*Archive/ }).locator('button', { hasText: 'Restore' }).click()
  await page.waitForSelector('.crumb.current:has-text("Archive")', { timeout: 5000 }).catch(() => undefined)
  const groupShown = await page.evaluate(() => ({ crumb: document.querySelector('.crumb.current')?.textContent ?? '', tabs: Array.from(document.querySelectorAll('.section-tabs .tab:not(.add)')).map((t) => t.textContent ?? ''), on: document.querySelector('.tab.on')?.textContent ?? '', page: document.querySelector('.page-row.on .page-title-text')?.textContent ?? '' }))
  assert(groupShown.crumb.includes('Archive') && groupShown.tabs.join('|') === 'Done|Old' && groupShown.on === 'Done' && groupShown.page === 'Done list', `a restored group opens with its sections and its first page (${JSON.stringify(groupShown)})`)
  await page.locator('.dialog button', { hasText: 'Close' }).click()
  await page.waitForSelector('.dialog', { state: 'detached' })
  step('sections move between groups, and a deleted section or group is restored and opened')

  // 6. Rubber-band selection: drag over two boxes, move them together, delete them together, undo both.
  await page.locator('.crumb', { hasText: 'Phase 6 notebook' }).first().click()
  await page.locator('.tab', { hasText: 'Surveys' }).click()
  await page.locator('.page-row', { hasText: 'North Field' }).click()
  await page.waitForSelector('.text-container')
  await page.locator('.canvas-scroll').evaluate((el) => el.scrollTo(0, 0))
  await newBox(page, 300, 400)
  await page.waitForTimeout(150)
  await page.keyboard.type('Box A')
  await newBox(page, 700, 400)
  await page.waitForTimeout(150)
  await page.keyboard.type('Box B')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(100)
  // Scroll the new boxes up into the middle of the window. On a small screen (the macOS runner's
  // window is 1024x642) their drag handles otherwise sit at the bottom edge, outside the page area.
  await page.locator('.canvas-scroll').evaluate((el) => el.scrollTo(0, 300))
  await page.waitForTimeout(100)
  const canvasBox = (await page.locator('.canvas').boundingBox())!
  // Drag a box from an empty spot across both new boxes.
  await page.mouse.move(canvasBox.x + 250, canvasBox.y + 360)
  await page.mouse.down()
  await page.mouse.move(canvasBox.x + 900, canvasBox.y + 470, { steps: 10 })
  await page.mouse.up()
  await page.waitForTimeout(150)
  const selectedCount = await page.locator('.text-container.selected').count()
  if (selectedCount < 2) {
    const boxes = await page.evaluate(() => Array.from(document.querySelectorAll('.text-container')).map((el) => { const r = el.getBoundingClientRect(); return `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}` }).join('; '))
    throw new Error(`ASSERT: rubber band selected the boxes (${selectedCount}); canvas at ${Math.round(canvasBox.x)},${Math.round(canvasBox.y)}; boxes ${boxes}`)
  }
  const before = (await page.evaluate(() => Array.from(document.querySelectorAll('.text-container.selected')).map((el) => (el as HTMLElement).style.left)))
  const handle = page.locator('.text-container.selected .container-handle').first()
  const hb = (await handle.boundingBox())!
  await page.mouse.move(hb.x + hb.width / 2, hb.y + 3)
  const underMouse = await page.evaluate(([x, y]) => (document.elementFromPoint(x!, y!) as HTMLElement | null)?.className ?? 'nothing', [hb.x + hb.width / 2, hb.y + 3])
  await page.mouse.down()
  await page.mouse.move(hb.x + hb.width / 2 + 120, hb.y + 3 + 90, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(150)
  const after = (await page.evaluate(() => Array.from(document.querySelectorAll('.text-container.selected')).map((el) => (el as HTMLElement).style.left)))
  assert(after.length === before.length && after.every((l, i) => parseInt(l, 10) > parseInt(before[i]!, 10) + 60), `all selected boxes moved together (${before.join(',')} -> ${after.join(',')}; handle at ${Math.round(hb.x)},${Math.round(hb.y)} ${Math.round(hb.width)}x${Math.round(hb.height)}, under the mouse: ${underMouse})`)
  const total = await page.locator('.text-container').count()
  await page.keyboard.press('Delete')
  await page.waitForTimeout(150)
  assert((await page.locator('.text-container').count()) === total - selectedCount, 'Delete removed every selected box')
  await page.keyboard.press(`${mod}+z`)
  await page.waitForTimeout(200)
  assert((await page.locator('.text-container').count()) === total, 'one undo brought the group back')
  step('rubber-band selection moves and deletes objects as a group, with undo')

  // 7. Notebook-level undo: page creation, deletion, and moves.
  const pagesBefore = await page.locator('.page-row:not(.add)').count()
  await page.locator('.page-row.add').click()
  // Surveys has a default template, so the new page is named after its first line; rename it by hand.
  await page.waitForFunction((n) => document.querySelectorAll('.page-row:not(.add)').length === n + 1 && !!document.querySelector('.page-row.on'), pagesBefore)
  await page.locator('.page-row.on').click({ button: 'right' })
  await page.locator('.context-item', { hasText: /^Rename/ }).click()
  await page.locator('.page-row.renaming input').fill('Temporary')
  await page.keyboard.press('Enter')
  await page.waitForSelector('.page-row.on:has-text("Temporary")')
  await page.waitForTimeout(300)
  await page.keyboard.press('Escape')
  await page.keyboard.press(`${mod}+z`)
  await page.waitForFunction((n) => document.querySelectorAll('.page-row:not(.add)').length === n, pagesBefore)
  assert(!(await pages(surveys)).includes('Temporary.page'), 'undo removed the created page')
  await page.keyboard.press(`Shift+${mod}+z`)
  await page.waitForSelector('.page-row.on:has-text("Temporary")')
  assert((await pages(surveys)).includes('Temporary.page'), 'redo brought the page back')
  await page.locator('.page-row', { hasText: 'Temporary' }).click({ button: 'right' })
  await page.locator('.context-item', { hasText: 'Delete page' }).click()
  await page.locator('.dialog button[type=submit]').click()
  await page.waitForFunction((n) => document.querySelectorAll('.page-row:not(.add)').length === n, pagesBefore)
  await page.keyboard.press(`${mod}+z`)
  await page.waitForSelector('.page-row.on:has-text("Temporary")')
  assert((await pages(surveys)).includes('Temporary.page'), 'undo restored the deleted page')
  step('undo and redo cover page creation and deletion')

  // 8. Several pages at once: Shift-click selects a run, Ctrl/Cmd-click adds or removes one; the
  //    selection is copied and pasted together, and deleted together, each undone in one step.
  await page.keyboard.press('Escape')
  await page.locator('.tab', { hasText: 'Batch' }).click()
  await page.waitForSelector('.page-row.on:has-text("One")')
  await page.locator('.page-row', { hasText: 'Three' }).click({ modifiers: ['Shift'] })
  const selectedTitles = async (): Promise<string[]> => (await page.locator('.page-row.selected .page-title-text').allTextContents()).sort()
  assert(JSON.stringify(await selectedTitles()) === JSON.stringify(['One', 'Three', 'Two']), `Shift-click selects the run of pages (${await selectedTitles()})`)
  await page.locator('.page-row', { hasText: 'Two' }).click({ modifiers: [mod] })
  assert(JSON.stringify(await selectedTitles()) === JSON.stringify(['One', 'Three']), `Ctrl/Cmd-click removes one page from the selection (${await selectedTitles()})`)
  assert(await page.locator('.page-row.on', { hasText: 'One' }).count(), 'the open page stays the one last plainly clicked')
  await page.locator('.page-row', { hasText: 'Three' }).click({ button: 'right' })
  await page.locator('.context-item', { hasText: /^Copy 2 pages$/ }).click()
  await page.locator('.tab', { hasText: 'Target' }).click()
  await page.locator('.page-list-head .icon').click()
  await page.locator('.context-item', { hasText: 'Paste page here: 2 pages' }).click()
  await page.waitForFunction(() => document.querySelectorAll('.page-row:not(.add)').length === 2)
  assert(JSON.stringify(await pages(target)) === JSON.stringify(['One.page', 'Three.page']), `both pages pasted (${await pages(target)})`)
  await page.keyboard.press('Escape')
  await page.keyboard.press(`${mod}+z`)
  await page.waitForFunction(() => document.querySelectorAll('.page-row:not(.add)').length === 0)
  assert((await pages(target)).length === 0, 'one undo removes both pasted pages')
  await page.keyboard.press(`Shift+${mod}+z`)
  await page.waitForFunction(() => document.querySelectorAll('.page-row:not(.add)').length === 2)
  // Select both and delete them together, then undo.
  await page.locator('.page-row:not(.add)').first().click()
  await page.locator('.page-row:not(.add)').nth(1).click({ modifiers: ['Shift'] })
  await page.locator('.page-row:not(.add)').nth(1).click({ button: 'right' })
  await page.locator('.context-item', { hasText: /^Delete 2 pages$/ }).click()
  await page.locator('.dialog button[type=submit]').click()
  await page.waitForFunction(() => document.querySelectorAll('.page-row:not(.add)').length === 0)
  assert((await pages(target)).length === 0, 'both selected pages deleted')
  await page.keyboard.press('Escape')
  await page.keyboard.press(`${mod}+z`)
  await page.waitForFunction(() => document.querySelectorAll('.page-row:not(.add)').length === 2)
  assert((await pages(target)).length === 2, 'one undo restores both deleted pages')
  step('several pages are selected with Shift and Ctrl/Cmd-click, copied, pasted, and deleted together, each undone in one step')

  // 9. A Ctrl/Cmd-clicked page stays highlighted while the pointer is still over it. Cut pages are
  //    dimmed until pasted; pasting moves them, and one undo moves them all back.
  await page.locator('.tab', { hasText: 'Batch' }).click()
  await page.locator('.page-row', { hasText: 'Two' }).click()
  await page.locator('.page-row', { hasText: 'Four' }).click({ modifiers: [mod] })
  const underPointer = await page.locator('.page-row', { hasText: 'Four' }).evaluate((el) => ({ selected: el.classList.contains('selected'), bg: getComputedStyle(el).backgroundColor }))
  assert(underPointer.selected && underPointer.bg.replace(/\s/g, '') === 'rgba(55,138,221,0.18)', `the page just Ctrl/Cmd-clicked is highlighted under the pointer (${JSON.stringify(underPointer)})`)
  await page.locator('.page-row', { hasText: 'Four' }).click({ button: 'right' })
  await page.locator('.context-item', { hasText: /^Cut 2 pages$/ }).click()
  assert((await page.locator('.page-row.cut').count()) === 2, 'cut pages are shown dimmed')
  const twoId = (JSON.parse(await fs.readFile(join(root, batch, 'Two.page', 'page.json'), 'utf8')) as PageDoc).id
  await page.locator('.tab', { hasText: 'Target' }).click()
  await page.locator('.page-list-head .icon').click()
  await page.locator('.context-item', { hasText: 'Paste page here: 2 pages' }).click()
  await page.waitForFunction(() => document.querySelectorAll('.page-row:not(.add)').length === 4)
  assert(JSON.stringify(await pages(target)) === JSON.stringify(['Four.page', 'One.page', 'Three.page', 'Two.page']) && JSON.stringify(await pages(batch)) === JSON.stringify(['One.page', 'Three.page']), `pasting cut pages moves them (${await pages(target)} / ${await pages(batch)})`)
  assert((JSON.parse(await fs.readFile(join(root, target, 'Two.page', 'page.json'), 'utf8')) as PageDoc).id === twoId, 'a moved page keeps its identity')
  assert(!(await page.locator('.page-row.cut').count()), 'nothing stays cut after the paste')
  await page.keyboard.press('Escape')
  await page.keyboard.press(`${mod}+z`)
  await page.waitForFunction(() => document.querySelectorAll('.page-row:not(.add)').length === 4 && !!document.querySelector('.tab.on')?.textContent?.includes('Batch'))
  assert(JSON.stringify(await pages(batch)) === JSON.stringify(['Four.page', 'One.page', 'Three.page', 'Two.page']), `one undo moves both pages back (${await pages(batch)})`)
  step('a Ctrl/Cmd-clicked page stays highlighted, and cut pages move on paste with one undo')

  // 10. Sections, groups, and pages are marked inactive from their right-click menus (the user's
  //     request, 2026-11-07): they turn grey and move to the end, the tabs after the active ones (each
  //     part A to Z), the pages after the others. The marks live in section.json and group.json;
  //     the pages themselves are not touched.
  const tabs = (p: Page): Promise<string> => p.locator('.section-tabs .tab:not(.add)').evaluateAll((els) => els.map((e) => `${e.classList.contains('inactive') ? '~' : ''}${(e.textContent ?? '').replace('▣', '').trim()}`).join(' '))
  const rows = (p: Page): Promise<string[]> => p.locator('.page-row:not(.add)').evaluateAll((els) => els.map((e) => `${e.classList.contains('inactive') ? '~' : ''}${e.querySelector('.page-title-text')?.textContent ?? ''}`))
  const settle = async <T>(read: () => Promise<T>, want: T, what: string): Promise<void> => {
    let got = await read()
    for (let i = 0; i < 40 && JSON.stringify(got) !== JSON.stringify(want); i++) {
      await new Promise((done) => setTimeout(done, 50))
      got = await read()
    }
    assert(JSON.stringify(got) === JSON.stringify(want), `${what} (shown: ${JSON.stringify(got)}, wanted ${JSON.stringify(want)})`)
  }
  const meta = async (rel: string, file: string): Promise<Record<string, unknown>> => JSON.parse(await fs.readFile(join(root, rel, file), 'utf8')) as Record<string, unknown>
  const markTab = async (p: Page, name: string, label: 'Mark inactive' | 'Mark active'): Promise<void> => {
    await p.locator('.section-tabs .tab', { hasText: new RegExp(`^(▣ )?${name}$`) }).click({ button: 'right' })
    await p.locator('.context-item', { hasText: new RegExp(`^${label}$`) }).click()
  }
  await settle(() => tabs(page), 'Archive Batch Surveys Target', 'sections and groups are shown A to Z')
  await markTab(page, 'Batch', 'Mark inactive')
  await settle(() => tabs(page), 'Archive Surveys Target ~Batch', 'an inactive section moves after the active tabs')
  const look = await page.locator('.section-tabs .tab', { hasText: /^Batch$/ }).evaluate((el) => ({ on: el.classList.contains('on'), color: getComputedStyle(el).color, border: getComputedStyle(el).borderTopColor }))
  assert(look.on && look.color === 'rgb(138, 137, 131)' && look.border === 'rgb(196, 194, 187)', `the inactive tab is grey and stays open (${JSON.stringify(look)})`)
  assert((await meta(batch, 'section.json'))['inactive'] === true, 'the mark is kept in section.json')
  await markTab(page, 'Archive', 'Mark inactive')
  await settle(() => tabs(page), 'Surveys Target ~Archive ~Batch', 'an inactive group joins the inactive tabs, A to Z')
  assert((await meta(archive, 'group.json'))['inactive'] === true, 'the mark is kept in group.json')
  // Pages: Batch is still open.
  const batchRows = await rows(page)
  const onePage = await fs.readFile(join(root, batch, 'One.page', 'page.json'), 'utf8')
  await page.locator('.page-row', { hasText: /^One/ }).click({ button: 'right' })
  await page.locator('.context-item', { hasText: /^Mark inactive$/ }).click()
  await settle(() => rows(page), [...batchRows.filter((t) => t !== 'One'), '~One'], 'an inactive page moves to the end of the list')
  const rowLook = await page.locator('.page-row', { hasText: /^One/ }).evaluate((el) => getComputedStyle(el).color)
  assert(rowLook === 'rgb(138, 137, 131)', `the inactive page is grey (${rowLook})`)
  const oneId = (JSON.parse(onePage) as PageDoc).id
  assert(JSON.stringify((await meta(batch, 'section.json'))['inactivePages']) === JSON.stringify([oneId]), 'the page is listed as inactive in section.json, by its ID')
  assert((await fs.readFile(join(root, batch, 'One.page', 'page.json'), 'utf8')) === onePage, 'the inactive page itself is not touched')
  // Two pages at once, then one made active again; the inactive ones keep the section's order.
  const [a, b] = batchRows.filter((t) => t !== 'One')
  await page.locator('.page-row', { hasText: new RegExp(`^${a}`) }).click()
  await page.locator('.page-row', { hasText: new RegExp(`^${b}`) }).click({ modifiers: [mod] })
  await page.locator('.page-row', { hasText: new RegExp(`^${b}`) }).click({ button: 'right' })
  await page.locator('.context-item', { hasText: /^Mark 2 pages inactive$/ }).click()
  const marked = new Set(['One', a, b])
  await settle(() => rows(page), [...batchRows.filter((t) => !marked.has(t)), ...batchRows.filter((t) => marked.has(t)).map((t) => `~${t}`)], 'two selected pages are marked inactive together')
  await page.locator('.page-row', { hasText: /^One/ }).click({ button: 'right' })
  await page.locator('.context-item', { hasText: /^Mark active$/ }).click()
  marked.delete('One')
  const shownBatch = [...batchRows.filter((t) => !marked.has(t)), ...batchRows.filter((t) => marked.has(t)).map((t) => `~${t}`)]
  await settle(() => rows(page), shownBatch, 'a page marked active again goes back to its place')
  // Opening the notebook's top level opens the first active section, not an inactive one.
  await page.locator('.crumb', { hasText: 'Phase 6 notebook' }).first().click()
  await page.waitForSelector('.tab.on:has-text("Surveys")')
  // The marks hold when the notebook is opened again (the tree then comes from the index).
  await app.close()
  const app2 = await electron.launch({ args: [resolve(process.env['E2E_OUT'] ?? 'out-e2e', 'main/index.js'), `--user-data-dir=${userData}`], cwd: resolve('.'), env: { ...process.env, PAGEBINDER_OPEN: root } })
  const page2 = await app2.firstWindow()
  useApp(app2)
  shownPage = page2
  await page2.waitForSelector('.section-tabs')
  await settle(() => tabs(page2), 'Surveys Target ~Archive ~Batch', 'the inactive tabs stay at the end after reopening')
  await page2.locator('.section-tabs .tab', { hasText: /^Batch$/ }).click()
  await settle(() => rows(page2), shownBatch, 'the inactive pages stay at the end after reopening')
  await markTab(page2, 'Batch', 'Mark active')
  await settle(() => tabs(page2), 'Batch Surveys Target ~Archive', 'a section marked active again goes back to its alphabetical place')
  assert(!('inactive' in (await meta(batch, 'section.json'))), 'marking a section active again removes the field')
  step('sections, groups, and pages marked inactive turn grey and move to the end, and stay so when reopened')

  // 11. Moving or renaming the section that holds the open page keeps that page open, and what is
  //     typed afterwards is saved in the section's new place. A page copied before is still pasted
  //     from there. Copying the section opens the copy's first page (1.2.6).
  const saved = async (rel: string): Promise<string> => JSON.stringify((JSON.parse(await fs.readFile(join(root, rel, 'page.json'), 'utf8')) as PageDoc).objects)
  const gone = (rel: string): Promise<boolean> => fs.stat(join(root, rel)).then(() => false, () => true)
  const stillOpen = async (section: string, what: string): Promise<void> => {
    await page2.waitForSelector(`.tab.on:has-text("${section}")`)
    await page2.waitForSelector('.page-row.on:has-text("Kept open")', { timeout: 10000 })
    assert(await page2.locator('.text-container', { hasText: 'Written before the move' }).count(), `${what}: the page stays open on the canvas`)
    assert(!(await page2.locator('.error-bar').count()), `${what}: no error is shown (${await page2.locator('.error-bar').allTextContents()})`)
  }
  const typeAndSave = async (words: string): Promise<void> => {
    await page2.locator('.text-container', { hasText: 'Written before the move' }).locator('.tiptap').click()
    await page2.waitForTimeout(150)
    // To the end of the box's text (on macOS Home and End scroll instead of moving the caret).
    await page2.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End')
    await page2.keyboard.type(words)
    await saveViaMenu(page2)
  }
  await page2.locator('.tab.add').click()
  await page2.locator('.context-item', { hasText: /^New section…$/ }).click()
  await page2.locator('.dialog input').fill('Moving')
  await page2.locator('.dialog button[type=submit]').click()
  await page2.waitForSelector('.tab.on:has-text("Moving")')
  await page2.locator('.page-row.add').click()
  await page2.locator('.page-row.renaming input').fill('Kept open')
  await page2.keyboard.press('Enter')
  await page2.waitForSelector('.page-row.on:has-text("Kept open")')
  await page2.locator('.canvas-scroll').evaluate((el) => el.scrollTo(0, 0))
  await newBox(page2, 300, 400)
  await page2.keyboard.type('Written before the move')
  await saveViaMenu(page2)
  assert((await saved('Moving/Kept open.page')).includes('Written before the move'), 'the new page is saved in its section')
  await page2.locator('.page-row', { hasText: 'Kept open' }).click({ button: 'right' })
  await page2.locator('.context-item', { hasText: 'Copy page' }).click()
  // Move the open section into the Archive group.
  await page2.locator('.tab.on').click({ button: 'right' })
  await page2.locator('.context-item', { hasText: 'Move or copy' }).click()
  await page2.locator('.target-row', { hasText: 'Archive' }).click()
  await page2.locator('.dialog button', { hasText: 'Move' }).click()
  await page2.waitForSelector('.dialog', { state: 'detached' })
  await page2.waitForSelector('.crumb.current:has-text("Archive")')
  await stillOpen('Moving', 'after a move')
  await typeAndSave(' and after it')
  assert((await saved('Archive/Moving/Kept open.page')).includes('and after it'), 'a change after the move is saved in the section\'s new place')
  assert(await gone('Moving'), 'nothing is left or written at the section\'s old place')
  // Rename it.
  await page2.locator('.tab.on').click({ button: 'right' })
  await page2.locator('.context-item', { hasText: /^Rename…$/ }).click()
  await page2.locator('.dialog input').fill('Moved and renamed')
  await page2.locator('.dialog button[type=submit]').click()
  await stillOpen('Moved and renamed', 'after a rename')
  assert(await page2.locator('.crumb.current', { hasText: 'Archive' }).count(), 'the breadcrumb stays on the group')
  await typeAndSave(' then renamed')
  assert((await saved('Archive/Moved and renamed/Kept open.page')).includes('then renamed'), 'a change after the rename is saved in the section\'s new place')
  assert(await gone('Archive/Moving'), 'nothing is left or written under the old name')
  // The page copied before the move and the rename is pasted from where it is now.
  await page2.locator('.section-tabs .tab', { hasText: /^Old$/ }).click()
  await page2.waitForSelector('.tab.on:has-text("Old")')
  await page2.locator('.page-list-head .icon').click()
  await page2.locator('.context-item', { hasText: 'Paste page here: Kept open' }).click()
  await page2.waitForSelector('.page-row.on:has-text("Kept open")')
  assert((await saved('Archive/Old/Kept open.page')).includes('then renamed'), 'the copied page is pasted from its section\'s new place')
  assert(!(await page2.locator('.error-bar').count()), `pasting the copied page shows no error (${await page2.locator('.error-bar').allTextContents()})`)
  // Copy the section to the notebook's top level: the copy opens on its first page, and a change
  // there is saved in the copy only.
  await page2.locator('.section-tabs .tab', { hasText: /^Moved and renamed$/ }).click()
  await stillOpen('Moved and renamed', 'back in the renamed section')
  await page2.locator('.tab.on').click({ button: 'right' })
  await page2.locator('.context-item', { hasText: 'Move or copy' }).click()
  await page2.locator('.target-row', { hasText: 'Phase 6 notebook' }).click()
  await page2.locator('.dialog button', { hasText: 'Copy' }).click()
  await page2.waitForSelector('.dialog', { state: 'detached' })
  await page2.waitForSelector('.crumb.current:has-text("Phase 6 notebook")')
  await stillOpen('Moved and renamed', 'after a copy')
  await typeAndSave(' in the copy')
  assert((await saved('Moved and renamed/Kept open.page')).includes('in the copy'), 'a change in the copy is saved in the copy')
  assert(!(await saved('Archive/Moved and renamed/Kept open.page')).includes('in the copy'), 'the original is not changed')
  // Moving a section that does not hold the open page shows it where it went, on its first page.
  await page2.locator('.section-tabs .tab', { hasText: /^Target$/ }).click({ button: 'right' })
  await page2.locator('.context-item', { hasText: 'Move or copy' }).click()
  await page2.locator('.target-row', { hasText: 'Archive' }).click()
  await page2.locator('.dialog button', { hasText: 'Move' }).click()
  await page2.waitForSelector('.dialog', { state: 'detached' })
  await page2.waitForSelector('.crumb.current:has-text("Archive")')
  await page2.waitForSelector('.tab.on:has-text("Target")')
  await page2.waitForSelector('.page-row.on', { timeout: 10000 })
  const targetOpen = await page2.locator('.page-row.on .page-title-text').textContent()
  assert(['One', 'Three'].includes(targetOpen ?? ''), `the moved section opens on its first page (${targetOpen})`)
  assert(!(await page2.locator('.error-bar').count()), `moving another section shows no error (${await page2.locator('.error-bar').allTextContents()})`)
  step('moving, renaming, or copying the section that holds the open page keeps a page open and saves to the right place')

  await app2.close()
  process.stdout.write(`\nPASS. Notebook kept at ${root}\n`)
}

main().catch(async (err) => {
  process.stderr.write(`FAIL: ${(err as Error).stack ?? String(err)}\n`)
  if (shownPage) {
    try {
      const size = await shownPage.evaluate(() => `window ${window.innerWidth}x${window.innerHeight}, screen ${screen.width}x${screen.height}`)
      process.stderr.write(`  ${size}\n`)
      const dir = process.env['E2E_SHOTS']
      if (dir) {
        await fs.mkdir(dir, { recursive: true })
        await shownPage.screenshot({ path: join(dir, 'phase6-failure.png') })
      }
    } catch {
      /* the window may already be gone */
    }
  }
  process.exit(1)
})
