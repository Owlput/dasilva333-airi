/**
 * The fixture the end-to-end suites index and query.
 *
 * Three facts a paraphrase should find, one name only an exact keyword index
 * finds, and one raw chat turn so the persist path has something it must strip.
 */

export interface EmbeddingDocument {
  id: string
  kind: string
  source: string
  timestamp: string
  fact?: string
  embedding?: number[]
  tokens?: string[]
  tokenFreqs?: Record<string, number>
}

/** `Xenova/bge-small-en-v1.5` emits 384-dimensional sentence embeddings. */
export const EMBEDDING_DIMENSIONS = 384

export const FIXTURE_DOCUMENTS: EmbeddingDocument[] = [
  {
    id: 'kettle',
    kind: 'fact',
    source: 'chat',
    timestamp: '2026-11-20T09:00:00.000Z',
    fact: 'The kitchen kettle stopped heating, so it was replaced with a new one.',
  },
  {
    id: 'cat',
    kind: 'fact',
    source: 'chat',
    timestamp: '2026-11-21T09:00:00.000Z',
    fact: 'Mochi is the cat that sleeps on the windowsill every afternoon.',
  },
  {
    id: 'deadline',
    kind: 'fact',
    source: 'chat',
    timestamp: '2026-11-22T09:00:00.000Z',
    fact: 'The quarterly report is due at the end of the month.',
  },
  {
    id: 'turn-1',
    kind: 'raw_turn',
    source: 'chat',
    timestamp: '2026-11-23T09:00:00.000Z',
    fact: 'Good morning, how did you sleep?',
  },
]

export const QUERIES = {
  /** Shares no content word with the document it has to find. */
  paraphrase: 'did we have to buy a new one because the old one broke?',
  /** A proper noun, which embeddings blur and BM25 catches. */
  keyword: 'Mochi',
  /** Only this term's document is removed before the last case runs. */
  keywordRemoved: 'quarterly report',
} as const
