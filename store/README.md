# Publishing limenn

Goal: users click **Add to Chrome** or **Add to Firefox** and limenn is installed, with automatic updates.

| Store | Kit | Cost | Build |
|---|---|---|---|
| Chrome Web Store (also Edge, Brave, Arc) | [listing.md](listing.md) | $5 once | `npm run release` → `release/limenn-<version>.zip` |
| Firefox add-on store | [firefox-listing.md](firefox-listing.md) | free | `npm run sign:firefox` (unlisted) / `-- listed` |

## Checklist

**Chrome Web Store**
- [ ] Developer account at https://chrome.google.com/webstore/devconsole (julius@limenn.io), pay the $5 fee, verify the contact e-mail
- [ ] Make sure the GitHub repository is public (privacy policy and support links point there)
- [ ] `npm run release`, upload the zip
- [ ] Paste the listing, privacy tab and reviewer notes from [listing.md](listing.md)
- [ ] Screenshots at 1280×800 (list in listing.md)
- [ ] Submit, then note the item ID from the URL (`…/detail/limenn/<ID>`)

**Firefox**
- [ ] Account + API keys at https://addons.mozilla.org/developers/
- [ ] Commit, then `npm run sign:firefox`, attach `limenn-firefox.xpi` to the GitHub release
- [ ] `npm run sign:firefox -- listed` and fill in the listing from [firefox-listing.md](firefox-listing.md)

**Mac app** (separately): Apple Developer ID ($99/year) → notarized `.dmg` in the GitHub release.

## Once the listings are live

Put this at the top of the main README's *Install* section (replace `<CHROME-ID>`), and move the manual steps under a "Developer install" heading:

```markdown
### One click

| Chrome, Edge, Brave, Arc | Firefox |
|---|---|
| [**Add to Chrome**](https://chromewebstore.google.com/detail/limenn/<CHROME-ID>) | [**Add to Firefox**](https://addons.mozilla.org/firefox/addon/limenn/) |

Click the button for your browser, then **Add**. Updates install automatically.
```

Edge users: on the Chrome Web Store page, Edge asks once to "Allow extensions from other stores". Click **Allow**, then **Get**.
