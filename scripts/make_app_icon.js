// Draws the Mac app icon (desktop/build/icon.png, 1024x1024) from the app's arc mark.
// Run: node scripts/make_app_icon.js   (uses the pre-installed Playwright Chromium)
const { chromium } = require('playwright');
const path = require('path');

const out = path.join(__dirname, '..', 'desktop', 'build', 'icon.png');
// macOS icon grid: an 824 px rounded square centred on a 1024 px canvas
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0a6470"/><stop offset="1" stop-color="#06525c"/></linearGradient></defs>
  <rect x="100" y="100" width="824" height="824" rx="185" fill="url(#g)"/>
  <g transform="translate(272 262) scale(20)"><path fill="#f7f9f8" d="M2.5 21.5V12a9.5 9.5 0 0 1 19 0v9.5h-6V12a3.5 3.5 0 0 0-7 0v9.5z"/></g>
</svg>`;

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1024, height: 1024 } });
  await page.setContent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`);
  await page.screenshot({ path: out, omitBackground: true, clip: { x: 0, y: 0, width: 1024, height: 1024 } });
  await browser.close();
  console.log(`wrote ${out}`);
})();
