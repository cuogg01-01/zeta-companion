const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

assert(manifest.manifest_version === 3, 'Manifest V3 required');
assert(manifest.version === '0.5.0', 'Expected version 0.5.0');
assert(manifest.permissions.includes('storage'), 'storage permission missing');
assert(manifest.permissions.includes('sidePanel'), 'sidePanel permission missing');
assert(manifest.host_permissions.includes('https://zeta-ai.io/*'), 'Zeta host permission missing');
assert(!manifest.content_scripts, 'Scene saver content script should be removed');
assert(!manifest.permissions.includes('scripting'), 'Unused scripting permission should be removed');
assert(!manifest.permissions.includes('clipboardWrite'), 'Unused clipboard permission should be removed');
assert(manifest.permissions.includes('idle'), 'idle permission missing');
assert(manifest.permissions.includes('alarms'), 'alarms permission missing');
assert(manifest.permissions.includes('windows'), 'windows permission missing');

for (const file of ['background.js', 'sidepanel.html', 'sidepanel.css', 'sidepanel.js']) {
  assert(fs.existsSync(path.join(root, file)), `Missing file: ${file}`);
}
assert(!fs.existsSync(path.join(root, 'content.js')), 'Unused scene saver content script should be deleted');

for (const file of ['background.js', 'sidepanel.js']) {
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  new vm.Script(source, { filename: file });
}

const html = fs.readFileSync(path.join(root, 'sidepanel.html'), 'utf8');
assert(html.includes('id="trackingHint"'), 'Automatic tracking hint missing');
assert(html.includes('id="trackingBadge"'), 'Automatic tracking badge missing');
assert(!html.includes('phrase'), 'Phrase library UI should be removed');
assert(!html.includes('scene'), 'Scene saver UI should be removed');
assert(html.includes('id="dailyChart"'), 'Daily chart missing');
assert(html.includes('id="exportReport"'), 'CSV export control missing');
assert(html.includes('id="resetReport"'), 'Reset control missing');

const background = fs.readFileSync(path.join(root, 'background.js'), 'utf8');
assert(background.includes('chrome.idle.onStateChanged'), 'Idle state tracking listener missing');
assert(background.includes('chrome.tabs.onActivated'), 'Active tab tracking listener missing');
assert(background.includes('chrome.windows.onFocusChanged'), 'Window focus tracking listener missing');
assert(background.includes('chrome.alarms.onAlarm'), 'Heartbeat alarm listener missing');
assert(background.includes('function nextLocalMidnight(timestamp)'), 'Local midnight boundary helper missing');
assert(background.includes('isDifferentLocalDay(lastCheckpoint, now)'), 'Daily session rollover check missing');
assert(!background.includes('MAX_RESUME_GAP_MS'), 'Three-hour cutoff should be removed');
assert(background.includes('handleBrowserStartup'), 'Browser restart handler missing');
assert(!background.includes('ZETA_COMPANION_SAVE_SCENE'), 'Scene saving message handler should be removed');

const sidepanel = fs.readFileSync(path.join(root, 'sidepanel.js'), 'utf8');
assert(sidepanel.includes("session.measurement !== 'active-tab'"), 'Legacy manual sessions must be excluded from automatic totals');
assert(sidepanel.includes("session.measurement === 'active-tab'"), 'CSV should count automatic sessions only');
assert(!sidepanel.includes('STORAGE_KEYS.phrases'), 'Phrase library storage access should be removed');
assert(!sidepanel.includes('STORAGE_KEYS.scenes'), 'Scene storage access should be removed');

for (const size of [16, 48, 128]) assert(fs.existsSync(path.join(root, `icons/icon-${size}.png`)), `Missing ${size}px icon`);
console.log('PASS: manifest, required files, syntax, reduced permissions, and usage-report UI');
