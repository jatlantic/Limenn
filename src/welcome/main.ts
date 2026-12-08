// Welcome page, opened once after installation: the three steps to get going.
import { licenseMailto } from '../shared/contact';
import { logoSvg } from '../shared/logo';
import { IS_MAC_APP } from '../shared/platform';

document.getElementById('logo')!.innerHTML = logoSvg(20, 'wl-logo');
document.getElementById('open-workspace')!.addEventListener('click', () => chrome.runtime.sendMessage({ type: 'limenn:workspace:open' }));
document.querySelectorAll<HTMLButtonElement>('[data-site]').forEach((b) =>
  b.addEventListener('click', () => chrome.runtime.sendMessage({ type: 'limenn:workspace:open-site', site: b.dataset.site })),
);
document.querySelector<HTMLAnchorElement>('#lic-mail')!.href = licenseMailto();

// Mac app: no toolbar and no bar on the sites; the assistants are signed in to inside the app.
if (IS_MAC_APP) {
  document.querySelector('#step-pin h2')!.textContent = 'sign in to your assistants';
  document.querySelector('#step-pin p')!.textContent =
    'Click ChatGPT, Claude or Grok in the list on the left and sign in once. Each one runs inside limenn with its own sign-in. You only ever type in the workspace: the site receives just the cleaned text.';
  document.querySelectorAll<HTMLElement>('.on-site').forEach((e) => (e.hidden = true));
  document.querySelector('#vault-where')!.closest('div')!.querySelector('h2')!.textContent = 'optional: add your project folders';
  document.getElementById('vault-where')!.textContent = 'Open the Details panel (toolbar button, ⌥⌘R) and click Add project, once per folder.';
  document.querySelector('#open-workspace')!.textContent = 'open the workspace';
}
