/* eslint-disable no-new-func, no-console */ // throwaway gate: extracting the module IS `new Function`, printing IS the output
import { readFileSync } from 'node:fs'

const html = readFileSync('scratch/context-manager/context-manager-prototype.html', 'utf8')
const src = html.split('verbatim. =====')[1].split('// ===== END MODULE')[0]
const { createBus, createBuffer, createCaps } = new Function(`${src}; return { createBus, createBuffer, createCaps }`)()

// Re-wire the composite's plumbing by hand, but through a bus that loses
// exactly one announcement: the 3rd messages-added never reaches anyone.
const bus = createBus()
const emit = bus.emit
let adds = 0
bus.emit = (type, payload) => {
  if (type === 'messages-added' && ++adds === 3)
    return // the loss: one boundary unheard
  emit(type, payload)
}
const caps = createCaps(bus, { maxMessages: 3 })
const buffer = createBuffer(bus)

for (const t of ['m1', 'm2', 'm3', 'm4', 'm5']) {
  buffer.push([
    { message: t, size: t.length },
  ])
}

console.log('buffer truth:      ', JSON.stringify(buffer.all().map(e => e.message)))
console.log('sizeTotal served:  ', caps.sizeTotal(), '| actual size sum:', buffer.all().reduce((n, e) => n + e.size, 0))
console.log('caps believes it is compliant: 3 ≤ 3 — while the real list is', buffer.all().length, '≥ cap+1:', buffer.all().length > 3)

// keep operating: does it self-heal?
buffer.push([
  { message: 'm6', size: 2 },
])
console.log('after m6: buffer:', JSON.stringify(buffer.all().map(e => e.message)))
console.log('verdict: the mirror never re-syncs — over-cap forever, confidently.')
