/// <reference lib="dom" />
/**
 * The View menu through the real Electron window: full screen and the bar that leaves it, and the
 * page centred in the window or aligned left. This suite has its own settings folder, because the
 * View menu's settings are kept there (view-settings.json) and must not reach the suites that share one.
 *   npx tsx scripts/e2e-view.ts
 */
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'
import { useApp, saveViaMenu } from './e2e-save'
import { promises as fs } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createNotebook } from '../src/main/storage/notebook'
import { createSection } from '../src/main/storage/section'
import { createPage } from '../src/main/storage/page'
import type { PageDoc } from '../src/shared/types'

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
  process.stdout.write(`\nPASS: view. Files kept at ${base}\n`)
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
