/// <reference lib="dom" />
/**
 * The View menu through the real Electron window: full screen and the bar that leaves it, the page
 * centred in the window or aligned left, and section groups in the page list. This suite has its own
 * settings folder, because the
 * View menu's settings are kept there (view-settings.json) and must not reach the suites that share one.
 *   npx tsx scripts/e2e-view.ts
 */
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'
import { useApp, saveViaMenu } from './e2e-save'
import { promises as fs } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createNotebook } from '../src/main/storage/notebook'
import { createGroup, createSection, setContainerInactive, setPagesInactive } from '../src/main/storage/section'
import { createPage, savePage } from '../src/main/storage/page'
import { copyPage } from '../src/main/storage/copymove'
import { ensureTemplatesNotebook } from '../src/main/storage/templates'
import type { CanvasObject, NotebookMeta, PageDoc } from '../src/shared/types'

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERT: ${msg}`)
}
function step(s: string): void {
  process.stdout.write(`  ✓ ${s}\n`)
}

/** The window, kept so a failure can be photographed (E2E_SHOTS) with its size on record. */
let shownPage: Page | undefined

async function launch(userData: string, root: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: [resolve(process.env['E2E_OUT'] ?? 'out-e2e', 'main/index.js'), `--user-data-dir=${userData}`],
    cwd: resolve('.'),
    env: { ...process.env, PAGEBINDER_OPEN: root }
  })
  const page = await app.firstWindow()
  useApp(app)
  shownPage = page
  await page.waitForSelector('.section-tabs')
  return { app, page }
}

/** Send a menu command to the window, as the menu does. */
async function menu(app: ElectronApplication, channel: string): Promise<void> {
  await app.evaluate(({ BrowserWindow }, ch: string) => BrowserWindow.getAllWindows()[0]!.webContents.send(ch), channel)
}

/**
 * View > Toggle Full Screen, clicked through the menu item itself (a key press from a test never
 * reaches a menu shortcut). Waits for the window to enter or leave full screen, 4 s at most: macOS
 * ignores the request from a window that is not the active one, and animates the change.
 */
async function toggleFullScreen(app: ElectronApplication, wanted: boolean): Promise<{ inFull: boolean; focused: boolean }> {
  return app.evaluate(
    async ({ BrowserWindow, Menu }, on: boolean) => {
      const win = BrowserWindow.getAllWindows()[0]!
      await new Promise<void>((r) => {
        const t = setTimeout(r, 4000)
        win.once((on ? 'enter-full-screen' : 'leave-full-screen') as 'enter-full-screen', () => {
          clearTimeout(t)
          r()
        })
        Menu.getApplicationMenu()!.getMenuItemById('toggleFullScreen')!.click()
      })
      // On Windows the window reports full screen only just after the event.
      for (let i = 0; i < 40 && win.isFullScreen() !== on; i++) await new Promise((r) => setTimeout(r, 50))
      return { inFull: win.isFullScreen(), focused: win.isFocused() }
    },
    wanted
  )
}

/** Wait until the window has left full screen (after the bar's button), 4 s at most. */
async function leftFullScreen(app: ElectronApplication): Promise<boolean> {
  return app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]!
    for (let i = 0; i < 80 && win.isFullScreen(); i++) await new Promise((r) => setTimeout(r, 50))
    return !win.isFullScreen()
  })
}

/** Wait until the full-screen bar has shown (`hint`: the reminder on entering) and finished sliding in. */
async function barShown(page: Page, hint: boolean, timeout: number): Promise<void> {
  await page.waitForSelector(hint ? '.fullscreen-bar.hint' : '.fullscreen-bar:not(.hint)', { timeout })
  await page.waitForFunction(() => document.querySelector('.fullscreen-bar')?.getAnimations().length === 0)
}

/** Whether the element on top at a point is inside `selector`. */
async function onTop(page: Page, selector: string, x: number, y: number): Promise<boolean> {
  return page.evaluate(({ sel, px, py }) => !!document.elementFromPoint(px, py)?.closest(sel), { sel: selector, px: x, py: y })
}

/**
 * Where the page sits. `off`: the paper's centre less the centre of the scroll area's content box;
 * `left`: the page area's left edge less that content box's; `paperAt`: the paper's left edge less
 * the page area's (positions on the page are measured from the page area's corner); all in window
 * pixels. `margin`: the gap set left of the page area. `view` and `paper`: the content box's and the
 * paper's widths on screen. `canvasWidth`: the page area's width in page pixels. `sideways`: the
 * scroll area scrolls sideways.
 */
interface Placement {
  off: number
  left: number
  paperAt: number
  margin: string
  view: number
  paper: number
  canvasWidth: number
  sideways: boolean
}
async function placement(page: Page): Promise<Placement> {
  return page.evaluate(() => {
    const scroll = document.querySelector('.canvas-scroll') as HTMLElement
    const s = getComputedStyle(scroll)
    const view = scroll.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight)
    const contentLeft = scroll.getBoundingClientRect().left + scroll.clientLeft + parseFloat(s.paddingLeft)
    const paper = document.querySelector('.paper')!.getBoundingClientRect()
    const canvas = document.querySelector('.canvas') as HTMLElement
    return {
      off: Math.round((paper.left + paper.width / 2 - (contentLeft + view / 2)) * 10) / 10,
      left: Math.round((canvas.getBoundingClientRect().left - contentLeft) * 10) / 10,
      paperAt: Math.round((paper.left - canvas.getBoundingClientRect().left) * 10) / 10,
      margin: getComputedStyle(document.querySelector('.canvas-zoom')!).marginLeft,
      view,
      paper: paper.width,
      canvasWidth: canvas.offsetWidth,
      sideways: scroll.scrollWidth > scroll.clientWidth
    }
  })
}

/** Read where the page sits until `ok` holds, 3 s at most; the last reading either way. */
async function placementWhen(page: Page, ok: (p: Placement) => boolean): Promise<Placement> {
  let p = await placement(page)
  for (let i = 0; i < 30 && !ok(p); i++) {
    await page.waitForTimeout(100)
    p = await placement(page)
  }
  return p
}

/** Centred: the paper's centre within 2 px of the scroll area's, wherever the paper fits beside the page list. */
const centred = (p: Placement): boolean => (p.view >= p.paper ? Math.abs(p.off) <= 2 : p.margin === '0px')
/**
 * Centred with no sideways scroll bar, where there is room for a gap beside the paper. Where there is
 * none (the paper wider than the space beside the page list, as on GitHub's 1024 px macOS window),
 * the page is at the left with the 160 px beside it, and scrolls sideways as in 1.2.5.
 */
const centredInView = (p: Placement): boolean => centred(p) && (p.margin === '0px' || !p.sideways)
/** Wide enough to tell a centred page from one at the left: the paper fits with a gap beside it. */
const roomy = (p: Placement): boolean => p.view > p.paper + 2
/** At the left, as in 1.2.5: no gap, the page area starting at the scroll area's padding. */
const atLeft = (p: Placement): boolean => p.margin === '0px' && Math.abs(p.left) <= 0.5

/** Zoom with the View menu's commands, from 100% in 10% steps, and wait until the page shows it. */
async function zoomTo(app: ElectronApplication, page: Page, wanted: number): Promise<void> {
  await menu(app, 'menu:zoomReset')
  const steps = Math.round((wanted - 1) * 10)
  for (let i = 0; i < Math.abs(steps); i++) await menu(app, steps > 0 ? 'menu:zoomIn' : 'menu:zoomOut')
  await page.waitForFunction((z) => Number((document.querySelector('.canvas') as HTMLElement | null)?.dataset['zoom']) === z, wanted)
}

/** View > Align Page Left as the menu holds it. */
async function alignItem(app: ElectronApplication): Promise<{ label: string; type: string; checked: boolean } | null> {
  return app.evaluate(({ Menu }) => {
    const found = Menu.getApplicationMenu()!.getMenuItemById('alignPageLeft')
    return found ? { label: found.label, type: found.type, checked: found.checked } : null
  })
}

/** Click View > Align Page Left through the menu item itself (a click flips its tick first, as in the real menu). */
async function clickAlignLeft(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('alignPageLeft')!.click())
}

/** Wait until view-settings.json says Align Page Left is `on`, 3 s at most. */
async function savedAlignLeft(userData: string, on: boolean): Promise<boolean> {
  for (let i = 0; i < 60; i++) {
    try {
      if ((JSON.parse(await fs.readFile(join(userData, 'view-settings.json'), 'utf8')) as { alignPageLeft?: unknown }).alignPageLeft === on) return true
    } catch {
      /* not written yet */
    }
    await new Promise((r) => setTimeout(r, 50))
  }
  return false
}

/** A View menu checkbox as the menu holds it. */
async function viewItem(app: ElectronApplication, id: string): Promise<{ label: string; type: string; checked: boolean } | null> {
  return app.evaluate(({ Menu }, key: string) => {
    const found = Menu.getApplicationMenu()!.getMenuItemById(key)
    return found ? { label: found.label, type: found.type, checked: found.checked } : null
  }, id)
}

/** Click a View menu checkbox through the menu item itself. */
async function clickViewItem(app: ElectronApplication, id: string): Promise<void> {
  await app.evaluate(({ Menu }, key: string) => Menu.getApplicationMenu()!.getMenuItemById(key)!.click(), id)
}

/** Wait until view-settings.json holds `value` for `key`, 3 s at most. */
async function savedView(userData: string, key: string, value: boolean): Promise<boolean> {
  for (let i = 0; i < 60; i++) {
    try {
      if ((JSON.parse(await fs.readFile(join(userData, 'view-settings.json'), 'utf8')) as Record<string, unknown>)[key] === value) return true
    } catch {
      /* not written yet */
    }
    await new Promise((r) => setTimeout(r, 50))
  }
  return false
}

/** A row of the page list with groups, by its rel. */
const treeRow = (page: Page, rel: string): ReturnType<Page['locator']> => page.locator(`.page-tree [role=treeitem][data-rel="${rel}"]`)

/** Whether a group's or section's row in the page list with groups is open ('true'), closed ('false'), or not shown (null). */
async function expanded(page: Page, rel: string): Promise<string | null> {
  const row = treeRow(page, rel)
  return (await row.count()) ? row.getAttribute('aria-expanded') : null
}

/** Wait until a section.json lists exactly these inactive page IDs (in any order), 5 s at most. */
async function inactiveIds(file: string, ids: string[]): Promise<string[]> {
  let got: string[] = []
  for (let i = 0; i < 100; i++) {
    got = ((JSON.parse(await fs.readFile(file, 'utf8')) as { inactivePages?: string[] }).inactivePages ?? []).slice().sort()
    if (JSON.stringify(got) === JSON.stringify([...ids].sort())) break
    await new Promise((r) => setTimeout(r, 50))
  }
  return got
}

async function main(): Promise<void> {
  const base = join(tmpdir(), `pagebinder-e2e-view-${Date.now()}`)
  await fs.mkdir(base, { recursive: true })
  const userData = join(base, 'userData')
  const root = await createNotebook(base, 'View notebook')
  const notes = await createSection(root, '', 'Notes', '#1D9E75')
  const first = await createPage(root, notes, 'First page')
  const pageFile = (name: string): string => join(root, first.relPath, name)

  const { app, page } = await launch(userData, root)
  const mac = process.platform === 'darwin'

  // 1. A new computer has the default View settings, and the window starts out of full screen.
  const settings = await page.evaluate(() => window.pagebinder.view.get())
  assert(JSON.stringify(settings) === JSON.stringify({ alignPageLeft: false, groupsInPageList: false }), `default View settings (${JSON.stringify(settings)})`)
  assert((await page.evaluate(() => window.pagebinder.fullScreen.get())) === false, 'the window starts out of full screen')
  const item = await app.evaluate(({ Menu }) => {
    const found = Menu.getApplicationMenu()!.getMenuItemById('toggleFullScreen')
    return found ? { label: found.label, accelerator: found.accelerator ?? '' } : null
  })
  assert(item?.label === 'Toggle Full Screen' && item.accelerator === (mac ? 'Ctrl+Cmd+F' : 'F11'), `View > Toggle Full Screen with ${mac ? 'Ctrl+Cmd+F' : 'F11'} (${JSON.stringify(item)})`)
  assert((await page.locator('.fullscreen-edge, .fullscreen-bar').count()) === 0, 'no full-screen bar outside full screen')
  step('the View settings start at their defaults, and no full-screen bar shows outside full screen')

  // 2. Full screen on Windows: a reminder on entering, then a bar at the top edge with a way out.
  //    macOS shows its own menu bar at the top in full screen, so nothing is added there.
  const entered = await toggleFullScreen(app, true)
  if (!entered.inFull) {
    // macOS ignores a full-screen request from a window that is not the active one, which happens when
    // someone is using the computer while the tests run. The window is never pulled to the front for this.
    assert(mac && !entered.focused, `the window enters full screen (${JSON.stringify(entered)})`)
    process.stdout.write('    (full screen not checked: the test window is not the active window)\n')
  } else if (mac) {
    await page.waitForTimeout(500)
    assert((await page.locator('.fullscreen-edge, .fullscreen-bar').count()) === 0, 'macOS: no bar in full screen')
    assert(!(await toggleFullScreen(app, false)).inFull, 'macOS: the window leaves full screen')
    step('macOS: full screen adds no bar (the system shows its menu bar at the top)')
  } else {
    // The page hears of full screen and shows the reminder for a few seconds.
    await barShown(page, true, 5000)
    const hint = await page.locator('.fullscreen-bar').innerText()
    assert(/Press F11 or move the pointer to the top to exit full screen/.test(hint) && /Exit full screen/.test(hint), `the reminder names F11 and the top edge (${hint})`)
    assert((await page.evaluate(() => window.pagebinder.fullScreen.get())) === true, 'the page can ask whether its window is in full screen')
    // The edge strip lies above the toolbar's controls, never over them.
    const nb = (await page.locator('.notebook-button').boundingBox())!
    assert(await onTop(page, '.notebook-button', nb.x + nb.width / 2, Math.ceil(nb.y)), `the edge strip leaves the top of the notebook button free (button at y ${nb.y})`)
    assert(await onTop(page, '.fullscreen-edge', 300, 1), 'the edge strip runs along the top of the window')
    await page.mouse.move(300, 400)
    await page.waitForSelector('.fullscreen-bar', { state: 'detached', timeout: 8000 })
    step('entering full screen shows a reminder that F11 or the top edge leads out, which goes by itself')

    // A quick move that touches the top edge on its way to the toolbar does not bring the bar over it,
    // not even for a moment (the page notes any bar that appears).
    await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>
      w['__barSeen'] = false
      const watch = new MutationObserver(() => {
        if (document.querySelector('.fullscreen-bar')) w['__barSeen'] = true
      })
      watch.observe(document.body, { childList: true, subtree: true })
      w['__barWatch'] = watch
    })
    await page.mouse.move(300, 0)
    await page.mouse.move(300, 400)
    await page.waitForTimeout(700)
    const barSeen = await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>
      ;(w['__barWatch'] as MutationObserver).disconnect()
      return w['__barSeen'] === true
    })
    assert(!barSeen, 'a quick pass over the top edge does not bring the bar')
    // The pointer resting at the top edge brings the bar; it stays while the pointer is on it and goes when it leaves.
    await page.mouse.move(300, 0)
    await barShown(page, false, 3000)
    const bar = (await page.locator('.fullscreen-bar').boundingBox())!
    assert(Math.abs(bar.y) < 1, `the bar sits at the top edge (y ${bar.y})`)
    await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2)
    await page.waitForTimeout(700)
    assert((await page.locator('.fullscreen-bar').count()) === 1, 'the bar stays while the pointer is on it')
    await page.mouse.move(bar.x + bar.width / 2, 400)
    await page.waitForSelector('.fullscreen-bar', { state: 'detached', timeout: 3000 })
    // The pointer can reach the edge far from the bar: leaving the edge, it gets longer to reach the bar.
    await page.mouse.move(40, 0)
    await barShown(page, false, 3000)
    await page.mouse.move(40, 200)
    await page.waitForTimeout(600)
    assert((await page.locator('.fullscreen-bar').count()) === 1, 'the bar waits a moment for the pointer to come from the far end of the edge')
    await page.waitForSelector('.fullscreen-bar', { state: 'detached', timeout: 3000 })
    // Dragging to the top edge with the button held (moving an object, say) does not bring it.
    await page.mouse.move(300, 400)
    await page.mouse.down()
    await page.mouse.move(300, 0, { steps: 4 })
    await page.mouse.up()
    await page.waitForTimeout(500)
    assert((await page.locator('.fullscreen-bar').count()) === 0, 'a drag to the top edge does not bring the bar')
    await page.mouse.move(300, 400)
    step('the pointer resting at the top edge brings the bar, which goes once the pointer leaves it; a quick pass or a drag does not')

    // Exit full screen leaves it, and the bar and edge strip go with it.
    await page.mouse.move(300, 0)
    await page.locator('.fullscreen-bar button', { hasText: 'Exit full screen' }).click()
    assert(await leftFullScreen(app), 'Exit full screen leaves full screen')
    await page.waitForSelector('.fullscreen-edge', { state: 'detached', timeout: 3000 })
    assert((await page.locator('.fullscreen-bar').count()) === 0, 'no bar after leaving full screen')
    step('Exit full screen in the bar leaves full screen')

    // The bar sits above an open dialog, works there, and leaves the dialog open.
    await menu(app, 'menu:properties')
    await page.waitForSelector('.dialog.properties')
    assert((await toggleFullScreen(app, true)).inFull, 'the window enters full screen again with a dialog open')
    await barShown(page, true, 5000)
    const exit = page.locator('.fullscreen-bar button', { hasText: 'Exit full screen' })
    const eb = (await exit.boundingBox())!
    assert(await onTop(page, '.fullscreen-bar', eb.x + eb.width / 2, eb.y + eb.height / 2), 'the bar is above the dialog and its backdrop')
    await exit.click()
    assert(await leftFullScreen(app), 'Exit full screen works with a dialog open')
    await page.waitForSelector('.fullscreen-edge', { state: 'detached', timeout: 3000 })
    assert((await page.locator('.dialog.properties').count()) === 1, 'the dialog stays open')
    await page.keyboard.press('Escape')
    await page.waitForSelector('.dialog.properties', { state: 'detached' })
    step('the bar sits above an open dialog and leaves full screen without closing it')
  }

  // 3. The page is centred beside the page list wherever it fits, with no sideways scroll bar. The
  //    gap is outside the page: the paper stays at the page area's corner, and what is put on the
  //    page is saved where it was put on the paper.
  await page.waitForSelector('.paper')
  const item0 = await alignItem(app)
  assert(item0?.label === 'Align Page Left' && item0.type === 'checkbox' && !item0.checked, `View > Align Page Left is an unticked checkbox (${JSON.stringify(item0)})`)
  const at100 = await placementWhen(page, centredInView)
  assert(centredInView(at100), `the page is centred at 100%, with no sideways scroll bar where the paper fits (${JSON.stringify(at100)})`)
  assert(Math.abs(at100.paperAt) <= 0.5, `the paper is at the page area's corner, the gap outside it (${JSON.stringify(at100)})`)
  await page.locator('.canvas').click({ button: 'right', position: { x: 200, y: 300 } })
  await page.locator('.context-item', { hasText: /^Text box$/ }).click()
  await page.waitForTimeout(250)
  await page.keyboard.type('Put here')
  await saveViaMenu(page)
  const put = (JSON.parse(await fs.readFile(pageFile('page.json'), 'utf8')) as PageDoc).objects.find((o) => o.kind === 'text' && JSON.stringify(o.content).includes('Put here'))
  assert(put && Math.abs(put.x - 200) <= 1 && Math.abs(put.y - 288) <= 1, `a text box put in at 200,300 on the paper is saved there (${put ? `${put.x},${put.y}` : 'not saved'})`)
  // At 50% the paper fits beside the page list on every test window, GitHub's small macOS one too.
  await zoomTo(app, page, 0.5)
  const at50 = await placementWhen(page, centredInView)
  assert(roomy(at50) && centredInView(at50) && Math.abs(at50.paperAt) <= 0.5, `the page is centred at 50%, the paper at the page area's corner (${JSON.stringify(at50)})`)
  step(`the page is centred in the window (${at100.margin} to its left at 100%, ${at50.margin} at 50%), and positions on it stay measured from the paper`)

  // Zoomed in beyond the window, the page goes to the left with a sideways scroll bar, as before.
  await zoomTo(app, page, 2)
  const at200 = await placementWhen(page, (p) => p.margin === '0px' && p.sideways)
  assert(at200.margin === '0px' && at200.sideways, `at 200% the page is at the left and scrolls sideways (${JSON.stringify(at200)})`)
  await zoomTo(app, page, 1)
  const back100 = await placementWhen(page, centredInView)
  assert(centredInView(back100), `back at 100% the page is centred again (${JSON.stringify(back100)})`)
  step('zoomed in beyond the window, the page goes to the left and scrolls sideways; zoomed back, it is centred again')

  // 4. View > Align Page Left puts the page back at the left, laid out exactly as in 1.2.5. It is a
  //    setting of this computer: the page's files are untouched and nothing waits to be saved.
  const json0 = await fs.readFile(pageFile('page.json'))
  const html0 = await fs.readFile(pageFile('page.html'))
  await clickAlignLeft(app)
  const left = await placementWhen(page, atLeft)
  assert(atLeft(left), `Align Page Left puts the page at the left (${JSON.stringify(left)})`)
  assert(left.canvasWidth === Math.round(left.paper) + 160, `the page area is as wide as in 1.2.5 (${left.canvasWidth} for paper ${left.paper})`)
  assert(await savedAlignLeft(userData, true), 'view-settings.json says alignPageLeft true')
  assert((await alignItem(app))?.checked === true, 'View > Align Page Left is ticked')
  assert((await page.evaluate(() => window.pagebinder.view.get())).alignPageLeft === true, 'the page hears the new setting')
  await page.waitForTimeout(300)
  assert(json0.equals(await fs.readFile(pageFile('page.json'))) && html0.equals(await fs.readFile(pageFile('page.html'))), 'page.json and page.html are unchanged')
  assert((await page.locator('.save-status.unsaved, .save-status.saving').count()) === 0, 'nothing on the page waits to be saved')
  // Where the paper does not fit at 100% (a small window), centred and left look the same there, so
  // the page is also checked at 50%, where centred it would have a gap beside it.
  await zoomTo(app, page, 0.5)
  const left50 = await placementWhen(page, atLeft)
  assert(roomy(left50) && atLeft(left50), `at 50% too the page is at the left, with no gap (${JSON.stringify(left50)})`)
  step('View > Align Page Left puts the page at the left as in 1.2.5, keeps it in view-settings.json, and leaves the page untouched')

  // After a restart the menu is still ticked and the page still at the left; unticking it centres the
  // page again. Both are checked at 50%, where the two differ on every test window.
  await app.close()
  const again = await launch(userData, root)
  assert((await alignItem(again.app))?.checked === true, 'View > Align Page Left is still ticked after a restart')
  await again.page.waitForSelector('.paper')
  await zoomTo(again.app, again.page, 0.5)
  const leftAgain = await placementWhen(again.page, atLeft)
  assert(roomy(leftAgain) && atLeft(leftAgain), `after a restart the page is still at the left (${JSON.stringify(leftAgain)})`)
  await clickAlignLeft(again.app)
  assert(await savedAlignLeft(userData, false), 'view-settings.json says alignPageLeft false again')
  assert((await alignItem(again.app))?.checked === false, 'View > Align Page Left is unticked')
  const centredAgain = await placementWhen(again.page, centredInView)
  assert(roomy(centredAgain) && centredInView(centredAgain) && centredAgain.margin !== '0px', `unticked, the page is centred again (${JSON.stringify(centredAgain)})`)
  step('Align Page Left is remembered after a restart, and unticking it centres the page again')
  await again.app.close()

  await groupsInPageList(base, userData)
  await lastPageInSection(base, userData)
  await copiedPageShowsItsOwnText(base, userData)
  process.stdout.write(`\nPASS: view. Files kept at ${base}\n`)
}

/**
 * 5. View > Show Groups in Page List: the page list shows the whole notebook, its groups and sections
 *    folding, several open at once. A notebook with a group of client groups, a second group, sections
 *    of its own, and inactive items.
 */
async function groupsInPageList(base: string, userData: string): Promise<void> {
  const root = await createNotebook(base, 'Groups notebook')
  const notebookId = (JSON.parse(await fs.readFile(join(root, 'notebook.json'), 'utf8')) as NotebookMeta).id
  const inbox = await createSection(root, '', 'Inbox', '#378ADD')
  await createPage(root, inbox, 'Inbox note')
  const inboxOld = await createPage(root, inbox, 'Inbox old')
  await setPagesInactive(root, inbox, [inboxOld.doc.id], true)
  const clients = await createGroup(root, '', 'Clients')
  const jane = await createGroup(root, clients, 'Doe, Jane')
  const rex = await createSection(root, jane, 'Rex', '#D85A30')
  const rexVisit = await createPage(root, rex, 'Rex visit')
  await createPage(root, rex, 'Rex shots')
  const tom = await createSection(root, jane, 'Tom', '#639922')
  const tomVisit = await createPage(root, tom, 'Tom visit')
  const suppliers = await createGroup(root, '', 'Suppliers')
  const feed = await createSection(root, suppliers, 'Feed', '#EF9F27')
  const feedOrder = await createPage(root, feed, 'Feed order')
  const feedBill = await createPage(root, feed, 'Feed bill')
  // A long section, so the list has to scroll.
  const zoo = await createGroup(root, '', 'Zoo')
  const pens = await createSection(root, zoo, 'Pens', '#7F77DD')
  const penPages: string[] = []
  for (let n = 1; n <= 50; n++) penPages.push((await createPage(root, pens, `Pen ${String(n).padStart(2, '0')}`)).relPath)
  const archive = await createGroup(root, '', 'Archive')
  const past = await createSection(root, archive, 'Past')
  await createPage(root, past, 'Past page')
  await setContainerInactive(root, archive, true)
  const old = await createSection(root, '', 'Old notes')
  await createPage(root, old, 'Old note')
  await setContainerInactive(root, old, true)
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  // The list's open and closed rows are kept on this computer, never in the notebook's files.
  const containerFiles = new Map<string, string>()
  for (const file of [join(root, 'notebook.json'), join(root, clients, 'group.json'), join(root, jane, 'group.json'), join(root, suppliers, 'group.json'), join(root, archive, 'group.json')]) containerFiles.set(file, await fs.readFile(file, 'utf8'))

  const { app, page } = await launch(userData, root)
  // Off by default: the page list as before, and an unticked checkbox right after Align Page Left.
  const item0 = await viewItem(app, 'groupsInPageList')
  assert(item0?.label === 'Show Groups in Page List' && item0.type === 'checkbox' && !item0.checked, `View > Show Groups in Page List is an unticked checkbox (${JSON.stringify(item0)})`)
  const order = await app.evaluate(({ Menu }) => {
    const view = Menu.getApplicationMenu()!.items.find((m) => m.label === 'View')!.submenu!.items
    return view.map((m) => m.id ?? '')
  })
  assert(order.indexOf('groupsInPageList') === order.indexOf('alignPageLeft') + 1, `Show Groups in Page List follows Align Page Left (${order.join(',')})`)
  await page.locator('.page-list-head', { hasText: 'Pages in Inbox' }).waitFor()
  assert((await page.locator('[role=tree]').count()) === 0, 'no page list with groups by default')
  const listWidth = (await page.locator('.page-list').boundingBox())!.width

  // Ticked: the whole notebook in tree order, groups closed, the open page's section open.
  await clickViewItem(app, 'groupsInPageList')
  await page.waitForSelector('.page-tree [role=tree]')
  assert(await savedView(userData, 'groupsInPageList', true), 'view-settings.json says groupsInPageList true')
  assert((await viewItem(app, 'groupsInPageList'))?.checked === true, 'the checkbox is ticked')
  const treeWidth = (await page.locator('.page-tree').boundingBox())!.width
  assert(Math.abs(treeWidth - 300) <= 2 && treeWidth > listWidth, `the list is about 300 px wide in this view (${treeWidth}, was ${listWidth})`)
  const top = await page.locator('.page-tree [role=treeitem][aria-level="1"]').evaluateAll((els) => els.map((el) => `${el.querySelector('.tree-name')?.textContent}${el.classList.contains('inactive') ? ' (inactive)' : ''}`))
  assert(JSON.stringify(top) === JSON.stringify(['Clients', 'Inbox', 'Suppliers', 'Zoo', 'Archive (inactive)', 'Old notes (inactive)']), `the notebook's sections and groups, A to Z, inactive last (${top.join(', ')})`)
  for (const g of [clients, suppliers, zoo, archive]) assert((await expanded(page, g)) === 'false', `group ${g} starts closed`)
  assert((await expanded(page, old)) === 'false', 'a section of the notebook’s own starts closed')
  assert((await expanded(page, inbox)) === 'true' && (await treeRow(page, `${inbox}/Inbox note.page`).getAttribute('aria-current')) === 'page', 'the open page’s section opens, the open page marked')
  assert((await treeRow(page, jane).count()) === 0 && (await treeRow(page, feed).count()) === 0, 'nothing inside a closed group is listed')
  assert((await treeRow(page, inboxOld.relPath).getAttribute('class'))?.includes('inactive'), 'an inactive page is grey')
  step('View > Show Groups in Page List shows the whole notebook in tree order, groups closed, about 300 px wide')

  // Two groups open at once, one of them nested: the pages of both are listed together.
  await treeRow(page, clients).click()
  await treeRow(page, jane).click()
  await treeRow(page, suppliers).click()
  assert((await expanded(page, clients)) === 'true' && (await expanded(page, jane)) === 'true' && (await expanded(page, suppliers)) === 'true', 'the groups open')
  assert((await expanded(page, rex)) === 'true' && (await expanded(page, feed)) === 'true', 'the sections inside an open group start open')
  for (const p of [rexVisit, tomVisit, feedOrder, feedBill]) assert(await treeRow(page, p.relPath).isVisible(), `${p.relPath} is listed`)
  assert((await page.locator('.crumb.current').innerText()) === 'Groups notebook' && (await page.locator('.tab.on').innerText()) === 'Inbox', 'opening groups does not move the tabs or breadcrumb')
  step('two groups (one inside another) are open at once, with the pages of both listed')

  // A page in the second group opens; the tabs and breadcrumb follow it; the first group stays open.
  await treeRow(page, feedBill.relPath).click()
  await page.waitForFunction((rel) => document.querySelector(`[data-rel="${rel}"]`)?.getAttribute('aria-current') === 'page', feedBill.relPath)
  await page.waitForFunction(() => document.querySelector('.tab.on')?.textContent === 'Feed')
  assert((await page.locator('.crumb.current').innerText()) === 'Suppliers', 'the breadcrumb follows the page to its group')
  assert((await expanded(page, clients)) === 'true' && (await treeRow(page, rexVisit.relPath).isVisible()), 'the first group stays open')
  assert((await page.locator('.tree-group.holds-open .tree-name').allInnerTexts()).join() === 'Suppliers', 'the group holding the open page is marked')
  step('a page opened in the second group moves the tabs and breadcrumb there; the first group stays open')

  // A section heading's + adds a page to that section, which is named in place.
  await treeRow(page, tom).locator('.tree-add').click()
  if (await page.locator('.context-menu').count()) await page.locator('.context-item', { hasText: /^New page$/ }).click()
  const naming = page.locator('.page-tree .page-row.renaming input')
  await naming.waitFor()
  await naming.fill('Tom checkup')
  await naming.press('Enter')
  await page.waitForSelector('.page-tree .tree-page .page-title-text >> text=Tom checkup')
  const tomPages = await fs.readdir(join(root, tom))
  assert(tomPages.some((n) => n.startsWith('Tom checkup')), `the new page is in Tom's folder (${tomPages.join(', ')})`)
  await page.waitForFunction(() => document.querySelector('.tab.on')?.textContent === 'Tom')
  assert((await page.locator('.crumb.current').innerText()) === 'Doe, Jane', 'the tabs and breadcrumb follow the new page')
  step('the + on a section heading adds a page to that section, named in place; the tabs follow')

  // Pages of two sections selected together and marked inactive: each section keeps its own mark.
  await treeRow(page, rexVisit.relPath).click()
  await page.waitForFunction((rel) => document.querySelector(`[data-rel="${rel}"]`)?.getAttribute('aria-current') === 'page', rexVisit.relPath)
  await treeRow(page, feedOrder.relPath).click({ modifiers: [mod] })
  assert((await page.locator('.page-tree [role=treeitem][aria-selected="true"]').count()) === 2, 'two pages selected')
  await treeRow(page, feedOrder.relPath).click({ button: 'right' })
  await page.locator('.context-item', { hasText: 'Mark 2 pages inactive' }).click()
  const rexMarks = await inactiveIds(join(root, rex, 'section.json'), [rexVisit.doc.id])
  const feedMarks = await inactiveIds(join(root, feed, 'section.json'), [feedOrder.doc.id])
  assert(JSON.stringify(rexMarks) === JSON.stringify([rexVisit.doc.id]) && JSON.stringify(feedMarks) === JSON.stringify([feedOrder.doc.id]), `each section.json marks its own page (Rex ${rexMarks}, Feed ${feedMarks})`)
  await page.waitForFunction((rel) => document.querySelector(`[data-rel="${rel}"]`)?.classList.contains('inactive'), feedOrder.relPath)
  const feedRows = await page.locator('.page-tree .tree-page').evaluateAll((els, sec) => els.filter((el) => (el as HTMLElement).dataset['rel']!.startsWith(`${sec}/`)).map((el) => el.textContent), feed)
  assert(/^Feed bill/.test(feedRows[0] ?? '') && /^Feed order/.test(feedRows[1] ?? ''), `the inactive page moves to the end of its section (${feedRows.join(' | ')})`)
  step('pages of two sections, selected together, are marked inactive each in its own section.json')

  // Fold a section; the open and closed rows are kept for this notebook on this computer.
  await treeRow(page, tom).click()
  assert((await expanded(page, tom)) === 'false' && (await treeRow(page, tomVisit.relPath).count()) === 0, 'a section heading folds its pages')
  const stored = await page.evaluate((id) => localStorage.getItem(`pagebinder.pageTree.${id}`), notebookId)
  const kept = JSON.parse(stored ?? '{}') as { open?: string[]; closed?: string[] }
  assert(kept.open?.includes(suppliers) && kept.open.includes(jane) && kept.closed?.includes(tom), `the open and closed rows are kept per notebook (${stored})`)
  for (const [file, was] of containerFiles) assert((await fs.readFile(file, 'utf8')) === was, `opening and folding rows leaves ${file} as it was`)
  await app.close()

  // After a restart the checkbox is still ticked and the list as it was left.
  const again = await launch(userData, root)
  assert((await viewItem(again.app, 'groupsInPageList'))?.checked === true, 'the checkbox is still ticked after a restart')
  const p2 = again.page
  await p2.waitForSelector('.page-tree [role=tree]')
  await p2.waitForFunction((rel) => document.querySelector(`[data-rel="${rel}"]`)?.getAttribute('aria-current') === 'page', rexVisit.relPath)
  const states = { clients: await expanded(p2, clients), jane: await expanded(p2, jane), suppliers: await expanded(p2, suppliers), tom: await expanded(p2, tom), archive: await expanded(p2, archive), inbox: await expanded(p2, inbox) }
  assert(JSON.stringify(states) === JSON.stringify({ clients: 'true', jane: 'true', suppliers: 'true', tom: 'false', archive: 'false', inbox: 'true' }), `the open and closed rows come back (${JSON.stringify(states)})`)
  step('after a restart the checkbox is ticked and the same groups and sections are open')

  // The keyboard: Up and Down move between rows, Left and Right fold and unfold, Enter opens a page.
  const focused = (): Promise<string | undefined> => p2.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset['rel'])
  await treeRow(p2, feedBill.relPath).click()
  await p2.waitForFunction((rel) => document.querySelector(`[data-rel="${rel}"]`)?.getAttribute('aria-current') === 'page', feedBill.relPath)
  await p2.keyboard.press('ArrowUp')
  assert((await focused()) === feed, 'Up moves to the section heading')
  await p2.keyboard.press('ArrowLeft')
  assert((await expanded(p2, feed)) === 'false', 'Left folds the section')
  await p2.keyboard.press('ArrowLeft')
  assert((await focused()) === suppliers, 'Left on a folded section moves to its group')
  await p2.keyboard.press('ArrowDown')
  await p2.keyboard.press('ArrowRight')
  assert((await expanded(p2, feed)) === 'true', 'Right unfolds the section')
  await p2.keyboard.press('ArrowRight')
  assert((await focused()) === feedBill.relPath, 'Right on an open section moves to its first page')
  await p2.keyboard.press('ArrowDown')
  await p2.keyboard.press('Enter')
  await p2.waitForFunction((rel) => document.querySelector(`[data-rel="${rel}"]`)?.getAttribute('aria-current') === 'page', feedOrder.relPath)
  step('Up, Down, Left, Right, and Enter move through the list, fold, unfold, and open a page')

  // Delete in the list asks to delete the page, never the page's selected objects.
  await p2.locator('.canvas').click({ button: 'right', position: { x: 200, y: 300 } })
  await p2.locator('.context-item', { hasText: /^Text box$/ }).click()
  await p2.waitForTimeout(250)
  await p2.keyboard.type('Keep me')
  await p2.keyboard.press('Escape')
  await p2.waitForSelector('.text-container.selected')
  const boxes = await p2.locator('.text-container').count()
  await treeRow(p2, feedOrder.relPath).focus()
  await p2.keyboard.press('Delete')
  await p2.locator('.dialog', { hasText: 'Delete page' }).waitFor()
  assert((await p2.locator('.text-container').count()) === boxes, 'the selected text box is still there')
  await p2.locator('.dialog button', { hasText: 'Cancel' }).click()
  await p2.waitForSelector('.dialog', { state: 'detached' })
  assert((await treeRow(p2, feedOrder.relPath).count()) === 1, 'the page is still there after Cancel')
  // Ctrl+Backspace (Cmd+Backspace, as in the Finder) too: the page, never the page's selected objects.
  const keepMe = p2.locator('.text-container', { hasText: 'Keep me' })
  await keepMe.locator('.container-handle').click()
  await p2.waitForSelector('.text-container.selected')
  await treeRow(p2, feedOrder.relPath).focus()
  await p2.keyboard.press(`${mod}+Backspace`)
  await p2.locator('.dialog', { hasText: 'Delete page' }).waitFor({ timeout: 3000 })
  assert((await p2.locator('.text-container').count()) === boxes, `${mod}+Backspace in the list leaves the selected text box alone`)
  await p2.locator('.dialog button', { hasText: 'Cancel' }).click()
  await p2.waitForSelector('.dialog', { state: 'detached' })
  step('Delete in the list asks about the page and leaves the selected text box alone')

  // Ctrl+V (Cmd+V) on a row pastes pages only when pages were copied after any objects; otherwise the
  // objects copied last go onto the page, as from the usual page list. A page copied earlier waits.
  await treeRow(p2, feedBill.relPath).click({ button: 'right' })
  await p2.locator('.context-item', { hasText: /^Copy page$/ }).click()
  await keepMe.locator('.container-handle').click()
  await p2.waitForSelector('.text-container.selected')
  await p2.keyboard.press(`${mod}+c`)
  const feedPages = (): Promise<number> => p2.locator('.page-tree .tree-page').evaluateAll((els, sec) => els.filter((el) => (el as HTMLElement).dataset['rel']!.startsWith(`${sec}/`)).length, feed)
  const feedCount = await feedPages()
  await treeRow(p2, feedBill.relPath).click()
  await p2.waitForFunction((rel) => document.querySelector(`[data-rel="${rel}"]`)?.getAttribute('aria-current') === 'page', feedBill.relPath)
  assert((await p2.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset['rel'])) === feedBill.relPath, 'the clicked row has the keyboard')
  await p2.keyboard.press(`${mod}+v`)
  await p2.locator('.text-container', { hasText: 'Keep me' }).waitFor({ timeout: 3000 })
  await p2.waitForTimeout(300)
  assert((await feedPages()) === feedCount, `no page was pasted (${await feedPages()} pages in Feed, were ${feedCount})`)
  // Pages copied last: the same key pastes them into the row's section (and undo takes the copy away).
  await treeRow(p2, feedBill.relPath).click({ button: 'right' })
  await p2.locator('.context-item', { hasText: /^Copy page$/ }).click()
  await treeRow(p2, feedBill.relPath).focus()
  await p2.keyboard.press(`${mod}+v`)
  await p2.waitForFunction(({ sec, n }) => Array.from(document.querySelectorAll<HTMLElement>('.page-tree .tree-page')).filter((el) => el.dataset['rel']!.startsWith(`${sec}/`)).length === n, { sec: feed, n: feedCount + 1 })
  await p2.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await p2.keyboard.press(`${mod}+z`)
  await p2.waitForFunction(({ sec, n }) => Array.from(document.querySelectorAll<HTMLElement>('.page-tree .tree-page')).filter((el) => el.dataset['rel']!.startsWith(`${sec}/`)).length === n, { sec: feed, n: feedCount })
  step('Ctrl+V on a row pastes the objects copied last onto the page, and pages only when they were copied last')

  // A press on a picture, shape, or a text box's frame takes the keyboard from the list: Delete then
  // removes the selected object, as with the usual page list, and asks nothing about the page.
  await treeRow(p2, feedOrder.relPath).click()
  await p2.waitForFunction((rel) => document.querySelector(`[data-rel="${rel}"]`)?.getAttribute('aria-current') === 'page', feedOrder.relPath)
  await keepMe.locator('.container-handle').click()
  await p2.waitForSelector('.text-container.selected')
  await p2.keyboard.press('Delete')
  await keepMe.waitFor({ state: 'detached', timeout: 3000 })
  await p2.waitForTimeout(300)
  assert((await p2.locator('.dialog').count()) === 0, 'no question about deleting the page')
  assert((await treeRow(p2, feedOrder.relPath).count()) === 1, 'the page is still there')
  step('after a click in the list, a text box selected by its frame is deleted by Delete, and the page is not')

  // A group renamed from its row's menu keeps its open and closed rows, and those inside it.
  await treeRow(p2, clients).click({ button: 'right' })
  await p2.locator('.context-item', { hasText: /^Rename…$/ }).click()
  await p2.locator('.dialog input').fill('Customers')
  await p2.locator('.dialog button[type=submit]').click()
  await p2.waitForSelector('.dialog', { state: 'detached' })
  await treeRow(p2, 'Customers').waitFor()
  const renamed = { customers: await expanded(p2, 'Customers'), jane: await expanded(p2, 'Customers/Doe, Jane'), tom: await expanded(p2, 'Customers/Doe, Jane/Tom'), rex: await expanded(p2, 'Customers/Doe, Jane/Rex') }
  assert(JSON.stringify(renamed) === JSON.stringify({ customers: 'true', jane: 'true', tom: 'false', rex: 'true' }), `the renamed group and what is in it stay open or closed as they were (${JSON.stringify(renamed)})`)
  const keptAfter = JSON.parse((await p2.evaluate((id) => localStorage.getItem(`pagebinder.pageTree.${id}`), notebookId)) ?? '{}') as { open?: string[]; closed?: string[] }
  assert(keptAfter.open?.includes('Customers') && !keptAfter.open.includes(clients) && keptAfter.closed?.includes('Customers/Doe, Jane/Tom'), `the kept rows follow the rename (${JSON.stringify(keptAfter)})`)
  assert((await treeRow(p2, feedOrder.relPath).getAttribute('aria-current')) === 'page', 'the open page elsewhere stays open')
  step('a group renamed from its row’s menu keeps its open and closed rows')

  // The group holding the open page, folded and then renamed, stays folded: the page only changed path.
  const keptRows = async (): Promise<{ open?: string[]; closed?: string[] }> => JSON.parse((await p2.evaluate((id) => localStorage.getItem(`pagebinder.pageTree.${id}`), notebookId)) ?? '{}') as { open?: string[]; closed?: string[] }
  await treeRow(p2, suppliers).click()
  assert((await expanded(p2, suppliers)) === 'false', 'the group holding the open page folds')
  await treeRow(p2, suppliers).click({ button: 'right' })
  await p2.locator('.context-item', { hasText: /^Rename…$/ }).click()
  await p2.locator('.dialog input').fill('Vendors')
  await p2.locator('.dialog button[type=submit]').click()
  await p2.waitForSelector('.dialog', { state: 'detached' })
  await treeRow(p2, 'Vendors').waitFor()
  await p2.waitForFunction(() => document.querySelector('.crumb.current')?.textContent === 'Vendors')
  await p2.waitForTimeout(300)
  assert((await expanded(p2, 'Vendors')) === 'false', `the renamed group stays folded (${await expanded(p2, 'Vendors')})`)
  assert(!(await keptRows()).open?.includes('Vendors'), `the renamed group is not kept as open (${JSON.stringify(await keptRows())})`)
  assert((await p2.locator('.tab.on').innerText()) === 'Feed' && (await p2.locator('.tree-group.holds-open .tree-name').allInnerTexts()).join() === 'Vendors', 'the page stays open in it, and the folded group is marked as holding it')
  const vendorsOrder = `Vendors/Feed/${feedOrder.relPath.split('/').pop()!}`
  const vendorsBill = `Vendors/Feed/${feedBill.relPath.split('/').pop()!}`
  step('the group holding the open page, folded and renamed, stays folded')

  // Undo of a change on a page in another section opens that page with the tabs and breadcrumb, and
  // the list scrolls to it although its group and section are open already; it does not jump there
  // later, when something unrelated changes.
  const body = p2.locator('.page-tree .page-list-body')
  const lastPen = penPages[penPages.length - 1]!
  await treeRow(p2, zoo).click()
  assert((await expanded(p2, zoo)) === 'true' && (await expanded(p2, pens)) === 'true', 'the long group opens')
  await body.evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  await treeRow(p2, lastPen).click()
  await p2.waitForFunction((rel) => document.querySelector(`[data-rel="${rel}"]`)?.getAttribute('aria-current') === 'page', lastPen)
  await p2.waitForFunction(() => document.querySelector('.tab.on')?.textContent === 'Pens')
  await p2.locator('.canvas').click({ button: 'right', position: { x: 200, y: 300 } })
  await p2.locator('.context-item', { hasText: /^Text box$/ }).click()
  await p2.waitForTimeout(250)
  await p2.keyboard.type('Undo me')
  await p2.keyboard.press('Escape')
  await p2.waitForSelector('.text-container.selected')
  await body.evaluate((el) => {
    el.scrollTop = 0
  })
  const inboxNote = `${inbox}/Inbox note.page`
  await treeRow(p2, inboxNote).click()
  await p2.waitForFunction((rel) => document.querySelector(`[data-rel="${rel}"]`)?.getAttribute('aria-current') === 'page', inboxNote)
  await p2.waitForFunction(() => document.querySelector('.tab.on')?.textContent === 'Inbox')
  await p2.waitForTimeout(300)
  assert((await body.evaluate((el) => el.scrollTop)) === 0, `opening a page at the top of the list (which saves the page before) leaves the list there (scrolled to ${await body.evaluate((el) => el.scrollTop)})`)
  await p2.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  // Undo takes the page it goes back to as it is, not the page shown when Ctrl+Z was pressed: its
  // name, ID, and pictures stay its own, and the page shown before is left as it was.
  const penBefore = JSON.parse(await fs.readFile(join(root, lastPen, 'page.json'), 'utf8')) as PageDoc
  const inboxBefore = await fs.readFile(join(root, inboxNote, 'page.json'), 'utf8')
  await p2.keyboard.press(`${mod}+z`)
  const tabFollowed = await p2.waitForFunction(() => document.querySelector('.tab.on')?.textContent === 'Pens', null, { timeout: 5000 }).then(
    () => true,
    () => false
  )
  assert(tabFollowed && (await p2.locator('.crumb.current').innerText()) === 'Zoo', `undo opens the page with the tabs and breadcrumb (tab ${await p2.locator('.tab.on').innerText()}, breadcrumb ${await p2.locator('.crumb.current').innerText()})`)
  await p2.locator('.text-container', { hasText: 'Undo me' }).waitFor({ state: 'detached', timeout: 3000 })
  await saveViaMenu(p2)
  const pensNow = (await fs.readdir(join(root, pens))).filter((n) => n.endsWith('.page') && !n.startsWith('Pen '))
  assert(
    await fs.access(join(root, lastPen, 'page.json')).then(
      () => true,
      () => false
    ),
    `undo leaves the page it went back to in its own folder (other pages in its section: ${pensNow.join(', ') || 'none'})`
  )
  const penAfter =JSON.parse(await fs.readFile(join(root, lastPen, 'page.json'), 'utf8')) as PageDoc
  assert(
    penAfter.id === penBefore.id && penAfter.title === penBefore.title && JSON.stringify(penAfter.manifest) === JSON.stringify(penBefore.manifest) && (penAfter.titleSource ?? null) === (penBefore.titleSource ?? null),
    `undo keeps the page’s own ID, name, and pictures (id ${penAfter.id} was ${penBefore.id}, title ${penAfter.title} was ${penBefore.title})`
  )
  assert(!penAfter.objects.some((o) => JSON.stringify(o).includes('Undo me')), 'the undone text box is gone from the saved page')
  assert((await fs.readFile(join(root, inboxNote, 'page.json'), 'utf8')) === inboxBefore, 'the page shown before undo is left as it was')
  assert((await p2.locator('.page-tree [aria-current=page]').getAttribute('data-rel')) === lastPen, 'the page undo went back to is the one shown')
  const inSight = (rel: string): Promise<boolean> =>
    p2.evaluate((r) => {
      const row = document.querySelector(`.page-tree [data-rel="${r}"]`)
      const list = document.querySelector('.page-tree .page-list-body')
      if (!row || !list) return false
      const a = row.getBoundingClientRect()
      const b = list.getBoundingClientRect()
      return a.top >= b.top - 1 && a.bottom <= b.bottom + 1
    }, rel)
  await p2.waitForTimeout(200)
  assert(await inSight(lastPen), 'the list scrolls the page opened by undo into sight')
  await body.evaluate((el) => {
    el.scrollTop = 0
  })
  await p2.waitForTimeout(200)
  await treeRow(p2, inbox).click()
  await p2.waitForTimeout(200)
  await saveViaMenu(p2)
  await p2.waitForTimeout(300)
  assert((await body.evaluate((el) => el.scrollTop)) === 0, `folding a row and saving leave the list where the user put it (scrolled to ${await body.evaluate((el) => el.scrollTop)})`)
  step('undo of a change on another section’s page opens it with the tabs and breadcrumb, and the list scrolls to it then and only then')

  // A row with the keyboard keeps it when the list scrolls it out of sight. It is still drawn, after
  // the rows in sight, so it is moved in the page; Chromium keeps the focus on a node moved that way.
  const topRel = (await p2.locator('.page-tree [role=treeitem]').first().getAttribute('data-rel'))!
  const secondRel = (await p2.locator('.page-tree [role=treeitem]').nth(1).getAttribute('data-rel'))!
  await treeRow(p2, topRel).focus()
  const scrolledTo = await body.evaluate((el) => {
    el.scrollTop = Math.max(el.clientHeight, 400) + 90
    return el.scrollTop
  })
  await p2.waitForTimeout(300)
  assert((await treeRow(p2, secondRel).count()) === 0 && (await treeRow(p2, zoo).count()) === 1, `the list scrolled past its first rows, with rows drawn before and after (to ${scrolledTo})`)
  assert((await p2.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset['rel'])) === topRel, 'the first row still has the keyboard')
  await p2.keyboard.press('ArrowDown')
  assert((await p2.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset['rel'])) === secondRel, 'Down still moves to the next row')
  step('a row with the keyboard keeps it when the list scrolls it out of sight')

  // Opening another notebook of the same shape: the rows that held the page open here stay as that
  // notebook left them (here, folded and not kept as open).
  await treeRow(p2, 'Vendors').click()
  await treeRow(p2, vendorsOrder).click()
  await p2.waitForFunction((rel) => document.querySelector(`[data-rel="${rel}"]`)?.getAttribute('aria-current') === 'page', vendorsOrder)
  const other = await createNotebook(base, 'Same shape')
  const otherId = (JSON.parse(await fs.readFile(join(other, 'notebook.json'), 'utf8')) as NotebookMeta).id
  const otherInbox = await createSection(other, '', 'Inbox', '#378ADD')
  const otherNote = await createPage(other, otherInbox, 'Other note')
  const otherVendors = await createGroup(other, '', 'Vendors')
  const otherFeed = await createSection(other, otherVendors, 'Feed')
  await createPage(other, otherFeed, 'Feed order')
  const openFolder = async (folder: string): Promise<void> => {
    await again.app.evaluate(({ ipcMain }, f: string) => {
      ipcMain.removeHandler('notebook:pickFolder')
      ipcMain.handle('notebook:pickFolder', () => f)
    }, folder)
    await menu(again.app, 'menu:openNotebook')
  }
  await openFolder(other)
  await p2.waitForFunction((rel) => document.querySelector(`[data-rel="${rel}"]`)?.getAttribute('aria-current') === 'page', otherNote.relPath)
  await p2.waitForTimeout(300)
  const otherKept = JSON.parse((await p2.evaluate((id) => localStorage.getItem(`pagebinder.pageTree.${id}`), otherId)) ?? '{}') as { open?: string[] }
  assert((await expanded(p2, otherVendors)) === 'false' && !otherKept.open?.includes(otherVendors), `the other notebook's group of the same name stays folded and is not kept as open (${await expanded(p2, otherVendors)}, ${JSON.stringify(otherKept)})`)
  await openFolder(root)
  await p2.waitForFunction((rel) => document.querySelector(`[data-rel="${rel}"]`)?.getAttribute('aria-current') === 'page', vendorsOrder)
  step('another notebook of the same shape opens with its own rows, untouched by the page open before')

  // Unticked: the page list is back as it was, for the open page's section; the default is restored.
  await saveViaMenu(p2)
  await clickViewItem(again.app, 'groupsInPageList')
  await p2.waitForSelector('.page-tree', { state: 'detached' })
  await p2.locator('.page-list-head', { hasText: 'Pages in Feed' }).waitFor()
  assert((await p2.locator('.page-list .page-row:not(.add)').count()) === 2, 'the page list shows the open section’s pages')
  assert(Math.abs((await p2.locator('.page-list').boundingBox())!.width - listWidth) <= 1, 'the page list is its usual width again')
  assert(await savedView(userData, 'groupsInPageList', false), 'view-settings.json says groupsInPageList false again')
  assert((await viewItem(again.app, 'groupsInPageList'))?.checked === false, 'the checkbox is unticked')
  step('unticked, the page list is back as before, and the default is restored')

  // A draft for a page sent while its group's folder is being renamed waits for the folder, and one
  // still naming the old folder afterwards is followed to the new one. (Last, because the window is
  // not told of this rename.)
  const billDoc = JSON.parse(await fs.readFile(join(root, vendorsBill, 'page.json'), 'utf8')) as PageDoc
  const race = await p2.evaluate(
    async ({ rel, doc }) => {
      const [moved, during] = await Promise.allSettled([window.pagebinder.section.rename('Vendors', 'Vendors2'), window.pagebinder.page.saveDraft(rel, doc)])
      const after = await window.pagebinder.page.saveDraft(rel, doc).then(
        () => 'ok',
        (e: unknown) => String(e)
      )
      return { moved: moved.status === 'fulfilled' ? moved.value.rel : String(moved.reason), during: during.status === 'fulfilled' ? 'ok' : String(during.reason), after }
    },
    { rel: vendorsBill, doc: billDoc }
  )
  const draftThere = await fs.stat(join(root, 'Vendors2', 'Feed', vendorsBill.split('/').pop()!, 'page.json.autosave')).then(
    () => true,
    () => false
  )
  assert(race.moved === 'Vendors2' && race.during === 'ok' && race.after === 'ok' && draftThere, `drafts sent during and after the rename land in the renamed folder (${JSON.stringify(race)}, draft there: ${draftThere})`)
  step('a page’s draft sent while its group is renamed, or naming the old folder, is kept in the new folder')
  await again.app.close()
}

/**
 * 6. A section opens on the page last opened in it (it used to open on its first page, the oldest),
 *    while that page is still in it. This is kept on this computer in recent-notebooks.json, by the
 *    section's and page's permanent IDs, never in the notebook: renames keep it, a restart keeps it.
 */
async function lastPageInSection(base: string, userData: string): Promise<void> {
  const name = 'Last page notebook'
  const root = await createNotebook(base, name)
  const alpha = await createSection(root, '', 'Alpha', '#1D9E75')
  await createPage(root, alpha, 'Alpha one')
  const alpha2 = await createPage(root, alpha, 'Alpha two')
  const alpha3 = await createPage(root, alpha, 'Alpha three')
  const beta = await createSection(root, '', 'Beta', '#378ADD')
  await createPage(root, beta, 'Beta one')
  const beta2 = await createPage(root, beta, 'Beta two')
  const clients = await createGroup(root, '', 'Clients')
  const rex = await createSection(root, clients, 'Rex', '#D85A30')
  const rex1 = await createPage(root, rex, 'Rex one')
  const rex2 = await createPage(root, rex, 'Rex two')
  // The Templates notebook, which is not in the Recent list, with two sections.
  const tdir = join(userData, 'Templates notebook')
  await ensureTemplatesNotebook(tdir)
  const forms = await createSection(tdir, '', 'Forms')
  await createPage(tdir, forms, 'Form one')
  await createPage(tdir, forms, 'Form two')
  const letters = await createSection(tdir, '', 'Letters')
  await createPage(tdir, letters, 'Letter one')

  const read = async (file: string): Promise<string> => fs.readFile(file, 'utf8')
  const metaFiles = [join(root, 'notebook.json'), join(root, alpha, 'section.json'), join(root, beta, 'section.json'), join(root, clients, 'group.json'), join(root, rex, 'section.json')]
  const metaBefore = new Map<string, string>()
  for (const f of metaFiles) metaBefore.set(f, await read(f))
  const idOf = async (sec: string): Promise<string> => (JSON.parse(await read(join(root, sec, 'section.json'))) as { id: string }).id
  const ids = { alpha: await idOf(alpha), beta: await idOf(beta), rex: await idOf(rex) }
  const betaKeys = Object.keys(JSON.parse(await read(join(root, beta, 'section.json'))) as object).sort()

  /** What recent-notebooks.json keeps for a notebook's sections, once `ok` holds (5 s at most). */
  const kept = async (nb: string, ok: (m: Record<string, string> | undefined) => boolean): Promise<Record<string, string> | undefined> => {
    let got: Record<string, string> | undefined
    for (let i = 0; i < 100; i++) {
      try {
        const list = JSON.parse(await read(join(userData, 'recent-notebooks.json'))) as { root: string; lastPages?: Record<string, string> }[]
        got = list.find((r) => r.root === nb)?.lastPages
        if (ok(got)) return got
      } catch {
        /* being written */
      }
      await new Promise((r) => setTimeout(r, 50))
    }
    return got
  }
  const inRecent = async (nb: string): Promise<boolean> => (JSON.parse(await read(join(userData, 'recent-notebooks.json'))) as { root: string }[]).some((r) => r.root === nb)

  const started = async (): Promise<{ app: ElectronApplication; page: Page }> => {
    const opened = await launch(userData, root)
    // GitHub's macOS window is the smallest the tests meet.
    await opened.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.isVisible())!.setSize(1024, 642))
    return opened
  }
  /** Wait until the tab `tab` is on and its page list marks `title` as the page open; then check it. */
  const shows = async (p: Page, tab: string, title: string, what: string): Promise<void> => {
    const now = (): Promise<{ tab: string | null; title: string | null }> => p.evaluate(() => ({ tab: document.querySelector('.section-tabs .tab.on')?.textContent ?? null, title: document.querySelector('.page-list .page-row.on .page-title-text')?.textContent ?? null }))
    await p
      .waitForFunction(({ t, n }) => document.querySelector('.section-tabs .tab.on')?.textContent === t && document.querySelector('.page-list .page-row.on .page-title-text')?.textContent === n, { t: tab, n: title }, { timeout: 5000 })
      .catch(() => undefined)
    const got = await now()
    assert(got.tab === tab && got.title === title, `${what}: ${tab} shows ${title} (${JSON.stringify(got)})`)
  }
  const tab = (p: Page, label: string): ReturnType<Page['locator']> => p.locator('.section-tabs .tab:not(.group):not(.add)', { hasText: new RegExp(`^${label}$`) })
  const groupTab = (p: Page, label: string): ReturnType<Page['locator']> => p.locator('.section-tabs .tab.group', { hasText: label })
  const row = (p: Page, title: string): ReturnType<Page['locator']> => p.locator('.page-list .page-row', { has: p.locator('.page-title-text', { hasText: new RegExp(`^${title}$`) }) })
  const toNotebookLevel = async (p: Page): Promise<void> => {
    await p.locator('.breadcrumb .crumb', { hasText: name }).click()
  }
  const startScreen = async (p: Page): Promise<void> => {
    await p.locator('.notebook-button').click()
    await p.locator('.context-item', { hasText: 'Switch notebook' }).click()
    await p.waitForSelector('.welcome')
  }

  // The first time, a section opens on its first page, as before.
  const { app, page } = await started()
  await shows(page, 'Alpha', 'Alpha one', 'a notebook opened for the first time')
  // Open the third page, go to another section, come back: the third page opens.
  await row(page, 'Alpha three').click()
  await shows(page, 'Alpha', 'Alpha three', 'the third page opens from the list')
  await tab(page, 'Beta').click()
  await shows(page, 'Beta', 'Beta one', 'a section not opened before')
  await row(page, 'Beta two').click()
  await shows(page, 'Beta', 'Beta two', 'the second page opens from the list')
  await tab(page, 'Alpha').click()
  await shows(page, 'Alpha', 'Alpha three', 'back in the first section')
  await tab(page, 'Beta').click()
  await shows(page, 'Beta', 'Beta two', 'back in the second section')
  const kept1 = await kept(root, (m) => m?.[ids.alpha] === alpha3.doc.id && m?.[ids.beta] === beta2.doc.id)
  assert(kept1?.[ids.alpha] === alpha3.doc.id && kept1[ids.beta] === beta2.doc.id && Object.keys(kept1).length === 2, `recent-notebooks.json keeps each section's page by permanent IDs (${JSON.stringify(kept1)})`)
  for (const [f, was] of metaBefore) assert((await read(f)) === was, `${f} is untouched: nothing of this is kept in the notebook`)
  step('a section opens on the page last opened in it, kept on this computer by permanent IDs, never in the notebook')

  // Renaming the section (while another is open) keeps it.
  await tab(page, 'Alpha').click({ button: 'right' })
  await page.locator('.context-item', { hasText: /^Rename…$/ }).click()
  await page.locator('.dialog input').fill('Alpha renamed')
  await page.locator('.dialog button[type=submit]').click()
  await page.waitForSelector('.dialog', { state: 'detached' })
  await tab(page, 'Alpha renamed').waitFor()
  await shows(page, 'Beta', 'Beta two', 'renaming another section')
  await tab(page, 'Alpha renamed').click()
  await shows(page, 'Alpha renamed', 'Alpha three', 'the renamed section')
  // So does renaming the page.
  await page.locator('.page-list .page-row.on').dblclick()
  await page.locator('.page-row.renaming input').fill('Alpha third')
  await page.keyboard.press('Enter')
  await shows(page, 'Alpha renamed', 'Alpha third', 'the renamed page')
  await tab(page, 'Beta').click()
  await shows(page, 'Beta', 'Beta two', 'the other section')
  await tab(page, 'Alpha renamed').click()
  await shows(page, 'Alpha renamed', 'Alpha third', 'the section of the renamed page')
  const kept2 = await kept(root, () => true)
  assert(kept2?.[ids.alpha] === alpha3.doc.id && Object.keys(kept2).length === 2, `the renames change nothing kept (${JSON.stringify(kept2)})`)
  step('renaming the section, or the page, keeps the page it opens on')

  // A group's tab opens the group's first section on its last page; so does the breadcrumb.
  await groupTab(page, 'Clients').click()
  await shows(page, 'Rex', 'Rex one', 'a group opened for the first time')
  await row(page, 'Rex two').click()
  await shows(page, 'Rex', 'Rex two', 'a page in the group')
  await toNotebookLevel(page)
  await shows(page, 'Alpha renamed', 'Alpha third', 'the breadcrumb back to the notebook')
  await groupTab(page, 'Clients').click()
  await shows(page, 'Rex', 'Rex two', 'the group again')
  step('a group’s tab, and the breadcrumb, open the first section on the page last opened in it')

  // The Templates notebook is not in the Recent list, so nothing is kept for it on this computer: it
  // is remembered while PageBinder runs, also after another notebook was opened meanwhile.
  await startScreen(page)
  await page.locator('.recent-list button', { hasText: 'Templates' }).first().click()
  await page.waitForSelector('.notebook-button.templates')
  await shows(page, 'Forms', 'Form one', 'the Templates notebook')
  await row(page, 'Form two').click()
  await shows(page, 'Forms', 'Form two', 'a second template')
  await tab(page, 'Letters').click()
  await shows(page, 'Letters', 'Letter one', 'another section of templates')
  await tab(page, 'Forms').click()
  await shows(page, 'Forms', 'Form two', 'back in the first section of templates')
  await startScreen(page)
  await page.locator('.recent-list button', { hasText: name }).first().click()
  await page.waitForSelector('.notebook-button:not(.templates)')
  await shows(page, 'Rex', 'Rex two', 'the notebook reopened on its last page, as before')
  await startScreen(page)
  await page.locator('.recent-list button', { hasText: 'Templates' }).first().click()
  await page.waitForSelector('.notebook-button.templates')
  await shows(page, 'Forms', 'Form two', 'the Templates notebook opened again in the same run')
  assert(!(await inRecent(tdir)), 'the Templates notebook stays out of the Recent list')
  step('the Templates notebook, not in the Recent list, is remembered while PageBinder runs')

  // Quitting straight after a page opens still keeps it.
  await startScreen(page)
  await page.locator('.recent-list button', { hasText: name }).first().click()
  await page.waitForSelector('.notebook-button:not(.templates)')
  await shows(page, 'Rex', 'Rex two', 'back in the notebook')
  await toNotebookLevel(page)
  await shows(page, 'Alpha renamed', 'Alpha third', 'the notebook level')
  await row(page, 'Alpha two').click()
  await shows(page, 'Alpha renamed', 'Alpha two', 'a page opened just before quitting')
  await app.close()

  // After a restart: the notebook's last page opens as before, and each section's is still kept.
  const again = await started()
  const p2 = again.page
  await shows(p2, 'Alpha renamed', 'Alpha two', 'after a restart, the page opened last in the notebook')
  await tab(p2, 'Beta').click()
  await shows(p2, 'Beta', 'Beta two', 'after a restart, the second section')
  await groupTab(p2, 'Clients').click()
  await shows(p2, 'Rex', 'Rex two', 'after a restart, the group')
  await toNotebookLevel(p2)
  await shows(p2, 'Alpha renamed', 'Alpha two', 'after a restart, the breadcrumb')
  const kept3 = await kept(root, (m) => m?.[ids.alpha] === alpha2.doc.id)
  assert(kept3?.[ids.alpha] === alpha2.doc.id && kept3[ids.beta] === beta2.doc.id && kept3[ids.rex] === rex2.doc.id, `recent-notebooks.json still keeps every section's page (${JSON.stringify(kept3)})`)
  step('quitting straight after opening a page keeps it, and after a restart every section opens where it was left')

  // A page moved out of the section: the section opens on its first page; where it went, on it.
  await row(p2, 'Alpha two').click({ button: 'right' })
  await p2.locator('.context-item', { hasText: /^Cut page$/ }).click()
  await tab(p2, 'Beta').click()
  await shows(p2, 'Beta', 'Beta two', 'the section to paste into')
  await p2.locator('.page-list-head .icon').click()
  await p2.locator('.context-item', { hasText: 'Paste page here: Alpha two' }).click()
  await shows(p2, 'Beta', 'Alpha two', 'the page pasted into the second section')
  await tab(p2, 'Alpha renamed').click()
  await shows(p2, 'Alpha renamed', 'Alpha one', 'the section the page moved out of')
  await tab(p2, 'Beta').click()
  await shows(p2, 'Beta', 'Alpha two', 'the section the page moved into')
  step('after its page moved out, a section opens on its first page; the page’s new section opens on it')

  // With View > Show Groups in Page List: a section heading still only folds and unfolds, and a page
  // deleted from the list there, the one last opened in its section, leaves that section opening on
  // its first page. A page opened from that list is remembered too.
  await row(p2, 'Beta two').click()
  await shows(p2, 'Beta', 'Beta two', 'a page to delete later')
  await tab(p2, 'Alpha renamed').click()
  await shows(p2, 'Alpha renamed', 'Alpha one', 'the first section again')
  const alpha1Rel = `Alpha renamed/${(await fs.readdir(join(root, 'Alpha renamed'))).find((n) => n.startsWith('Alpha one'))!}`
  await clickViewItem(again.app, 'groupsInPageList')
  await p2.waitForSelector('.page-tree [role=tree]')
  const current = (): Promise<string | null> => p2.evaluate(() => document.querySelector('.page-tree [aria-current="page"]')?.getAttribute('data-rel') ?? null)
  await p2.waitForFunction((rel) => document.querySelector('.page-tree [aria-current="page"]')?.getAttribute('data-rel') === rel, alpha1Rel)
  const was = await expanded(p2, beta)
  await treeRow(p2, beta).click()
  await p2.waitForTimeout(300)
  const folded = await expanded(p2, beta)
  assert(was !== folded && (folded === 'true' || folded === 'false'), `a section heading folds or unfolds (${was} to ${folded})`)
  assert((await current()) === alpha1Rel && (await p2.locator('.section-tabs .tab.on').innerText()) === 'Alpha renamed', `a section heading opens nothing (open: ${await current()})`)
  if (folded === 'false') await treeRow(p2, beta).click()
  await treeRow(p2, beta2.relPath).click({ button: 'right' })
  await p2.locator('.context-item', { hasText: /^Delete page$/ }).click()
  await p2.locator('.dialog', { hasText: 'Delete page' }).waitFor()
  await p2.locator('.dialog button[type=submit]').click()
  await treeRow(p2, beta2.relPath).waitFor({ state: 'detached' })
  assert((await current()) === alpha1Rel, 'deleting a page of another section leaves the open page open')
  if ((await expanded(p2, clients)) === 'false') await treeRow(p2, clients).click()
  if ((await expanded(p2, rex)) === 'false') await treeRow(p2, rex).click()
  await treeRow(p2, rex1.relPath).click()
  await p2.waitForFunction((rel) => document.querySelector('.page-tree [aria-current="page"]')?.getAttribute('data-rel') === rel, rex1.relPath)
  await clickViewItem(again.app, 'groupsInPageList')
  await p2.waitForSelector('.page-tree', { state: 'detached' })
  await shows(p2, 'Rex', 'Rex one', 'the page opened from the list with groups')
  await toNotebookLevel(p2)
  await shows(p2, 'Alpha renamed', 'Alpha one', 'the notebook level once more')
  await tab(p2, 'Beta').click()
  await shows(p2, 'Beta', 'Beta one', 'the section whose last page was deleted')
  await groupTab(p2, 'Clients').click()
  await shows(p2, 'Rex', 'Rex one', 'the group whose page was opened from the list with groups')
  const betaNow = JSON.parse(await read(join(root, beta, 'section.json'))) as object
  assert(JSON.stringify(Object.keys(betaNow).sort()) === JSON.stringify(betaKeys), `section.json has no new fields (${Object.keys(betaNow).join(', ')})`)
  step('in the list with groups a section heading only folds; a deleted page leaves its section opening on its first page')

  // A section deleted is forgotten the next time the notebook opens; the others are kept.
  await toNotebookLevel(p2)
  await shows(p2, 'Alpha renamed', 'Alpha one', 'the notebook level before deleting a section')
  await tab(p2, 'Beta').click({ button: 'right' })
  await p2.locator('.context-item', { hasText: /^Delete section…$/ }).click()
  await p2.locator('.dialog button[type=submit]').click()
  await tab(p2, 'Beta').waitFor({ state: 'detached' })
  await again.app.close()
  const third = await started()
  await third.page.locator('.page-list .page-row.on').waitFor()
  const kept4 = await kept(root, (m) => !!m && !(ids.beta in m))
  assert(kept4 && !(ids.beta in kept4) && kept4[ids.alpha] && kept4[ids.rex] === rex1.doc.id, `the deleted section is forgotten, the others kept (${JSON.stringify(kept4)})`)
  step('a deleted section is forgotten on this computer the next time the notebook opens')

  // A section made since the notebook opened is kept too, also after a page of another section opens.
  const p3 = third.page
  await shows(p3, 'Alpha renamed', 'Alpha one', 'the notebook opened again')
  await p3.locator('.section-tabs .tab.add').click()
  await p3.locator('.context-item', { hasText: /^New section…$/ }).click()
  await p3.locator('.dialog input').fill('Gamma')
  await p3.locator('.dialog button[type=submit]').click()
  await p3.waitForFunction(() => document.querySelector('.section-tabs .tab.on')?.textContent === 'Gamma')
  await p3.locator('.empty-canvas button', { hasText: 'Add a page to Gamma' }).click()
  const naming = p3.locator('.page-list .page-row.renaming input')
  await naming.waitFor()
  await naming.fill('Gamma page')
  await naming.press('Enter')
  await shows(p3, 'Gamma', 'Gamma page', 'a page in the new section')
  await tab(p3, 'Alpha renamed').click()
  await shows(p3, 'Alpha renamed', 'Alpha one', 'the first section')
  await row(p3, 'Alpha third').click()
  await shows(p3, 'Alpha renamed', 'Alpha third', 'another page of the first section')
  const gamma = await idOf('Gamma')
  const kept5 = await kept(root, (m) => m?.[ids.alpha] === alpha3.doc.id)
  assert(kept5?.[ids.alpha] === alpha3.doc.id && !!kept5[gamma], `the new section is kept beside the others (${JSON.stringify(kept5)})`)
  await tab(p3, 'Gamma').click()
  await shows(p3, 'Gamma', 'Gamma page', 'the new section again')
  step('a section made since the notebook opened is remembered like the others')

  // Opening a section can wait a moment for what this computer remembers, straight after a notebook
  // opens (here held back for 4 s). Another section opened meanwhile stays open: the first one's
  // page does not replace it when the wait ends. The Templates notebook has not been opened in this
  // run, so its first section, with two pages, waits.
  await third.app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('notebook:lastPages')
    ipcMain.handle('notebook:lastPages', () => new Promise((done) => setTimeout(() => done({}), 4000)))
  })
  await startScreen(p3)
  await p3.locator('.recent-list button', { hasText: 'Templates' }).first().click()
  await p3.waitForSelector('.notebook-button.templates')
  await tab(p3, 'Letters').click()
  await shows(p3, 'Letters', 'Letter one', 'a section opened while the first was waiting')
  await p3.waitForTimeout(2500)
  await shows(p3, 'Letters', 'Letter one', 'that section, once the wait is over')
  step('a section opened while another waits for what is remembered stays open')
  await third.app.close()
}

/**
 * 7. A copied page keeps its original's text box IDs (only the page gets a new ID), and a version
 *    restored from Page History or a draft restored keeps the page's own. Text boxes read their text
 *    only when first drawn, so until 1.2.6 the canvas kept the last page's boxes, and their text, on
 *    screen for such a page; typing there then saved that text over it. Each must show its own text.
 */
async function copiedPageShowsItsOwnText(base: string, userData: string): Promise<void> {
  const root = await createNotebook(base, 'Copied page notebook')
  const first = await createSection(root, '', 'First pet', '#1D9E75')
  const second = await createSection(root, '', 'Second pet', '#378ADD')
  const exam = await createPage(root, first, 'Exam')
  const box = (text: string): CanvasObject => ({ kind: 'text', id: 'exam-box', x: 96, y: 96, width: 480, content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] } })
  await savePage(root, exam.relPath, { ...exam.doc, objects: [box('Exam of the first pet')] })
  const copyRel = await copyPage(root, exam.relPath, second)
  const file = (rel: string): string => join(root, rel, 'page.json')
  const doc = async (rel: string): Promise<PageDoc> => JSON.parse(await fs.readFile(file(rel), 'utf8')) as PageDoc
  const copied = await doc(copyRel)
  assert(copied.id !== exam.doc.id && copied.objects.length === 1 && copied.objects[0]!.id === 'exam-box', `the copy has a new page ID and its original's text box ID (${JSON.stringify(copied.objects.map((o) => o.id))})`)
  await savePage(root, copyRel, { ...copied, objects: [box('Exam of the second pet')] })
  const sameRel = await copyPage(root, exam.relPath, first)
  await savePage(root, sameRel, { ...(await doc(sameRel)), objects: [box('Exam of the same-section copy')] })
  const textOf = (d: PageDoc): string => JSON.stringify(d.objects)
  // The end of the line: on macOS Playwright's End only scrolls.
  const lineEnd = process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End'

  const { app, page } = await launch(userData, root)
  const tab = (label: string): ReturnType<Page['locator']> => page.locator('.section-tabs .tab:not(.group):not(.add)', { hasText: new RegExp(`^${label}$`) })
  /** Wait until the tab is on and the text box shows `text`; then check it. */
  const shows = async (label: string, text: string, what: string): Promise<void> => {
    const now = (): Promise<{ tab: string | null; text: string | null }> => page.evaluate(() => ({ tab: document.querySelector('.section-tabs .tab.on')?.textContent ?? null, text: document.querySelector('.text-container .tiptap')?.textContent ?? null }))
    await page
      .waitForFunction(({ t, x }) => document.querySelector('.section-tabs .tab.on')?.textContent === t && document.querySelector('.text-container .tiptap')?.textContent === x, { t: label, x: text }, { timeout: 5000 })
      .catch(() => undefined)
    const got = await now()
    assert(got.tab === label && got.text === text, `${what}: ${label} shows "${text}" (${JSON.stringify(got)})`)
  }
  await shows('First pet', 'Exam of the first pet', 'the notebook opens')
  await tab('Second pet').click()
  await shows('Second pet', 'Exam of the second pet', 'the copy’s section, by its tab')
  await tab('First pet').click()
  await shows('First pet', 'Exam of the first pet', 'back to the original, by its tab')
  await tab('Second pet').click()
  await shows('Second pet', 'Exam of the second pet', 'the copy again')
  step('a copied page, with its original’s text box IDs, shows its own text when its tab is clicked')

  // Typing in the copy changes the copy's file only, and the original's file is left as it was.
  const firstBefore = await fs.readFile(file(exam.relPath), 'utf8')
  await page.locator('.text-container .tiptap').first().click()
  await page.keyboard.press(lineEnd)
  await page.keyboard.type(' typed here')
  await saveViaMenu(page)
  assert(textOf(await doc(copyRel)).includes('Exam of the second pet typed here'), 'the copy’s file has the text typed in it')
  assert((await fs.readFile(file(exam.relPath), 'utf8')) === firstBefore, 'the original’s file is untouched')
  await tab('First pet').click()
  await shows('First pet', 'Exam of the first pet', 'the original after typing in the copy')
  step('text typed in the copy is saved to the copy, and the original keeps its own')

  // A copy in the original's own section (made before the window opened) is opened from the page list.
  const rows = page.locator('.page-list .page-row:not(.add)')
  await page.waitForFunction(() => document.querySelectorAll('.page-list .page-row:not(.add)').length === 2, undefined, { timeout: 5000 })
  await rows.nth(1).click()
  await page.waitForFunction(() => document.querySelector('.page-list .page-row.on') === document.querySelectorAll('.page-list .page-row:not(.add)')[1])
  await shows('First pet', 'Exam of the same-section copy', 'a copy in the same section, from the page list')
  await rows.nth(0).click()
  await shows('First pet', 'Exam of the first pet', 'the original, from the page list')
  step('a copy in the same section shows its own text when opened from the page list')

  // The page already open, clicked again in the list, keeps its drawing (the place scrolled to, and
  // each box's own undo): its content is what was just saved.
  await page.evaluate(() => document.querySelector('.text-container .tiptap')!.setAttribute('data-kept', 'yes'))
  await rows.nth(0).click()
  await page.waitForTimeout(500)
  assert((await page.evaluate(() => document.querySelector('.text-container .tiptap')?.getAttribute('data-kept'))) === 'yes', 'the page already open, clicked again, is not drawn afresh')
  step('the page already open, clicked again in the list, keeps its drawing')

  // Search: opening a page with no match after one with a match says so, rather than keeping the
  // last page's count (the canvas is drawn afresh for the page, and reports its own count).
  await page.waitForFunction(() => !(document.querySelector('.search-field input') as HTMLInputElement).placeholder.startsWith('Indexing'), undefined, { timeout: 30000 })
  await page.locator('.search-field input').fill('same')
  await page.waitForSelector('.search-dropdown .search-hit')
  await page.locator('.search-dropdown .search-hit').first().click()
  await shows('First pet', 'Exam of the same-section copy', 'the search hit')
  await page.waitForFunction(() => document.querySelector('.search-bar')?.textContent?.startsWith('1 of 1 match'), undefined, { timeout: 5000 })
  await rows.nth(0).click()
  await shows('First pet', 'Exam of the first pet', 'a page with no match, from the page list')
  const bar = await page.waitForFunction(() => document.querySelector('.search-bar')?.textContent?.startsWith('No matches on this page'), undefined, { timeout: 5000 }).then(() => null, async () => page.evaluate(() => document.querySelector('.search-bar')?.textContent ?? null))
  assert(bar === null, `a page with no match says so in the search bar (${bar})`)
  await page.locator('.search-bar button').last().click()
  await page.waitForSelector('.search-bar', { state: 'detached' })
  step('a page with no search match, opened after one with a match, says so')

  // A version restored from Page History shows on screen, and typing after it keeps it.
  await tab('Second pet').click()
  await shows('Second pet', 'Exam of the second pet typed here', 'the copy before restoring a version')
  await menu(app, 'menu:history')
  await page.waitForSelector('.preview.history')
  await page.waitForFunction(() => document.querySelectorAll('.history-row').length >= 1)
  await page.locator('.history-row').nth(0).click()
  await page.locator('.preview-bar button', { hasText: 'Restore this version' }).click()
  await page.waitForSelector('.preview.history', { state: 'detached' })
  await shows('Second pet', 'Exam of the second pet', 'the restored version')
  await page.locator('.text-container .tiptap').first().click()
  await page.keyboard.press(lineEnd)
  await page.keyboard.type(' after restore')
  await saveViaMenu(page)
  const afterRestore = textOf(await doc(copyRel))
  assert(afterRestore.includes('Exam of the second pet after restore') && !afterRestore.includes('typed here'), `typing after a restore keeps the restored text (${afterRestore})`)
  step('a version restored from Page History shows its text, and typing after it keeps it')

  // Undo of a change on a page whose section has since been deleted skips that change, says so, and
  // leaves the tabs on the page shown; the next undo goes on to the change before it.
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  const addBox = async (text: string): Promise<void> => {
    await page.locator('.canvas').click({ button: 'right', position: { x: 200, y: 420 } })
    await page.locator('.context-item', { hasText: /^Text box$/ }).click()
    await page.waitForTimeout(250)
    await page.keyboard.type(text)
    await page.keyboard.press('Escape')
    await page.waitForSelector('.text-container.selected')
  }
  await tab('First pet').click()
  await shows('First pet', 'Exam of the first pet', 'the original before adding a box to undo')
  await addBox('Keep me for now')
  await tab('Second pet').click()
  await shows('Second pet', 'Exam of the second pet after restore', 'the copy before adding a box to undo')
  await addBox('Gone with its section')
  await tab('First pet').click()
  await shows('First pet', 'Exam of the first pet', 'the original again')
  await tab('Second pet').click({ button: 'right' })
  await page.locator('.context-item', { hasText: /^Delete section…$/ }).click()
  await page.locator('.dialog button[type=submit]').click()
  await tab('Second pet').waitFor({ state: 'detached' })
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press(`${mod}+z`)
  const skipped = await page.waitForFunction(() => document.querySelector('.error-bar')?.textContent?.includes('Undo skipped a change'), undefined, { timeout: 5000 }).then(
    () => true,
    async () => page.evaluate(() => document.querySelector('.error-bar')?.textContent ?? 'no message')
  )
  assert(skipped === true, `undo of a change on a deleted section’s page says it is skipped (${skipped})`)
  await page.waitForTimeout(300)
  const after = await page.evaluate(() => ({ tab: document.querySelector('.section-tabs .tab.on')?.textContent ?? null, kept: Array.from(document.querySelectorAll('.text-container .tiptap')).some((e) => e.textContent === 'Keep me for now') }))
  assert(after.tab === 'First pet' && after.kept, `the tabs stay on the page shown, which is unchanged (${JSON.stringify(after)})`)
  await page.locator('.error-bar button', { hasText: 'Dismiss' }).click()
  await page.keyboard.press(`${mod}+z`)
  await page.locator('.text-container', { hasText: 'Keep me for now' }).waitFor({ state: 'detached', timeout: 5000 })
  assert((await page.locator('.section-tabs .tab.on').innerText()) === 'First pet', 'the next undo takes back the change before it, on the page shown')
  step('undo of a change on a deleted section’s page skips it, and the next undo goes on')
  await app.close()

  // A draft restored shows on screen. The draft is newer than the page, as after a crash.
  const good = await doc(exam.relPath)
  const draft: PageDoc = { ...good, modified: new Date(Date.parse(good.modified) + 60_000).toISOString(), objects: [box('Draft of the first pet')] }
  const { withChecksum } = await import('../src/main/storage/checksum')
  await fs.writeFile(join(root, exam.relPath, 'page.json.autosave'), JSON.stringify(withChecksum(draft)))
  const again = await launch(userData, root)
  const p2 = again.page
  // The tab opens the original (the page last opened in its section), drawn with the file's text,
  // with the draft offered. It is opened once only, so a second load cannot replace the restore.
  await p2.locator('.section-tabs .tab', { hasText: /^First pet$/ }).click()
  await p2
    .waitForFunction(() => {
      const rows = document.querySelectorAll('.page-list .page-row:not(.add)')
      return rows.length === 2 && document.querySelector('.page-list .page-row.on') === rows[0] && document.querySelector('.text-container .tiptap')?.textContent === 'Exam of the first pet'
    }, undefined, { timeout: 5000 })
    .catch(() => undefined)
  await p2.waitForSelector('.notice.draft-available')
  const before = await p2.evaluate(() => document.querySelector('.text-container .tiptap')?.textContent ?? null)
  assert(before === 'Exam of the first pet', `before Restore, the page shows the file’s text (${before})`)
  await p2.locator('.notice.draft-available button.primary').click()
  await p2.waitForFunction(() => document.querySelector('.text-container .tiptap')?.textContent === 'Draft of the first pet', undefined, { timeout: 5000 }).catch(() => undefined)
  const onScreen = await p2.evaluate(() => document.querySelector('.text-container .tiptap')?.textContent ?? null)
  assert(onScreen === 'Draft of the first pet', `the restored draft shows on screen (${onScreen})`)
  await saveViaMenu(p2)
  assert(textOf(await doc(exam.relPath)).includes('Draft of the first pet'), 'the restored draft is saved')
  step('a restored draft shows its text')

  // With the notebook's last section deleted no page is shown; an undo of a change in it leaves the
  // tabs on no section, rather than on the deleted one.
  await p2.locator('.canvas').click({ button: 'right', position: { x: 200, y: 420 } })
  await p2.locator('.context-item', { hasText: /^Text box$/ }).click()
  await p2.waitForTimeout(250)
  await p2.keyboard.type('In the last section')
  await p2.keyboard.press('Escape')
  await p2.waitForSelector('.text-container.selected')
  await p2.locator('.section-tabs .tab', { hasText: /^First pet$/ }).click({ button: 'right' })
  await p2.locator('.context-item', { hasText: /^Delete section…$/ }).click()
  await p2.locator('.dialog button[type=submit]').click()
  await p2.locator('.section-tabs .tab', { hasText: /^First pet$/ }).waitFor({ state: 'detached' })
  await p2.waitForSelector('.text-container', { state: 'detached' })
  await p2.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await p2.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
  await p2.waitForFunction(() => document.querySelector('.error-bar')?.textContent?.includes('Undo skipped a change'), undefined, { timeout: 5000 })
  await p2.waitForTimeout(300)
  const left = await p2.evaluate(() => ({ on: document.querySelectorAll('.section-tabs .tab.on').length, boxes: document.querySelectorAll('.text-container').length, crumb: document.querySelector('.crumb.current')?.textContent ?? null }))
  assert(left.on === 0 && left.boxes === 0 && left.crumb !== 'First pet', `with no page shown, the skipped undo leaves no section open (${JSON.stringify(left)})`)
  // File > New Page then has no section to add to: it does nothing, rather than trying the deleted one.
  await p2.locator('.error-bar button', { hasText: 'Dismiss' }).click()
  await menu(again.app, 'menu:newPage')
  await p2.waitForTimeout(1000)
  const afterNew = await p2.evaluate(() => ({ error: document.querySelector('.error-bar')?.textContent ?? null, boxes: document.querySelectorAll('.text-container').length, rows: document.querySelectorAll('.page-list .page-row:not(.add)').length }))
  const firstGone = await fs.access(join(root, first)).then(
    () => false,
    () => true
  )
  assert(afterNew.error === null && afterNew.boxes === 0 && afterNew.rows === 0 && firstGone, `File > New Page does nothing with no section open (${JSON.stringify(afterNew)}, deleted folder gone: ${firstGone})`)
  step('with no page shown, an undo of a change in a deleted section leaves no section open')
  await again.app.close()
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
        await shownPage.screenshot({ path: join(dir, 'view-failure.png') })
      }
    } catch {
      /* the window may already be gone */
    }
  }
  process.exit(1)
})
