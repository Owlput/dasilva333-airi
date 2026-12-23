import process from 'node:process'

// Parses a rollup-plugin-visualizer stats.html (embedded `const data = {...}`)
// and prints per-chunk module attribution. Usage:
//   node scripts/parse-visualizer-stats.mjs <stats.html> [--chunk <substr>] [--top 20]
import { readFileSync } from 'node:fs'

const file = process.argv[2]
if (!file) {
  console.error('usage: node parse-visualizer-stats.mjs <stats.html> [--chunk <substr>] [--top N]')
  process.exit(1)
}
const html = readFileSync(file, 'utf8')
const marker = 'const data = '
const start = html.indexOf(marker)
if (start < 0) {
  console.error('no embedded data found')
  process.exit(1)
}
// brace-match to the end of the JSON object
let depth = 0
let i = start + marker.length
let inStr = false
let esc = false
for (; i < html.length; i++) {
  const ch = html[i]
  if (esc) {
    esc = false
  }
  else if (ch === '\\') {
    esc = true
  }
  else if (ch === '"') {
    inStr = !inStr
  }
  else if (!inStr && ch === '{') {
    depth++
  }
  else if (!inStr && ch === '}') {
    depth--
    if (depth === 0) {
      i++
      break
    }
  }
}
const data = JSON.parse(html.slice(start + marker.length, i))

const chunkArg = process.argv.find((a, ix) => process.argv[ix - 1] === '--chunk')
const topN = Number(process.argv.find((a, ix) => process.argv[ix - 1] === '--top') ?? 20)

function pkgOf(name) {
  const parts = name.split(/node_modules[/\\]/)
  if (parts.length > 1) {
    const rest = parts[parts.length - 1]
    return rest.startsWith('@')
      ? rest.split(/[\\/]/).slice(0, 2).join('/')
      : rest.split(/[\\/]/)[0]
  }
  const ws = name.match(/[/\\](packages|plugins|apps|internal)[/\\]([^/\\]+)/)
  return ws
    ? `${ws[1]}/${ws[2]}`
    : name
}

// v2 format: nodeParts[uid] = {renderedLength, gzipLength, brotliLength, metaUid};
// nodeMetas[metaUid] = {id, moduleParts: {chunkName: partUid}}.
const parts = data.nodeParts ?? {}
const metas = data.nodeMetas ?? {}
const chunkAgg = new Map()
for (const [uid, part] of Object.entries(parts)) {
  const meta = metas[part.metaUid]
  if (!meta)
    continue
  const pkg = pkgOf(meta.id)
  for (const chunk of Object.keys(meta.moduleParts ?? {})) {
    if (meta.moduleParts[chunk] !== uid)
      continue
    const c = chunkAgg.get(chunk) ?? {
      raw: 0,
      gz: 0,
      perPkg: new Map(),
    }
    const e = c.perPkg.get(pkg) ?? [0, 0]
    e[0] += part.renderedLength
    e[1] += part.gzipLength
    c.perPkg.set(pkg, e)
    c.raw += part.renderedLength
    c.gz += part.gzipLength
    chunkAgg.set(chunk, c)
  }
}
const chunks = []
for (const [name, c] of chunkAgg) {
  chunks.push({
    name,
    raw: c.raw,
    gz: c.gz,
    perPkg: c.perPkg,
  })
}

chunks.sort((a, b) => b.gz - a.gz)
let shown = chunks
if (chunkArg)
  shown = chunks.filter(c => c.name.includes(chunkArg))

for (const c of shown.slice(0, chunkArg ? 5 : 12)) {
  console.info(`\n${c.name}  raw ${(c.raw / 1024).toFixed(0)} KB  gzip ${(c.gz / 1024).toFixed(0)} KB`)
  const rows = [
    ...c.perPkg.entries(),
  ].sort((a, b) => b[1][1] - a[1][1]).slice(0, chunkArg ? topN : 10)
  for (const [pkg, [r, g]] of rows)
    console.info(`  ${(r / 1024).toFixed(0).padStart(7)} KB raw | ${(g / 1024).toFixed(0).padStart(6)} KB gz  ${pkg}`)
}
