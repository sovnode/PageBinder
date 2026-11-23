/**
 * Sections and section groups: create, rename, recolor, reorder, mark inactive.
 */
import { promises as fs } from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { exists, renameDurable } from './atomic'
import {
  FORMAT_VERSION,
  SECTION_COLORS,
  type GroupMeta,
  type NotebookMeta,
  type SectionMeta
} from '../../shared/types'
import { newId, now } from './ids'
import { sanitizeName, uniqueName } from './names'
import { mapLimit, readJson, writeJson, SCAN_CONCURRENCY } from './notebook'
import { GROUP_META, NOTEBOOK_META, PAGE_SUFFIX, SECTION_META, TEMPLATES_DIR, isHiddenEntry, resolveInside, toRel } from './paths'

async function containerMetaPath(root: string, containerRel: string): Promise<string> {
  if (containerRel === '' || containerRel === '.') return join(root, NOTEBOOK_META)
  return join(resolveInside(root, containerRel), GROUP_META)
}

async function appendToOrder(root: string, containerRel: string, folderName: string): Promise<void> {
  const metaPath = await containerMetaPath(root, containerRel)
  const meta = await readJson<NotebookMeta | GroupMeta>(metaPath)
  if (!meta) return
  const order = Array.isArray(meta.order) ? meta.order : []
  if (!order.includes(folderName)) order.push(folderName)
  await writeJson(metaPath, { ...meta, order, ...(metaPath.endsWith(NOTEBOOK_META) ? { modified: now() } : {}) })
}

async function replaceInOrder(root: string, containerRel: string, from: string, to: string): Promise<void> {
  const metaPath = await containerMetaPath(root, containerRel)
  const meta = await readJson<NotebookMeta | GroupMeta>(metaPath)
  if (!meta || !Array.isArray(meta.order)) return
  await writeJson(metaPath, { ...meta, order: meta.order.map((n) => (n === from ? to : n)) })
}

export async function createSection(root: string, containerRel: string, name: string, color?: string): Promise<string> {
  const containerAbs = containerRel ? resolveInside(root, containerRel) : root
  const folder = await uniqueName(containerAbs, sanitizeName(name))
  const dir = join(containerAbs, folder)
  await fs.mkdir(dir)
  const meta: SectionMeta = {
    format: FORMAT_VERSION,
    id: newId(),
    name: name.trim() || folder,
    color: color ?? SECTION_COLORS[0]!,
    created: now(),
    pageOrder: []
  }
  await writeJson(join(dir, SECTION_META), meta)
  await appendToOrder(root, containerRel, folder)
  return toRel(root, dir)
}

export async function createGroup(root: string, containerRel: string, name: string): Promise<string> {
  const containerAbs = containerRel ? resolveInside(root, containerRel) : root
  const folder = await uniqueName(containerAbs, sanitizeName(name))
  const dir = join(containerAbs, folder)
  await fs.mkdir(dir)
  const meta: GroupMeta = { format: FORMAT_VERSION, id: newId(), name: name.trim() || folder, created: now(), order: [] }
  await writeJson(join(dir, GROUP_META), meta)
  await appendToOrder(root, containerRel, folder)
  return toRel(root, dir)
}

/** Rename a section or group. Renames the folder too and returns the new relative path. */
export async function renameContainer(root: string, rel: string, newName: string): Promise<string> {
  const abs = resolveInside(root, rel)
  const sectionPath = join(abs, SECTION_META)
  const groupPath = join(abs, GROUP_META)
  const section = await readJson<SectionMeta>(sectionPath)
  const group = section ? undefined : await readJson<GroupMeta>(groupPath)
  if (!section && !group) throw new Error(`Not a section or group: ${rel}`)
  const trimmed = newName.trim()
  if (!trimmed) return rel
  if (section) await writeJson(sectionPath, { ...section, name: trimmed })
  if (group) await writeJson(groupPath, { ...group, name: trimmed })

  const parent = dirname(abs)
  const wanted = sanitizeName(trimmed)
  if (wanted.toLowerCase() === basename(abs).toLowerCase()) return rel
  const folder = await uniqueName(parent, wanted)
  const dest = join(parent, folder)
  await renameDurable(abs, dest)
  await replaceInOrder(root, toRel(root, parent), basename(abs), folder)
  return toRel(root, dest)
}

export async function setSectionColor(root: string, rel: string, color: string): Promise<void> {
  const path = join(resolveInside(root, rel), SECTION_META)
  const meta = await readJson<SectionMeta>(path)
  if (!meta) throw new Error(`Not a section: ${rel}`)
  await writeJson(path, { ...meta, color })
}

/**
 * Mark a section or group inactive (shown grey, after the active tabs) or active again. The mark is
 * an optional field of its own section.json or group.json, removed again when it is made active, so
 * the file reads as before. 1.2.4 keeps the field when it rewrites the file.
 */
export async function setContainerInactive(root: string, rel: string, inactive: boolean): Promise<void> {
  const abs = resolveInside(root, rel)
  for (const name of [SECTION_META, GROUP_META]) {
    const path = join(abs, name)
    const meta = await readJson<SectionMeta | GroupMeta>(path)
    if (!meta) continue
    const { inactive: _was, ...rest } = meta
    await writeJson(path, inactive ? { ...rest, inactive: true } : rest)
    return
  }
  throw new Error(`Not a section or group: ${rel}`)
}

/**
 * Mark pages of one section inactive (shown grey, at the end of the page list) or active again, by
 * page ID in the section's section.json (`inactivePages`). The pages' own files are not touched.
 */
export async function setPagesInactive(root: string, sectionRel: string, pageIds: string[], inactive: boolean): Promise<void> {
  const path = join(resolveInside(root, sectionRel), SECTION_META)
  const meta = await readJson<SectionMeta>(path)
  if (!meta) throw new Error(`Not a section: ${sectionRel}`)
  const { inactivePages: was, ...rest } = meta
  const ids = new Set(Array.isArray(was) ? was : [])
  for (const id of pageIds) {
    if (inactive) ids.add(id)
    else ids.delete(id)
  }
  await writeJson(path, ids.size ? { ...rest, inactivePages: [...ids] } : rest)
}

export async function setChildOrder(root: string, containerRel: string, order: string[]): Promise<void> {
  const metaPath = await containerMetaPath(root, containerRel)
  const meta = await readJson<NotebookMeta | GroupMeta>(metaPath)
  if (!meta) return
  await writeJson(metaPath, { ...meta, order })
}

export async function setPageOrder(root: string, sectionRel: string, pageOrder: string[]): Promise<void> {
  const path = join(resolveInside(root, sectionRel), SECTION_META)
  const meta = await readJson<SectionMeta>(path)
  if (!meta) return
  await writeJson(path, { ...meta, pageOrder })
}

/** A section's permanent ID, from its section.json; null when it cannot be read. */
export async function sectionIdAt(root: string, sectionRel: string): Promise<string | null> {
  const meta = await readJson<SectionMeta>(join(resolveInside(root, sectionRel), SECTION_META))
  return meta && typeof meta.id === 'string' && meta.id ? meta.id : null
}

/**
 * Every section's permanent ID (from its section.json) by its path, found as the notebook scan finds
 * sections but reading no page and writing nothing. `complete` is false when a folder or a metadata
 * file that is there could not be read, so a section may be missing from `ids`.
 */
export async function sectionIdsByRel(root: string): Promise<{ ids: Map<string, string>; complete: boolean }> {
  const ids = new Map<string, string>()
  let complete = true
  const walk = async (rel: string): Promise<void> => {
    const dir = rel ? resolveInside(root, rel) : root
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      complete = false
      return
    }
    // As in the scan: no hidden folders, no pages, and not the old template folder of earlier versions.
    const folders = entries.filter((e) => e.isDirectory() && !isHiddenEntry(e.name) && !e.name.endsWith(PAGE_SUFFIX) && !(rel === '' && e.name === TEMPLATES_DIR))
    await mapLimit(folders, SCAN_CONCURRENCY, async (e) => {
      const childRel = rel ? `${rel}/${e.name}` : e.name
      const child = join(dir, e.name)
      const [section, group] = await Promise.all([readJson<SectionMeta>(join(child, SECTION_META)), readJson<GroupMeta>(join(child, GROUP_META))])
      if (group) await walk(childRel)
      else if (section) {
        if (typeof section.id === 'string' && section.id) ids.set(childRel, section.id)
      } else if ((await exists(join(child, SECTION_META))) || (await exists(join(child, GROUP_META)))) complete = false
    })
  }
  await walk('')
  return { ids, complete }
}
