/** One code base serves Chrome, Firefox and the Mac app; the few differences are decided at run time. */
export const IS_FIREFOX = navigator.userAgent.includes('Firefox/');

/** Running inside the limenn Mac app (src/host/mac-*.ts set this marker before any page code runs). */
export const IS_MAC_APP = '__limennMac' in globalThis;

/** The Document vault needs a folder picker: Chromium's File System Access API, or the Mac app's native one. */
export const HAS_FOLDER_PICKER = IS_MAC_APP || 'showDirectoryPicker' in globalThis;
