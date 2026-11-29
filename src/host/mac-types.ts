/** Set by the Mac app (as `globalThis.__limennMac`) before any script of a page runs. */
export interface MacLaunch {
  /** App version (from Info.plist; matches package.json). */
  version: string;
  /** Which page this is: the hidden core router, the hidden engine, a visible page, or a chat site. */
  role: 'core' | 'engine' | 'workspace' | 'review' | 'settings' | 'welcome' | 'site';
  /** First launch of the app (shows the welcome page). */
  firstRun: boolean;
}

export interface MacFolderStatus {
  /** Folder name only (never the full path). */
  folder: string | null;
  access: 'readwrite' | 'read' | null;
}

export interface MacFileEntry {
  path: string;
  name: string;
  size: number;
  mtime: number;
}
