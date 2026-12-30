// Makes the README pictures in docs/assets/ from the screenshots: the header, and the features cut down to what they
// show. Needs Google Chrome and the browser tests' Playwright (cd tests/web && npm ci). Run after web.mjs:
//   node tests/screenshots/readme.mjs && tests/screenshots/slim.sh docs/assets/*.png
// Sources: screenshots/web/app/ (web.mjs), Website/screenshots/{android,ios,desktop}/ (the apps' own capture scripts).
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
const { chromium } = createRequire(new URL('../web/', import.meta.url))('playwright')
const root = fileURLToPath(new URL('../../', import.meta.url)), url = (p) => pathToFileURL(root + p).href
mkdirSync(root + 'docs/assets', { recursive: true })
const browser = await chromium.launch({ channel: 'chrome' })
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1.5 })
await page.goto(url('Website/index.html')) // a page of its own origin, so that local files may be shown
const draw = async (html, file, on = page) => {
  await on.setContent(`<style>*{box-sizing:border-box;margin:0}body{background:transparent}</style>${html}`, { waitUntil: 'load' })
  await on.evaluate(() => Promise.all([document.fonts.ready, ...[...document.images].map((i) => i.decode())]))
  await on.locator('#c').screenshot({ path: root + 'docs/assets/' + file, omitBackground: true })
  console.log('drew', file)
}
const inter = `@font-face{font-family:Inter;src:url(${url('server/public/fonts/Inter/Inter-Regular.woff2')});font-weight:400}
@font-face{font-family:Inter;src:url(${url('server/public/fonts/Inter/Inter-SemiBold.woff2')});font-weight:600}
@font-face{font-family:Inter;src:url(${url('server/public/fonts/Inter/Inter-Bold.woff2')});font-weight:700}`

// The header: one server's files on every screen. The night sky with a few stars is the apps' About panel.
const stars = [[150, 512, 1.5], [330, 470, 2], [470, 520, 1.5], [560, 60, 2], [610, 260, 1.5], [420, 40, 1.5],
  [250, 30, 1.5], [1230, 40, 2], [900, 30, 1.5], [530, 380, 1.5], [30, 150, 1.5]]
  .map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="#fff" fill-opacity=".55"/>`).join('')
await draw(`<style>${inter}
#c{position:relative;width:1280px;height:560px;background:#0B1120;border-radius:22px;overflow:hidden;font-family:Inter;color:#F1F5F9;-webkit-font-smoothing:antialiased}
svg{position:absolute;inset:0}
.b{position:absolute;left:64px;top:56px;display:flex;align-items:center;gap:14px;font-weight:700;font-size:28px;letter-spacing:-.01em}
.b img{width:46px;height:46px}
h1{position:absolute;left:64px;top:168px;font-size:46px;line-height:54px;font-weight:700;letter-spacing:-.03em;width:480px}
h1 span{color:#60A5FA}
.p{position:absolute;left:64px;top:310px;width:470px;font-size:18px;line-height:28px;color:#A9B4C6}
.on{position:absolute;left:64px;top:420px;display:flex;flex-wrap:wrap;gap:8px;width:500px}
.on span{font-size:14px;padding:6px 12px;border:1px solid #2A3550;border-radius:999px;color:#CBD5E1}
.web{position:absolute;left:600px;top:84px;width:900px;border-radius:12px;border:1px solid #2A3550;box-shadow:0 30px 80px -24px #000;overflow:hidden;background:#fff}
.bar{height:26px;background:#E8EDF5;display:flex;align-items:center;gap:6px;padding-left:12px}.bar i{width:9px;height:9px;border-radius:50%;background:#C3CCDA}
.web img{display:block;width:900px}
.ph{position:absolute;top:176px;width:176px;border-radius:26px;border:5px solid #1E293B;box-shadow:0 30px 60px -16px #000;display:block}</style>
<div id="c"><svg viewBox="0 0 1280 560">${stars}</svg>
<div class="b"><img src="${url('desktop/app/ui/brand/app-tile.svg')}" alt="">Cloudy</div>
<h1>Your files and photos, on <span>your own server</span></h1>
<p class="p">One container on your hardware, with apps that keep every device up to date within seconds.</p>
<div class="on"><span>Web</span><span>Android</span><span>iPhone</span><span>Mac</span><span>Windows</span><span>Linux</span></div>
<div class="web"><div class="bar"><i></i><i></i><i></i></div><img src="${url('screenshots/web/app/02-files.png')}" alt=""></div>
<img class="ph" style="left:880px" src="${url('Website/screenshots/android/phone/photos.png')}" alt="">
<img class="ph" style="left:1072px;top:206px" src="${url('Website/screenshots/ios/home.jpg')}" alt=""></div>`, 'header.png')

// Web app pages, cut to what they show. The screenshots are 1440 wide in CSS pixels; the sidebar takes the first 272.
// The share dialog is in the middle of the window, so its cut is narrower and has it in the middle too.
for (const [shot, file, top, height, width = 1160] of [['02-files', 'files', 76, 672], ['03-photos', 'photos', 76, 506],
  ['05-share', 'share', 226, 448, 894], ['06-admin', 'admin', 6, 586]]) {
  await draw(`<div id="c" style="width:${width}px;height:${height}px;overflow:hidden;border-radius:16px;position:relative;border:1px solid #CBD5E1"><img src="${url(`screenshots/web/app/${shot}.png`)}" style="position:absolute;width:1440px;left:-273px;top:-${top}px"></div>`, file + '.png')
}

// The phone apps: three screens in a row, a little less sharp so that the picture stays small.
const small = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1.1 })
await small.goto(url('Website/index.html'))
await draw(`<style>#c{display:flex;gap:40px;justify-content:center;width:880px;padding:4px}
#c img{width:260px;border-radius:26px;border:1px solid #CBD5E1;display:block}</style>
<div id="c"><img src="${url('Website/screenshots/android/phone/home.png')}"><img src="${url('Website/screenshots/ios/photos.jpg')}"><img src="${url('Website/screenshots/ios/share.jpg')}"></div>`, 'phones.png', small)

// The desktop app: its window, and in front of it the menu at the tray icon, as they stand on a desktop.
await draw(`<style>#c{position:relative;width:1160px;height:750px;zoom:.92}
img{position:absolute;display:block;border:1px solid #CBD5E1}
.w{left:0;top:0;width:1010px;border-radius:12px}
.m{right:0;bottom:0;width:348px;border-radius:12px;box-shadow:0 24px 60px -12px rgba(15,23,42,.45)}</style>
<div id="c"><img class="w" src="${url('Website/screenshots/desktop/desktop.png')}"><img class="m" src="${url('Website/screenshots/desktop/menu.png')}"></div>`, 'desktop.png', small)
await browser.close()
