/**
 * The View menu's checkboxes for this computer (see ViewSettings), kept in the settings folder as
 * view-settings.json. The main process is the only keeper: the menu's checkboxes are right before any
 * window opens, and pages ask for the settings (view:get) and hear of changes (view:changed). Nothing
 * here is ever written into a notebook. Start fresh sets the file aside with the app's other files
 * (OWN_FILES in settingsFolder.ts).
 */
import { promises as fs, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_VIEW_SETTINGS, type ViewSettings } from '../shared/types'
import { atomicWriteFile } from './storage/atomic'

export const VIEW_SETTINGS_FILE = 'view-settings.json'

let folder: string | undefined
let current: ViewSettings = { ...DEFAULT_VIEW_SETTINGS }
// Writes run one at a time, in order, so the file always ends with the latest settings.
let writing: Promise<void> = Promise.resolve()
let pending = 0

/** Writes of a changed setting still under way; quitting waits for them (see index.ts), as for recent.ts. */
export function viewSettingsWritesPending(): boolean {
  return pending > 0
}

export function whenViewSettingsWritten(): Promise<void> {
  return writing
}

/**
 * Read the settings once at start, before the menu is built. A missing or damaged file, or a value
 * that is not true or false, gives the default for that setting: the app never fails to start over it.
 */
export function loadViewSettings(dir: string): ViewSettings {
  folder = dir
  let saved: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(readFileSync(join(dir, VIEW_SETTINGS_FILE), 'utf8')) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) saved = parsed as Record<string, unknown>
  } catch {
    /* no file yet, or a damaged one: the defaults */
  }
  const next: ViewSettings = { ...DEFAULT_VIEW_SETTINGS }
  for (const key of Object.keys(next) as (keyof ViewSettings)[]) {
    const value = saved[key]
    if (typeof value === 'boolean') next[key] = value
  }
  current = next
  return viewSettings()
}

/** The settings in force now (a copy, so a caller cannot change them by accident). */
export function viewSettings(): ViewSettings {
  return { ...current }
}

/**
 * Change one setting. It is in force at once (viewSettings() returns it straight away); the file is
 * written in the background, and the returned promise settles once it is. It never rejects: a
 * setting that could not be written still applies until PageBinder quits.
 */
export function changeViewSetting(key: keyof ViewSettings, value: boolean): Promise<ViewSettings> {
  current = { ...current, [key]: value }
  const settings = viewSettings()
  const dir = folder
  pending += 1
  writing = writing
    .then(async () => {
      if (!dir) return
      await fs.mkdir(dir, { recursive: true })
      await atomicWriteFile(join(dir, VIEW_SETTINGS_FILE), JSON.stringify(settings, null, 2))
    })
    .catch(() => undefined)
    .finally(() => {
      pending -= 1
    })
  return writing.then(() => settings)
}
