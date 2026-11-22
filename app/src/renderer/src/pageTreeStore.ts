/**
 * Which sections and groups are open in the page list with groups (components/PageTree.tsx), kept
 * per notebook on this computer in the window's local storage (as textDefaults.ts keeps its
 * defaults), never in the notebook. Start fresh clears it with the rest of local storage.
 */
import { pageTreeStorageKey, parseOverrides, remapOverrides, serializeOverrides, type OpenOverrides } from '@shared/pageTree'

export function loadOpenOverrides(notebookId: string): Map<string, boolean> {
  try {
    return parseOverrides(window.localStorage.getItem(pageTreeStorageKey(notebookId)))
  } catch {
    return new Map()
  }
}

export function saveOpenOverrides(notebookId: string, overrides: OpenOverrides): void {
  try {
    if (overrides.size) window.localStorage.setItem(pageTreeStorageKey(notebookId), serializeOverrides(overrides))
    else window.localStorage.removeItem(pageTreeStorageKey(notebookId))
  } catch {
    /* storage unavailable or full: the list still works, it is just not remembered */
  }
}

type RemapListener = (notebookId: string, from: string, to: string) => boolean
const listeners = new Set<RemapListener>()

/**
 * A section or group was renamed or moved from `from` to `to`: its open or closed state, and that of
 * everything in it, goes with it. A page list with groups that is showing takes it over (and stores
 * it); otherwise the stored state is changed here.
 */
export function remapOpenState(notebookId: string, from: string, to: string): void {
  let taken = false
  for (const listener of listeners) if (listener(notebookId, from, to)) taken = true
  if (taken) return
  const before = loadOpenOverrides(notebookId)
  const after = remapOverrides(before, from, to)
  if (after !== before) saveOpenOverrides(notebookId, after)
}

/** For a showing page list: hear of renamed and moved containers. Returns the way to stop. */
export function onOpenStateRemap(listener: RemapListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
