/* eslint-disable no-new-func, no-console, style/max-statements-per-line */ // throwaway gate: extracting the module IS `new Function`, printing IS the output
import { readFileSync } from 'node:fs'

const html = readFileSync('scratch/context-manager/context-manager-prototype.html', 'utf8')
const src = html.split('verbatim. =====')[1].split('// ===== END MODULE')[0]
const { createContext, createChatContext, windowView } = new Function(`${src}; return { createContext, createChatContext, windowView }`)()

// All prior checks run through the CHAT FACADE — their exact wording is the
// facade's language; the generic core is exercised raw at the bottom.
function chatCtx(caps = {}) {
  const c = createChatContext(createContext())
  if (Object.keys(caps).length)
    c.setCaps(caps)
  return c
}

// uncapped baseline
const a = chatCtx()
a.append('user', 'hi'); a.append('assistant', 'hello'); a.append('system', 'loc changed')
console.log('order preserved:', JSON.stringify(a.messages().map(m => m.role)))

// cap by count: oldest first, reason = message cap
const b = chatCtx({ maxMessages: 3 })
for (const [r, t] of [
  ['system', 'persona'],
  ['user', 'one'],
  ['assistant', 'two'],
  ['user', 'three'],
  ['user', 'four'],
]) {
  const res = b.append(r, t)
  console.log('append', r, '-> evicted:', res.evicted.map(e => e.role).join(',') || '(none)', '| reason:', res.reason, '| live:', b.messages().map(m => m.role).join(','))
}

// rejected append evicts nothing
const c = chatCtx({ maxMessages: 1 })
c.append('user', 'only')
try { c.append('tool', 'x') }
catch {}
console.log('after rejected append, live unchanged:', JSON.stringify(c.messages()))

// char cap, reason = character cap
const d = chatCtx({ maxChars: 10 })
d.append('user', '123456789')
console.log('char cap evicted:', JSON.stringify(d.append('user', 'abc').evicted.map(m => m.text)))

// setCaps trims live
const e = chatCtx()
e.append('user', 'aaaaaaaaaa'); e.append('user', 'bbbbbbbbbb')
console.log('setCaps evicted:', e.setCaps({ maxMessages: 1 }).evicted.length, 'live:', JSON.stringify(e.messages().map(m => m.text)))

// oversized push: survivor rule, reason = character cap
const f = chatCtx({ maxChars: 5 })
f.append('user', 'hi')
const resF = f.append('assistant', 'way too long to survive the cap')
console.log('oversized push: evicted', resF.evicted.length, 'reason:', resF.reason, 'live now', f.messages().map(m => m.role).join(','), '(survivor kept over cap)')

// cap 0 behaves like 1
const g = chatCtx({ maxMessages: 0 })
g.append('user', 'a'); g.append('user', 'b')
console.log('maxMessages 0 -> live:', g.messages().length, '(effect of 1)')

// invalid caps: refused atomically, prior caps kept
const h = chatCtx({ maxMessages: 3, maxChars: 100 })
h.append('user', 'keep')
for (const caps of [
  { maxMessages: -5 },
  { maxChars: 2.5 },
  { maxMessages: null },
  { maxChars: Number.NaN },
  { maxMessages: 2, maxChars: -1 },
]) {
  try { h.setCaps(caps); console.log('NOT REJECTED', JSON.stringify(caps)) }
  catch (err) { console.log('cap refused', JSON.stringify(caps), '::', err.message.slice(0, 46)) }
}
h.append('user', 'a'); h.append('user', 'b'); h.append('user', 'c')
console.log('cap still 3 (oldest evicted, not 1):', JSON.stringify(h.messages().map(m => m.text)))

// setCaps: omitted field = untouched
h.setCaps({ maxChars: 4 })
console.log('after {maxChars:4}, maxMessages kept 3:', JSON.stringify(h.messages().map(m => m.text)))

// exact fit at cap passes, and a no-eviction result carries no reason
const i = chatCtx({ maxMessages: 2, maxChars: 4 })
const resI = i.append('user', 'abcd')
console.log('exact fit evicted:', resI.evicted.length, 'reason:', resI.reason, JSON.stringify(i.messages().map(m => m.text)))

// relaxing caps never readmits
const j = chatCtx({ maxMessages: 1 })
j.append('user', 'old'); j.append('user', 'new')
j.setCaps({ maxMessages: 10 })
console.log('after relax, live:', JSON.stringify(j.messages().map(m => m.text)), '(old gone for good)')

// whitespace + duplicates verbatim; measure served, not re-derived
const k = chatCtx()
k.append('user', '   '); k.append('user', 'dup'); k.append('user', 'dup')
console.log('whitespace+dupes kept:', JSON.stringify(k.messages().map(m => m.text)))
console.log('charCount served:', k.charCount() === 3 + 3 + 3)

// asymmetric sweep at setCaps: whole excess, reason = message cap
const s = chatCtx()
for (let n = 1; n <= 5; n++) s.append('user', `m${n}`)
const resS = s.setCaps({ maxMessages: 2 })
console.log('sweep released m1,m2,m3 | reason:', resS.reason, '-> live:', JSON.stringify(s.messages().map(m => m.text)))

// char sweep: last fits 5, rest goes, reason = character cap
const u = chatCtx()
u.append('user', 'aaa'); u.append('user', 'bbb'); u.append('user', 'ccc')
console.log('char sweep released:', u.setCaps({ maxChars: 5 }).evicted.map(m => m.text).join(','), '-> live chars:', u.charCount())

// sweep at the append boundary: one oversized push clears several
const v = chatCtx({ maxChars: 10 })
v.append('user', 'aaa'); v.append('user', 'bbb')
const resV = v.append('user', 'y'.repeat(25))
console.log('append sweep released', resV.evicted.length, '| reason:', resV.reason, '-> live chars:', v.charCount())

// both caps broken at the same break: reason names both
const w = chatCtx({ maxMessages: 1, maxChars: 3 })
w.append('user', 'ab')
const resW = w.append('user', 'cd')
console.log('both caps at break -> reason:', resW.reason, '| evicted:', resW.evicted.length, '| live:', JSON.stringify(w.messages().map(m => m.text)))

// over-cap survivorship is observable BETWEEN boundaries and released at the
// NEXT one (AR10 consequence): the oversized entry, now oldest, dies there
const x = chatCtx({ maxChars: 10 })
x.append('user', 'short')
x.append('assistant', 'y'.repeat(25))
console.log('between boundaries: chars', x.charCount(), '> cap 10 (observable)')
const resX = x.append('user', 'back')
console.log('next boundary released', JSON.stringify(resX.evicted.map(m => m.role)), 'reason:', resX.reason, '-> live:', JSON.stringify(x.messages().map(m => m.text)))

// rest point: cap 10 settle 5 — the 11th push sweeps six away at once, then silence
const y = chatCtx({ maxMessages: 10, evictToMessages: 5 })
for (let n = 1; n <= 10; n++) y.append('user', `n${n}`)
const resY11 = y.append('user', 'n11')
const liveAfter11 = y.messages().length
const resY12 = y.append('user', 'n12')
console.log('cap 10 settle 5: #11 released', resY11.evicted.length, '-> live', liveAfter11, '| #12 released', resY12.evicted.length, '| reason:', resY11.reason)

// the survivor floor beats the rest point: rest 8 unreachable with 10-char entries
const z = chatCtx({ maxChars: 20, evictToChars: 8 })
z.append('user', 'a'.repeat(10)); z.append('user', 'a'.repeat(10))
const resZ = z.append('user', 'a'.repeat(10))
console.log('rest 8 unreachable: released', resZ.evicted.length, '-> live', z.messages().length, 'chars', z.charCount(), '(survivor sits above the rest point) | reason:', resZ.reason)

// character cap fires, the MESSAGE rest point sets the depth — cause and depth are independent
const q = chatCtx({ maxChars: 10, evictToMessages: 2 })
for (let n = 1; n <= 11; n++) q.append('user', 'a')
console.log('char fire, message rest sets depth: live', q.messages().length, '(11 one-char pushes, cap ∞ on messages)')

// rest/cap consistency: refused as pairs, against KEPT values too, state untouched
const p = chatCtx({ maxMessages: 10, evictToMessages: 5 })
for (const caps of [
  { maxMessages: 3 },
  { evictToMessages: 11 },
  { maxMessages: 2, evictToMessages: 4 },
]) {
  try { p.setCaps(caps); console.log('NOT REJECTED', JSON.stringify(caps)) }
  catch (err) { console.log('pair refused', JSON.stringify(caps), '::', err.message) }
}
try { chatCtx({ maxChars: 40, evictToChars: 60 }); console.log('NOT REJECTED at create') }
catch (err) { console.log('rest above cap refused at create ::', err.message) }
p.append('user', 'x1'); p.append('user', 'x2')
console.log('after refusals, p still cap 10 settle 5 — live:', p.messages().length)

// batch append: ONE boundary, one ruling — and atomic refusal
const gb = chatCtx({ maxMessages: 10, evictToMessages: 5 })
for (let n = 1; n <= 8; n++) gb.append('user', `b${n}`)
const resG = gb.append([
  { role: 'user', text: 'b9' },
  { role: 'user', text: 'b10' },
  { role: 'assistant', text: 'b11' },
  { role: 'user', text: 'b12' },
  { role: 'user', text: 'b13' },
  { role: 'user', text: 'b14' },
])
console.log('batch of 6 onto 8 (cap 10, rest 5): released', resG.evicted.length, 'in ONE ruling -> live', gb.messages().length)
const h2 = chatCtx({ maxMessages: 10, evictToMessages: 5 })
for (let n = 1; n <= 14; n++) h2.append('user', `c${n}`)
console.log('same 14 as SINGLES land at:', h2.messages().length, '(the boundary is information: 5 vs 8)')
try {
  gb.append([
    { role: 'user', text: 'fine' },
    { role: 'tool', text: 'poison' },
  ]); console.log('NOT REJECTED batch')
}
catch (err) { console.log('batch refused atomically ::', err.message.slice(0, 28), '| live unchanged:', gb.messages().length) }
try { gb.append([]) }
catch (err) { console.log('empty batch refused ::', err.message.slice(0, 40)) }

// window view: a helper over the list read — outside the contract (D5)
const v2 = chatCtx()
for (let n = 1; n <= 6; n++) v2.append('user', `v${n}`)
console.log('surface is exactly four methods:', JSON.stringify(Object.keys(v2)))
const win = windowView(v2.messages(), { maxMessages: 2 })
console.log('helper window 2 of 6:', JSON.stringify(win.map(m => m.text)), '| live still', v2.messages().length)
console.log('helper floor beats an unreachable window:', JSON.stringify(windowView(v2.messages(), { maxChars: 1 }).map(m => m.text)), '(last entry shown even though 2 > 1)')
console.log('helper omitted limits = uncapped:', windowView(v2.messages(), {}).length)
console.log('helper shrugs at what it does not take:', windowView(v2.messages(), { maxMessages: 2, evictToMessages: 7 }).length, '— no refusing: refusal is contract behavior')
console.log('empty context, empty window:', windowView([], { maxMessages: 3 }).length)

// ---- the generic core, raw: it sees hints and nothing else ----
const gc = createContext()
gc.append({ role: 'tool', text: 'telescope.focus = 1200' }, 24)
console.log('core accepts what the facade refuses:', JSON.stringify(gc.messages().map(en => [en.message.role, en.size])))
for (const bad of [Number.NaN, -3, '7', Infinity]) {
  try { gc.append('anything', bad); console.log('NOT REJECTED hint', String(bad)) }
  catch (err) { console.log('core refuses hint', String(bad), '::', err.message.slice(0, 44)) }
}
const gs = createContext({ maxSize: 10 })
gs.append('alpha', 4)
const rS = gs.append('a long opaque blob', 18)
console.log('core speaks size: released', rS.evicted.length, '| reason:', rS.reason, '| live sizes:', JSON.stringify(gs.messages().map(en => en.size)))
const gu = createContext()
gu.append({ a: 1 }, 0.5)
gu.append(42, 2.25)
console.log('fractional hints, arbitrary payloads — total:', gu.totalSize(), '| first payload intact:', JSON.stringify(gu.messages()[0].message))
