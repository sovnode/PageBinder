import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { changeViewSetting, loadViewSettings, viewSettings, viewSettingsWritesPending, whenViewSettingsWritten, VIEW_SETTINGS_FILE } from '../src/main/viewSettings'
import { DEFAULT_VIEW_SETTINGS } from '../src/shared/types'
import { tempDir, removeDir } from './helpers'

let dir: string
beforeEach(async () => {
  dir = await tempDir()
})
afterEach(async () => {
  await removeDir(dir)
})

const file = (): string => join(dir, VIEW_SETTINGS_FILE)

describe('view settings: reading', () => {
  it('a computer with no file yet has the page centred and the plain page list', () => {
    expect(DEFAULT_VIEW_SETTINGS).toEqual({ alignPageLeft: false, groupsInPageList: false })
    expect(loadViewSettings(dir)).toEqual(DEFAULT_VIEW_SETTINGS)
    expect(loadViewSettings(join(dir, 'no such folder'))).toEqual(DEFAULT_VIEW_SETTINGS)
  })

  it('reads what was saved', async () => {
    await fs.writeFile(file(), JSON.stringify({ alignPageLeft: true, groupsInPageList: true }))
    expect(loadViewSettings(dir)).toEqual({ alignPageLeft: true, groupsInPageList: true })
    expect(viewSettings()).toEqual({ alignPageLeft: true, groupsInPageList: true })
  })

  it('a damaged file gives the defaults, and a value that is not true or false gives that setting’s default', async () => {
    for (const text of ['', '{"alignPageLeft": tr', 'null', '[true, true]', '"alignPageLeft"', '7']) {
      await fs.writeFile(file(), text)
      expect(loadViewSettings(dir), text).toEqual(DEFAULT_VIEW_SETTINGS)
    }
    await fs.writeFile(file(), JSON.stringify({ alignPageLeft: 'yes', groupsInPageList: true, somethingElse: true }))
    expect(loadViewSettings(dir)).toEqual({ alignPageLeft: false, groupsInPageList: true })
  })

  it('hands out a copy, so a caller cannot change the settings by accident', () => {
    loadViewSettings(dir)
    viewSettings().alignPageLeft = true
    expect(viewSettings().alignPageLeft).toBe(false)
  })
})

describe('view settings: changing', () => {
  it('a change is in force at once and is written to the file, with no temporary files left', async () => {
    loadViewSettings(dir)
    const written = changeViewSetting('alignPageLeft', true)
    expect(viewSettings()).toEqual({ alignPageLeft: true, groupsInPageList: false })
    expect(await written).toEqual({ alignPageLeft: true, groupsInPageList: false })
    expect(JSON.parse(await fs.readFile(file(), 'utf8'))).toEqual({ alignPageLeft: true, groupsInPageList: false })
    expect(await fs.readdir(dir)).toEqual([VIEW_SETTINGS_FILE])
    expect(loadViewSettings(dir)).toEqual({ alignPageLeft: true, groupsInPageList: false })
  })

  it('quick changes are written in order, so the file ends with the last', async () => {
    loadViewSettings(dir)
    void changeViewSetting('alignPageLeft', true)
    void changeViewSetting('groupsInPageList', true)
    await changeViewSetting('alignPageLeft', false)
    expect(JSON.parse(await fs.readFile(file(), 'utf8'))).toEqual({ alignPageLeft: false, groupsInPageList: true })
  })

  it('says while a change is still being written, so quitting can wait for it', async () => {
    loadViewSettings(dir)
    expect(viewSettingsWritesPending()).toBe(false)
    void changeViewSetting('alignPageLeft', true)
    void changeViewSetting('groupsInPageList', true)
    expect(viewSettingsWritesPending()).toBe(true)
    await whenViewSettingsWritten()
    expect(viewSettingsWritesPending()).toBe(false)
    expect(JSON.parse(await fs.readFile(file(), 'utf8'))).toEqual({ alignPageLeft: true, groupsInPageList: true })
  })

  it('makes the settings folder when it is not there yet', async () => {
    const folder = join(dir, 'PageBinder Dev')
    loadViewSettings(folder)
    await changeViewSetting('groupsInPageList', true)
    expect(JSON.parse(await fs.readFile(join(folder, VIEW_SETTINGS_FILE), 'utf8'))).toEqual({ alignPageLeft: false, groupsInPageList: true })
  })

  it('a file that cannot be written never fails the caller, and the change still applies', async () => {
    // The settings folder's name is taken by a file, so the folder cannot be made.
    const blocked = join(dir, 'blocked')
    await fs.writeFile(blocked, '')
    loadViewSettings(blocked)
    await expect(changeViewSetting('alignPageLeft', true)).resolves.toEqual({ alignPageLeft: true, groupsInPageList: false })
    expect(viewSettings().alignPageLeft).toBe(true)
  })
})
