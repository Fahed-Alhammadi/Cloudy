// Takes the web app screenshots in screenshots/web/app/ from a throwaway server filled by ios/appstore/seed.py.
// Never point it at a real server: it signs in as the fictional demo user and opens dialogs.
//   CLOUDY_URL=http://127.0.0.1:18095 CLOUDY_PASSWORD=<sarah's> CLOUDY_ADMIN_PASSWORD=<admin's> node tests/screenshots/web.mjs
// Names behind the command take only those pictures (06-admin: take it when the server has run for some hours, or its graph is empty).
// Then: node tests/screenshots/readme.mjs (the README pictures are cut from these).
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
const { chromium } = createRequire(new URL('../web/', import.meta.url))('playwright')
const root = fileURLToPath(new URL('../../', import.meta.url))
const BASE = (process.env.CLOUDY_URL || '').replace(/\/$/, '')
const USER = process.env.CLOUDY_USER || 'sarah', PW = process.env.CLOUDY_PASSWORD, ADMIN_PW = process.env.CLOUDY_ADMIN_PASSWORD
if (!BASE || !PW || !ADMIN_PW) throw new Error('Set CLOUDY_URL, CLOUDY_PASSWORD and CLOUDY_ADMIN_PASSWORD (see the top of this file).')
const out = root + 'screenshots/web/app/'
const only = process.argv.slice(2) // names such as 06-admin: only these
mkdirSync(out, { recursive: true })

// The pages show the address they are opened at, so the pictures use an invented one that leads to the server.
const HOST = 'cloud.example.com'
const browser = await chromium.launch({ channel: 'chrome', args: [`--host-resolver-rules=MAP ${HOST} ${new URL(BASE).host}`] })
const shoot = async (scheme, all, user = USER, pw = PW) => {
  const steps = all.filter(([name]) => !only.length || only.includes(name))
  if (!steps.length) return
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: scheme,
    locale: 'en-US', timezoneId: 'Asia/Dubai' })
  const page = await ctx.newPage()
  await page.goto(`http://${HOST}/`)
  await page.fill('input[name=username]', user)
  await page.fill('input[name=password]', pw)
  await page.click('button[type=submit]')
  await page.waitForSelector('.home-view')
  for (const [name, go] of steps) {
    await go(page)
    await page.evaluate(() => document.fonts.ready)
    // A fresh server makes the thumbnails now, and the live connection never lets the network be idle: ask for the pictures.
    if (name === '03-photos') await page.waitForFunction(() => document.querySelectorAll('main img').length >= 15, null, { timeout: 30000 })
    // Every thumbnail on screen has arrived, then they fade in.
    await page.waitForFunction(() => [...document.querySelectorAll('main img')].every((i) => i.complete && i.naturalWidth > 0), null, { timeout: 20000 }).catch(() => {})
    await page.waitForTimeout(800)
    await page.screenshot({ path: out + name + '.png' })
    console.log('took', name)
  }
  await ctx.close()
}
const open = (path, sel) => async (page) => { await page.goto(`http://${HOST}${path}`); await page.waitForSelector(sel) }
await shoot('light', [
  ['01-home', open('/', '.home-view')],
  ['02-files', open('/files', '.file-row')],
  ['03-photos', open('/photos', '.photo, img')],
  ['04-shared', open('/shared-out', '.file-row')],
  ['05-share', async (page) => {
    await page.goto(`http://${HOST}/files`); await page.waitForSelector('.file-row')
    await page.locator('.file-row', { hasText: 'Travel' }).first().click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Share' }).click()
    await page.waitForSelector('dialog[open] .share-tabs')
  }],
])
await shoot('light', [['06-admin', open('/admin', '.admin-nav')]], 'admin', ADMIN_PW)
await shoot('dark', [['07-files-dark', open('/files', '.file-row')]])
await browser.close()
