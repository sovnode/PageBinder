/// <reference lib="dom" />
/**
 * The View menu through the real Electron window: full screen and the bar that leaves it.
 * This suite has its own settings folder, because the View menu's settings are kept there
 * (view-settings.json) and must not reach the suites that share one.
 *   npx tsx scripts/e2e-view.ts
 */
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'
import { useApp } from './e2e-save'
import { promises as fs } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createNotebook } from '../src/main/storage/notebook'
import { createSection } from '../src/main/storage/section'
import { createPage } from '../src/main/storage/page'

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

async function main(): Promise<void> {
  const base = join(tmpdir(), `pagebinder-e2e-view-${Date.now()}`)
  await fs.mkdir(base, { recursive: true })
  const userData = join(base, 'userData')
  const root = await createNotebook(base, 'View notebook')
  const notes = await createSection(root, '', 'Notes', '#1D9E75')
  await createPage(root, notes, 'First page')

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

    // The pointer at the top edge brings the bar; it stays while the pointer is on it and goes when it leaves.
    await page.mouse.move(300, 0)
    await barShown(page, false, 3000)
    const bar = (await page.locator('.fullscreen-bar').boundingBox())!
    assert(Math.abs(bar.y) < 1, `the bar sits at the top edge (y ${bar.y})`)
    await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2)
    await page.waitForTimeout(700)
    assert((await page.locator('.fullscreen-bar').count()) === 1, 'the bar stays while the pointer is on it')
    await page.mouse.move(bar.x + bar.width / 2, 400)
    await page.waitForSelector('.fullscreen-bar', { state: 'detached', timeout: 3000 })
    // Dragging to the top edge with the button held (moving an object, say) does not bring it.
    await page.mouse.move(300, 400)
    await page.mouse.down()
    await page.mouse.move(300, 0, { steps: 4 })
    await page.mouse.up()
    await page.waitForTimeout(500)
    assert((await page.locator('.fullscreen-bar').count()) === 0, 'a drag to the top edge does not bring the bar')
    await page.mouse.move(300, 400)
    step('the pointer at the top edge brings the bar, which goes once the pointer leaves it, and a drag does not')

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

  await app.close()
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
