import process from 'node:process'

// Analyzes vite SOURCE_MAP=true output: attributes each chunk's bytes to its
// source modules (via the mappings stream, not content-size guessing), then
// aggregates by npm package / workspace package.
// Usage: node scripts/analyze-bundle-maps.mjs <dist-dir> [--top 25] [--chunk <name-filter>]
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const distDir = process.argv[2] ?? 'apps/stage-web/dist'
const topN = Number(process.argv.find((a, i) => process.argv[i - 1] === '--top') ?? 25)
const chunkFilter = process.argv.find((a, i) => process.argv[i - 1] === '--chunk')
const drill = process.argv.find((a, i) => process.argv[i - 1] === '--drill')

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const B64V = new Int8Array(128).fill(-1)
for (let i = 0; i < B64.length; i++)
  B64V[B64.charCodeAt(i)] = i

function decodeVlqSegment(str) {
  const out = []
  let shift = 0
  let value = 0
  for (let i = 0; i < str.length; i++) {
    const digit = B64V[str.charCodeAt(i)]
    if (digit < 0)
      continue
    value += (digit & 31) << shift
    if (digit & 32) {
      shift += 5
    }
    else {
      const negate = value & 1
      value >>= 1
      out.push(negate
        ? -value
        : value)
      shift = 0
      value = 0
    }
  }
  return out
}

function walkAssets(dir) {
  const files = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory())
      files.push(...walkAssets(p))
    else if (e.name.endsWith('.js') || e.name.endsWith('.css'))
      files.push(p)
  }
  return files
}

function classifySource(src) {
  // Take the LAST node_modules segment: pnpm store paths nest
  // .pnpm/<peer>/node_modules/<pkg> — the first match is the peer's directory.
  const parts = src.split(/node_modules[/\\]/)
  if (parts.length > 1) {
    const rest = parts[parts.length - 1]
    const name = rest.startsWith('@')
      ? rest.split(/[\\/]/).slice(0, 2).join('/')
      : rest.split(/[\\/]/)[0]
    return { kind: 'npm', name }
  }
  const ws = src.match(/[/\\](packages|plugins|apps|internal)[/\\]([^/\\]+)/)
  if (ws)
    return { kind: ws[1], name: `${ws[1]}/${ws[2]}` }
  return {
    kind: 'other',
    name: src.split(/[\\/]/).slice(-2).join('/'),
  }
}

function analyzeChunk(chunkPath) {
  const mapPath = `${chunkPath}.map`
  if (!existsSync(mapPath))
    return null
  const chunkText = readFileSync(chunkPath, 'utf8')
  const map = JSON.parse(readFileSync(mapPath, 'utf8'))
  const lines = chunkText.split('\n')
  const mapLines = (map.mappings ?? '').split(';')
  const perSource = new Map()
  // VLQ deltas are cumulative across the WHOLE mappings stream, not per line:
  // only the generated column resets each line.
  let srcIdx = 0
  for (let li = 0; li < mapLines.length; li++) {
    const segs = mapLines[li]
    if (!segs)
      continue
    let genCol = 0
    const parsed = []
    for (const seg of segs.split(',')) {
      const v = decodeVlqSegment(seg)
      genCol += v[0]
      if (v.length < 4)
        continue
      srcIdx += v[1]
      parsed.push(genCol)
    }
    const lineLen = (lines[li] ?? '').length
    for (let i = 0; i < parsed.length; i++) {
      const start = parsed[i]
      const end = i + 1 < parsed.length
        ? parsed[i + 1]
        : lineLen
      const span = Math.max(0, end - start)
      const src = map.sources[srcIdx] ?? 'unknown'
      perSource.set(src, (perSource.get(src) ?? 0) + span)
    }
  }
  return {
    chunk: relative(distDir, chunkPath),
    chunkBytes: statSync(chunkPath).size,
    perSource,
  }
}

const assetsDir = join(distDir, 'assets')
let chunks = walkAssets(assetsDir).map(analyzeChunk).filter(Boolean)
if (chunkFilter)
  chunks = chunks.filter(c => c.chunk.includes(chunkFilter))

if (chunks.length === 0) {
  console.info('no chunks with .map files found — was SOURCE_MAP=true used?')
  process.exit(1)
}

const agg = new Map()
let mappedTotal = 0
for (const c of chunks) {
  for (const [src, bytes] of c.perSource) {
    const k = classifySource(src)
    const key = `${k.kind}::${k.name}`
    agg.set(key, (agg.get(key) ?? 0) + bytes)
    mappedTotal += bytes
  }
}

console.info(`chunks analyzed: ${chunks.length}, mapped bytes total: ${(mappedTotal / 1024 / 1024).toFixed(2)} MB`)
console.info(`\nTop ${topN} contributors across analyzed chunks:`)
const sorted = [
  ...agg.entries(),
].sort((a, b) => b[1] - a[1])
for (const [key, bytes] of sorted.slice(0, topN))
  console.info(`  ${(bytes / 1024).toFixed(0).padStart(8)} KB  ${key}`)

console.info('\nPer-chunk top 8:')
for (const c of chunks.sort((a, b) => b.chunkBytes - a.chunkBytes).slice(0, 6)) {
  const inner = [
    ...c.perSource.entries(),
  ].sort((a, b) => b[1] - a[1])
  const byPkg = new Map()
  for (const [src, bytes] of inner) {
    const k = classifySource(src)
    const key = `${k.kind}::${k.name}`
    byPkg.set(key, (byPkg.get(key) ?? 0) + bytes)
  }
  console.info(`\n  ${c.chunk} (${(c.chunkBytes / 1024).toFixed(0)} KB)`)
  for (const [key, bytes] of [
    ...byPkg.entries(),
  ].sort((a, b) => b[1] - a[1]).slice(0, 8))
    console.info(`    ${(bytes / 1024).toFixed(0).padStart(7)} KB  ${key}`)
}

if (drill) {
  console.info(`\nDrill: files under "${drill}" per chunk`)
  const files = new Map()
  for (const c of chunks) {
    for (const [src, bytes] of c.perSource) {
      if (!src.includes(drill))
        continue
      const rel = src.slice(src.indexOf(drill))
      files.set(rel, (files.get(rel) ?? 0) + bytes)
    }
  }
  for (const [rel, bytes] of [
    ...files.entries(),
  ].sort((a, b) => b[1] - a[1]).slice(0, 30))
    console.info(`  ${(bytes / 1024).toFixed(0).padStart(7)} KB  ${rel}`)
}
