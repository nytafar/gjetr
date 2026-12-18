// The gallery's one script: draws the page named on <body data-page>.
import { agentsPage, workspacePage } from './lists.js';
import { indexPage, nativePage, rowPage, tokensPage, topbarPage } from './pages.js';
import { notificationsPage } from './notifications.js';
import { settingsPage } from './settings.js';
import { terminalPage } from './terminal.js';
import { usagePageGallery } from './usage.js';
import { usageLabPage } from './usageLab.js';
import { designsPage } from './designs.js';
import { fontsPage } from './fonts.js';
import { appearancePage } from './appearance.js';

const PAGES = { index: indexPage, tokens: tokensPage, row: rowPage, agents: agentsPage, workspace: workspacePage, topbar: topbarPage, terminal: terminalPage, notifications: notificationsPage, settings: settingsPage, usage: usagePageGallery, 'usage-lab': usageLabPage, designs: designsPage, fonts: fontsPage, appearance: appearancePage, native: nativePage };
const page = document.body.dataset.page;
PAGES[page](document.getElementById('stage'));
// The native page is ready when the plugin's view has drawn (its own script says so).
// A page in the phone app (`?live=1`) is ready once the app has sent it something to draw.
if (page !== 'native' && page !== 'fonts' && new URLSearchParams(location.search).get('live') !== '1') document.documentElement.dataset.ready = '1';
