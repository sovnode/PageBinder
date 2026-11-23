import type {
  PageDoc,
  PaperSettings,
  FileEntry,
  MailMeta,
  NotebookTree,
  LoadPageResult,
  SavePageResult,
  HistoryEntry,
  ViewSettings
} from '../shared/types'

export interface SearchHit {
  kind: 'page' | 'section' | 'group'
  rel: string
  title: string
  section: string
  sectionRel: string
  snippet?: string
  matchedIn: 'title' | 'body' | 'files' | 'printouts'
}

export interface SearchResults {
  query: string
  titles: SearchHit[]
  pages: SearchHit[]
  files: SearchHit[]
  printouts: SearchHit[]
  truncated: boolean
}

export interface IndexProgress {
  phase: 'idle' | 'indexing' | 'done' | 'error'
  done: number
  total: number
  rebuilt: boolean
  message?: string
}

/** A template: a page of the Templates notebook. */
export interface TemplateInfo {
  id: string
  /** `template:<id>`, kept as a section's default template. */
  ref: string
  name: string
  /** Its section in the Templates notebook, after any groups ("Group › Section"). */
  section: string
  rel: string
}

export interface RecycledPage {
  name: string
  kind: 'page' | 'section' | 'group'
  originalSection: string
  originalFolder: string
  title: string
  deleted: string
}

export interface Finding {
  kind: 'corrupt-page' | 'missing-file' | 'orphan-file' | 'stale-html' | 'history-over-policy' | 'temp-file' | 'regenerated-meta' | 'long-path'
  rel: string
  file?: string
  detail: string
  repair?: 'restore-from-history' | 'regenerate-html' | 'recycle-orphan' | 'prune-history' | 'remove-temp'
}

export interface VerifyReport {
  mode: 'quick' | 'full'
  pagesChecked: number
  filesChecked: number
  findings: Finding[]
  startedAt: string
  finishedAt: string
}

export interface HistoryPolicy {
  enabled: boolean
  keepAllHours: number
  dailyDays: number
  weeklyWeeks: number | null
}

export type DocName = 'description' | 'recovery' | 'history-verify' | 'uninstall' | 'shortcuts' | 'getting-started' | 'readme'

export interface AboutInfo {
  name: string
  version: string
  buildTime: string
  electron: string
  node: string
  chrome: string
  platform: string
  appPath: string
  userData: string
  dependencies: { name: string; version: string; license: string; description: string }[]
}

export interface NotebookProperties {
  root: string
  totalBytes: number
  fileCount: number
  historyBytes: number
  historyFiles: number
  largeAttachments: { rel: string; bytes: number }[]
  lastEdit: { when: string; by: string | null; pageRel: string; title: string } | null
}

export interface RecentNotebook {
  root: string
  name: string
  opened: string
}

export interface PageBinderApi {
  notebook: {
    recent(): Promise<RecentNotebook[]>
    /** The page last opened in the open notebook, if it was remembered. */
    lastPage(): Promise<string | null>
    /**
     * The page last opened in each section of the open notebook on this computer: page ID by section
     * path. Empty for a notebook not in the Recent list (the Templates notebook).
     */
    lastPages(): Promise<Record<string, string>>
    /** Remember that a page was opened, for its section (in the background; never fails). */
    rememberSectionPage(pageRel: string, pageId: string): Promise<void>
    /** Size, file counts, large attachments, and the last edit of the open notebook. */
    properties(): Promise<NotebookProperties>
    startupRoot(): Promise<string | null>
    forget(root: string): Promise<void>
    /** Open a recent notebook's folder in Finder or Explorer. */
    openFolder(root: string): Promise<void>
    pickFolder(): Promise<string | null>
    pickParent(): Promise<string | null>
    create(parentDir: string, name: string): Promise<NotebookTree>
    open(root: string): Promise<NotebookTree>
    reload(): Promise<NotebookTree>
    /** Open the Templates notebook (made on first use) as the current notebook. */
    openTemplates(): Promise<NotebookTree>
    rescan(): Promise<void>
    onTreeChanged(handler: () => void): () => void
    close(): Promise<void>
    setPaper(paper: PaperSettings): Promise<NotebookTree>
  }
  print: {
    print(rel: string, paper: PaperSettings): Promise<void>
    pdf(rel: string, paper: PaperSettings, title: string, outPath?: string): Promise<string | null>
    exportPages(scopeRel: string, format: 'html' | 'pdf', suggestedName: string): Promise<string | null>
  }
  recycle: {
    list(): Promise<RecycledPage[]>
    restore(name: string, fallbackSection: string): Promise<{ rel: string; tree: NotebookTree }>
    purge(name: string): Promise<void>
  }
  verify: {
    run(mode: 'quick' | 'full'): Promise<VerifyReport>
    repair(finding: Finding): Promise<string>
    setPolicy(policy: HistoryPolicy, recycleDays: number): Promise<NotebookTree>
    onProgress(handler: (p: { done: number; total: number }) => void): () => void
  }
  template: {
    list(): Promise<TemplateInfo[]>
    /** The Templates notebook's sections, for Save as template. */
    sections(): Promise<{ rel: string; name: string }[]>
    /** Copy a page into a section of the Templates notebook; returns the templates afterwards. */
    save(pageRel: string, sectionRel: string, name: string): Promise<TemplateInfo[]>
    /** `followsText`: the page is named after its first line of text, and follows it until renamed. */
    createPage(sectionRel: string, ref: string, title?: string): Promise<{ relPath: string; tree: NotebookTree; followsText: boolean }>
    setSectionDefault(rel: string, ref: string | null): Promise<NotebookTree>
  }
  move: {
    page(rel: string, targetSectionRel: string): Promise<{ rel: string; tree: NotebookTree }>
    /** Copy a page into a section; `fromRoot` names the notebook it was copied in, when that is not the open one. */
    copyPage(rel: string, targetSectionRel: string, fromRoot?: string): Promise<{ rel: string; tree: NotebookTree }>
    container(rel: string, targetContainerRel: string): Promise<{ rel: string; tree: NotebookTree }>
    copyContainer(rel: string, targetContainerRel: string): Promise<{ rel: string; tree: NotebookTree }>
    deleteContainer(rel: string): Promise<NotebookTree>
  }
  about: {
    doc(name: DocName): Promise<string>
    info(): Promise<AboutInfo>
    userName(): Promise<string>
  }
  log(text: string): Promise<void>
  search: {
    query(query: string, scopeRel: string): Promise<SearchResults>
    status(): Promise<IndexProgress>
    rebuild(): Promise<void>
    onProgress(handler: (p: IndexProgress) => void): () => void
  }
  /** The window's spelling checker, the one that underlines misspelled words in red. */
  spell: {
    isMisspelled(word: string): boolean
    suggestions(word: string): string[]
    addToDictionary(word: string): Promise<void>
    /** Windows: the word under a right-click on text and Windows' suggestions for it; `word` is '' when it is not underlined. */
    onMisspelling(handler: (report: { word: string; suggestions: string[] }) => void): () => void
  }
  file: {
    open(rel: string): Promise<void>
    reveal(rel: string): Promise<void>
    pathFor(file: File): string
  }
  /** A link's address in the default browser or mail program; web and email addresses only (false when not opened). */
  link: {
    open(href: string): Promise<boolean>
    /** Copy link: the address onto the clipboard as text. */
    copy(href: string): Promise<void>
  }
  fileUrl(rel: string): string
  section: {
    create(containerRel: string, name: string, color?: string): Promise<{ rel: string; tree: NotebookTree }>
    createGroup(containerRel: string, name: string): Promise<{ rel: string; tree: NotebookTree }>
    rename(rel: string, name: string): Promise<{ rel: string; tree: NotebookTree }>
    setColor(rel: string, color: string): Promise<NotebookTree>
    /** Mark a section or group inactive (grey, after the active tabs) or active again. */
    setInactive(rel: string, inactive: boolean): Promise<NotebookTree>
  }
  page: {
    /** `titleBlock`: start a blank page with the page name and creation date at the top. */
    /** `followsText`: the page was made from the section's default template and is named after its first line of text. */
    create(sectionRel: string, title?: string, opts?: { titleBlock?: boolean }): Promise<{ relPath: string; tree: NotebookTree; followsText: boolean }>
    load(rel: string): Promise<LoadPageResult>
    save(rel: string, doc: PageDoc): Promise<SavePageResult>
    saveDraft(rel: string, doc: PageDoc): Promise<void>
    discardDraft(rel: string): Promise<void>
    listHistory(rel: string): Promise<HistoryEntry[]>
    readSnapshot(rel: string, name: string): Promise<PageDoc | undefined>
    snapshotHtml(rel: string, name: string): Promise<string>
    restoreSnapshot(rel: string, name: string): Promise<SavePageResult & { tree: NotebookTree }>
    copySnapshot(rel: string, name: string): Promise<{ relPath: string; tree: NotebookTree }>
    /** `firstName`: the name given right after creating the page, which its title block takes too. `from`: the folder
     *  renamed, which may differ from `rel` when a save had just moved it. */
    rename(rel: string, title: string, opts?: { firstName?: boolean }): Promise<SavePageResult & { tree: NotebookTree; from: string }>
    addImage(rel: string, originalName: string, bytes: ArrayBuffer): Promise<FileEntry>
    pickImages(rel: string): Promise<FileEntry[]>
    addImagePaths(rel: string, paths: string[]): Promise<FileEntry[]>
    addFiles(rel: string, paths: string[]): Promise<{ entry: FileEntry; mail?: MailMeta }[]>
    pickFiles(rel: string): Promise<{ entry: FileEntry; mail?: MailMeta }[]>
    /** Copy files from one page's folder into another's; `fromRoot` names the notebook copied from, when it is not the open one. */
    copyFilesBetween(fromRel: string, toRel: string, items: { sub: 'images' | 'attachments'; name: string; originalName?: string }[], fromRoot?: string): Promise<{ sub: 'images' | 'attachments'; from: string; entry: FileEntry }[]>
    readAttachment(rel: string, sub: 'images' | 'attachments', name: string): Promise<ArrayBuffer>
    delete(rel: string): Promise<{ name: string; tree: NotebookTree }>
    /** Mark pages of one section inactive (grey, at the end of the list) or active again, by page ID. */
    setInactive(sectionRel: string, pageIds: string[], inactive: boolean): Promise<NotebookTree>
  }
  /** The View menu's settings for this computer; every window hears each change (the menu's checkboxes make them). */
  view: {
    get(): Promise<ViewSettings>
    onChanged(handler: (settings: ViewSettings) => void): () => void
  }
  /** This window's full screen, for the bar that leaves it (FullScreenBar). */
  fullScreen: {
    get(): Promise<boolean>
    leave(): Promise<void>
    onChange(handler: (on: boolean) => void): () => void
  }
  onMenu(channel: string, handler: () => void): () => void
}

declare global {
  interface Window {
    pagebinder: PageBinderApi
  }
}
