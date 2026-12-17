/* eslint-disable no-new-func, no-console */ // throwaway gate: extracting the module IS `new Function`, printing IS the output
import { readFileSync } from 'node:fs'

const html = readFileSync('scratch/context-manager/context-manager-prototype.html', 'utf8')
const open = html.lastIndexOf('<script>')
const script = html.slice(open + '<script>'.length, html.indexOf('</script>', open))

// 1 · every id the script looks up must exist in the markup
const declared = new Set([
  ...html.matchAll(/id="([^"]+)"/g),
].map(m => m[1]))
const referenced = new Set([
  ...script.matchAll(/\$\('([^']+)'\)/g),
].map(m => m[1]))
const missing = [...referenced].filter(id => !declared.has(id))
console.log('ids referenced but absent from markup:', missing.length ? missing : '(none)')

// 2 · run the whole script against a permissive fake DOM — catches ASI,
// TDZ, ordering, and reference crashes that the module-only tests miss
const registry = new Map()
function fakeEl() {
  return {
    className: '',
    textContent: '',
    innerHTML: '',
    value: '',
    style: {},
    disabled: false,
    scrollTop: 0,
    scrollHeight: 0,
    dataset: {},
    children: [],
    addEventListener() {},
    appendChild(c) { this.children.push(c) },
    append(...cs) { this.children.push(...cs) },
  }
}
const document = {
  getElementById(id) {
    if (!registry.has(id))
      registry.set(id, fakeEl())
    return registry.get(id)
  },
  createElement: fakeEl,
  querySelectorAll: () => [],
}
new Function('document', script)(document)
console.log('page script ran clean — boot render done;', registry.get('tabs').children.length, 'scenario tabs,', registry.get('scenario').children.length, 'scenario nodes')
