// Screenshots of the built demo in headless Chromium over CDP (gjetr-live's apps/ui/cdp.mjs), plus a
// short keyboard walk: what Tab lands on. Needs `npm run preview` running on :5310.
import { mkdirSync, writeFileSync } from 'node:fs'
import { openChromium, sleep } from '../../../apps/ui/cdp.mjs'
const base = process.env.DEMO_URL ?? 'http://127.0.0.1:5310/'
mkdirSync('shots', { recursive: true })
const shots = [
  ['phone-this-natt-waiting', 412, 915, 'data=this&theme=natt'],
  ['phone-this-natt', 412, 915, 'data=this&theme=natt&waiting=0&queue=0'],
  ['phone-long-natt', 412, 915, 'data=long&theme=natt&waiting=0', 'mid'],
  ['phone-this-nova', 412, 915, 'data=this&theme=nova&waiting=0', 'open'],
  ['phone-long-ledger', 412, 915, 'data=long&theme=ledger&waiting=0&queue=0', 'open'],
  ['desktop-this-natt', 1280, 900, 'data=this&theme=natt'],
  ['desktop-long-nova', 1280, 900, 'data=long&theme=nova&waiting=0', 'open'],
]
const report = []
for (const [name, width, height, q, action] of shots) {
  const b = await openChromium({ width, height })
  await b.page('Page.navigate', { url: `${base}?${q}` })
  for (let i = 0; i < 100; i++) { if (await b.evaluate(`document.querySelectorAll('[data-slot=message]').length > 2`)) break; await sleep(100) }
  await sleep(600)
  if (action === 'mid') await b.evaluate(`(() => { const v = document.querySelector('[data-slot=message-scroller-viewport]'); v.scrollTop = v.scrollHeight * 0.45 })()`)
  if (action === 'open') await b.evaluate(`(() => { const t = [...document.querySelectorAll('[data-slot=trace-collapsible-trigger]')].slice(-6); t.forEach((e) => e.click()); t.at(-1)?.scrollIntoView({ block: 'center' }) })()`)
  await sleep(500)
  const { data } = await b.page('Page.captureScreenshot', { format: 'png' })
  writeFileSync(`shots/${name}.png`, Buffer.from(data, 'base64'))
  const stats = await b.evaluate(`({ nodes: document.querySelectorAll('*').length, messages: document.querySelectorAll('[data-slot=message]').length })`)
  report.push({ name, ...stats, errors: b.errors() })
  if (name === 'phone-this-natt-waiting') {
    const walk = []
    for (let i = 0; i < 14; i++) {
      await b.page('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
      await b.page('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
      walk.push(await b.evaluate(`(() => { const e = document.activeElement; return [e.tagName.toLowerCase(), e.getAttribute('role'), e.getAttribute('aria-label') ?? e.textContent.trim().slice(0, 40), e.matches(':focus-visible') ? 'ring' : 'no-ring'].filter(Boolean).join(' | ') })()`))
    }
    report.push({ tabWalk: walk })
  }
  await b.close()
  console.log(`shots/${name}.png`)
}
writeFileSync('shots/report.json', JSON.stringify(report, null, 2))
