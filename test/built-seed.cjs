// For built.mjs: writes account.sealed and webdav.sealed as 0.1.0-beta9 did, by an Electron without fuses.
//   electron test/built-seed.cjs <userData> <account text> <webdav text>
'use strict';
const { app, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');

const [dir, account, webdav] = process.argv.slice(process.argv.indexOf(__filename) + 1);
app.setName(require('../package.json').productName); // on Linux the keyring has one key for each program name
app.setPath('userData', dir);
app.whenReady().then(async () => {
  for (const [name, text] of [['account.sealed', account], ['webdav.sealed', webdav]]) fs.writeFileSync(path.join(dir, name), await safeStorage.encryptStringAsync(text));
  app.quit(); // not exit(): the key itself is written to "Local State" when the program ends
}).catch((e) => { console.error(e); app.exit(1); });
