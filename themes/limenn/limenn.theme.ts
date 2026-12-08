// The limenn theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in limenn.settings.json and the generated limenn.settings.ts;
// change them with `astryx experimental theme editor set limenn ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {limennSettings} from './limenn.settings';

export const limennTheme = defineTheme({
  extends: limennSettings,
  name: 'limenn',
});
