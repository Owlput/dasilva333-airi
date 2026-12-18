/**
 * Evidence captures for the browser lane: render REAL plugin state into the page DOM
 * and let Playwright photograph it. Nothing here asserts or fabricates — every cell is
 * filled from the caller's live data; the helper only owns the styling and the shot.
 *
 * Paths are relative to the browser worker's cwd, which lands them under
 * `packages/handover-e2e/src/artifacts/` (gitignored, same directory the live2d golden
 * shots live in).
 */

import { page } from 'vitest/browser'

export interface Section {
  heading: string
  columns: string[]
  rows: Array<Array<string | Badge>>
  note?: string
}

export interface Badge {
  text: string
  tone: 'good' | 'bad' | 'warn' | 'info' | 'muted'
}

const STYLES = `
  position: fixed; left: 0; top: 0; z-index: 99999;
  font-family: ui-sans-serif, system-ui, sans-serif; background: #f6f7f9; color: #15171a;
  padding: 20px 24px; width: 1060px; box-sizing: border-box;
  h1 { font-size: 17px; margin: 0 0 2px; letter-spacing: .2px; }
  .sub { font-size: 12px; color: #5c6470; margin-bottom: 14px; }
  section { background: #fff; border: 1px solid #dfe2e7; border-radius: 8px; padding: 12px 14px; margin-bottom: 12px; }
  section h2 { font-size: 13px; margin: 0 0 8px; color: #15171a; }
  table { border-collapse: collapse; width: 100%; font-size: 12px; }
  th { text-align: left; color: #5c6470; font-weight: 600; padding: 4px 8px; border-bottom: 1px solid #dfe2e7; }
  td { padding: 4px 8px; border-bottom: 1px solid #eef0f3; vertical-align: top; }
  tr:last-child td { border-bottom: none; }
  code { font-family: ui-monospace, monospace; font-size: 11px; }
  .badge { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; }
  .good { background: #e5f6e8; color: #1c7a34; }
  .bad { background: #fde8e8; color: #b42323; }
  .warn { background: #fdf1dc; color: #9a6207; }
  .info { background: #e7effd; color: #2a56b0; }
  .muted { background: #eceef1; color: #5c6470; }
  .note { font-size: 11px; color: #5c6470; margin-top: 8px; }
`

export async function captureState(suite: string, subtitle: string, sections: Section[]): Promise<void> {
  const slug = slugify(suite)
  const holder = document.createElement('div')
  holder.id = `capture-${slug}`
  holder.setAttribute('style', STYLES)
  const cell = (value: string | Badge) => typeof value === 'string'
    ? `<code>${escapeHtml(value)}</code>`
    : `<span class="badge ${value.tone}">${escapeHtml(value.text)}</span>`
  holder.innerHTML = `<h1>AIRI handover-e2e · ${escapeHtml(suite)}</h1><div class="sub">${escapeHtml(subtitle)}</div>${
    sections.map(section => `<section><h2>${escapeHtml(section.heading)}</h2><table><thead><tr>${
      section.columns.map(column => `<th>${escapeHtml(column)}</th>`).join('')
    }</tr></thead><tbody>${
      section.rows.map(row => `<tr>${row.map(cell).map(value => `<td>${value}</td>`).join('')}</tr>`).join('')
    }</tbody></table>${section.note
      ? `<div class="note">${escapeHtml(section.note)}</div>`
      : ''}</section>`).join('')}`
  document.body.append(holder)
  // Two frames: layout has to settle before the element box is photographable.
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  try {
    await page.screenshot({ element: holder, path: `artifacts/${slug}.png` })
  }
  finally {
    holder.remove()
  }
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
  })[char] as string)
}

function slugify(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}
