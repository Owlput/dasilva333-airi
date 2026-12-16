// One-shot smoke: the redesign-v27 web boot host, against the REAL running stage-web app.
// Chain proved: served platform (bundled driver records) -> model-drivers hook -> service ->
// loopback -> adapter -> live2d manager -> import through the real ModelImportPanel -> DURABLE
// rows after reload. Run: pnpm -F @proj-airi/handover-e2e exec node ../../scratch/web-host-smoke.mjs
/* eslint-disable antfu/no-top-level-await -- one-shot linear smoke driver, repo precedent: packages/model-driver-mediapipe/tasks/prepare-tasks.ts */
/* eslint-disable no-console -- CLI result output by design, repo precedent: scripts/audit-provider-agnostic.mjs */
/* eslint-disable unicorn/prefer-dom-node-text-content -- innerText() here is the playwright Locator API, not a DOM node property */
import process from 'node:process'

import { chromium } from 'playwright'

const base = 'http://localhost:5173'
const zip = 'C:\\Users\\DrHuang\\Documents\\GitHubProjects\\Owlput\\dasilva333-airi\\packages\\stage-ui\\src\\assets\\live2d\\models\\hiyori_free_zh.zip'

const messages = []
const browser = await chromium.launch()
const page = await browser.newPage({
  viewport: { width: 1440, height: 900 },
})
page.on('console', m => messages.push(`${m.type()}: ${m.text()}`))
page.on('pageerror', e => messages.push(`pageerror: ${e.message}`))
const seen = sub => messages.some(m => m.includes(sub))
async function waitFor(sub, ms = 45_000) {
  const t0 = Date.now()
  while (!seen(sub)) {
    if (Date.now() - t0 > ms)
      throw new Error(`timeout waiting for console: ${sub}`)
    await new Promise(r => setTimeout(r, 250))
  }
}

async function step(name, fn) {
  try {
    await fn()
    console.log(`PASS ${name}`)
  }
  catch (err) {
    console.log(`FAIL ${name}: ${err.message}`)
    process.exitCode = 1
  }
}

// A fresh profile opens the first-run wizard (fixed inset-0 z-[9999]); for this smoke it is a
// pointer-event blocker, not a subject — remove it after every navigation.
function dismissOverlay() {
  return page.evaluate(() => {
    document.querySelectorAll('div.fixed.inset-0').forEach(el => el.remove())
  })
}

await page.goto(base, { waitUntil: 'domcontentloaded' })
await dismissOverlay()

await step('boot host starts (service + adapter + reconcile)', async () => {
  await waitFor('web boot host started')
  if (!seen('drivers: 4') && !seen('"drivers":4'))
    throw new Error(`boot marker found but driver count missing: ${messages.filter(m => m.includes('boot host')).join(' | ')}`)
})

await step('no page errors during boot', async () => {
  const errs = messages.filter(m => m.startsWith('pageerror:'))
  if (errs.length > 0)
    throw new Error(errs.join(' | '))
})

await step('policy store carries the driver records', async () => {
  const known = await page.evaluate(() => {
    const raw = localStorage.getItem('airi:plugins:v1')
    return raw
      ? JSON.parse(raw).known
      : []
  })
  const ids = [
    'ai.moeru.airi.live2d',
    'ai.moeru.airi.vrm',
    'ai.moeru.airi.mmd',
    'ai.moeru.airi.spine',
  ]
  const missing = ids.filter(id => !known.some(k => String(k).includes(id) || k === id))
  if (missing.length > 0)
    throw new Error(`known set missing ${missing.join(',')}: got ${JSON.stringify(known).slice(0, 300)}`)
})

// The page prints its host dialogue into the `<pre>` log pane, not the console — assert on DOM.
const logPane = page.locator('pre').first()
async function logHas(text, ms = 60_000) {
  const t0 = Date.now()
  while (!(await logPane.innerText().catch(() => '')).includes(text)) {
    if (Date.now() - t0 > ms)
      throw new Error(`log pane never showed "${text}": ${(await logPane.innerText().catch(() => '(no pane)')).slice(0, 400)}`)
    await new Promise(r => setTimeout(r, 400))
  }
}

await step('live2d devtools page rides the boot host', async () => {
  await page.goto(`${base}/devtools/live2d`, { waitUntil: 'domcontentloaded' })
  await dismissOverlay()
  await page.waitForSelector('text=boot host · durable driver store', { timeout: 30_000 })
  await logHas('rows:')
  const pane = await logPane.innerText()
  if (pane.includes('ensureEntry failed'))
    throw new Error(pane.split('\n').filter(l => l.includes('failed')).join(' | '))
})

await step('import Hiyori through the real panel', async () => {
  await page.setInputFiles('#model-import-file', zip)
  const box = page.locator('input[type=checkbox]').first()
  await box.waitFor({ timeout: 60_000 })
  await box.check({ force: true })
  await dismissOverlay()
  // The first-run wizard re-renders; its click interception is cosmetic for this test.
  await page.locator('button:has-text("Import 1")').click({ force: true })
  await logHas('rows: 1')
})

await step('mount reaches model-loaded on the live app', async () => {
  await page.waitForSelector('text=mount: model-loaded', { timeout: 60_000 })
})

await page.screenshot({ path: 'C:\\Users\\DrHuang\\Documents\\GitHubProjects\\Owlput\\dasilva333-airi\\scratch\\web-host-smoke.png', fullPage: false })

await step('rows survive a reload (durable IndexedDB port)', async () => {
  await page.reload({ waitUntil: 'domcontentloaded' })
  await dismissOverlay()
  await page.waitForSelector('text=boot host · durable driver store', { timeout: 30_000 })
  await logHas('rows: 1', 60_000)
})

console.log('---- relevant console ----')
console.log(messages.filter(m => m.includes('model-drivers') || m.includes('[plugins]') || m.startsWith('pageerror')).slice(0, 40).join('\n'))

await browser.close()
