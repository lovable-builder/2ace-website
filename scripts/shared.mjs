// Small facts and helpers the build scripts have in common.
import fs from 'node:fs';

// The company line printed in the footer of the help pages and the PDF manuals.
export const LEGAL = '2ACE sp. z o.o. · ul. Ostrobramska 101A lok. 301, 04-041 Warszawa · NIP 1133212948 · REGON 545746743 · KRS 0001267111 · hello@2ace.pl · +48 608 180 946';

export const todayLong = () => new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

// Headless Chrome for the PDF and image scripts. Stops the script with a message when it is not installed.
export function findChrome() {
  const chrome = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => fs.existsSync(p));
  if (!chrome) { console.error('Chrome not found'); process.exit(1); }
  return chrome;
}
