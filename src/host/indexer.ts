// src/host/indexer.ts — Zero-dependency pure chunk indexer with CRLF-normalized SHA-256
import { createHash } from 'node:crypto'

export interface IndexedChunk {
  chunkFp: string
  startLine: number
  endLine: number
  text: string
}

export interface IndexedDocument {
  normalizedContent: string
  totalLines: number
  docSha256: string
  chunks: IndexedChunk[]
}

/** Normalize CRLF and stray CR to LF so hashes and line numbers match across OS/Git settings. */
export function normalizeLineEndings(raw: string): string {
  return raw.replace(/\r\n?/g, '\n')
}

/** Strip whitespace, punctuation, and symbols for quote matching & chunk fingerprinting, without allowing word edits. */
export function normalizeForMatch(raw: string): string {
  return raw.replace(/[\s\p{P}\p{S}]+/gu, '').toLowerCase()
}

/** Deterministic 4-hex fingerprint over match-normalized text. */
export function shortFp(text: string): string {
  return createHash('sha256').update(normalizeForMatch(text), 'utf8').digest('hex').slice(0, 4)
}

/** Canonical SHA-256 of LF-normalized document text (matches browser Web Crypto SHA-256). */
export function computeDocSha256(rawContent: string): string {
  return createHash('sha256').update(normalizeLineEndings(rawContent), 'utf8').digest('hex')
}

export function indexSourceDocument(
  rawContent: string,
  maxCharsPerChunk = 600
): IndexedDocument {
  const normalizedContent = normalizeLineEndings(rawContent)
  const docSha256 = createHash('sha256').update(normalizedContent, 'utf8').digest('hex')
  const lines = normalizedContent.split('\n')
  const chunks: IndexedChunk[] = []

  let bufLines: string[] = []
  let bufStartLine = 1
  let bufChars = 0

  const flush = (endLine: number) => {
    if (bufLines.length === 0) return
    const text = bufLines.join('\n').trim()
    if (text.length > 0) {
      chunks.push({
        chunkFp: shortFp(text),
        startLine: bufStartLine,
        endLine,
        text,
      })
    }
    bufLines = []
    bufChars = 0
  }

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1
    const line = lines[i] ?? ''
    if (line.trim().length === 0) {
      flush(lineNo - 1)
      continue
    }

    if (bufLines.length === 0) {
      bufStartLine = lineNo
    } else if (bufChars + line.length > maxCharsPerChunk) {
      flush(lineNo - 1)
      bufStartLine = lineNo
    }

    bufLines.push(line)
    bufChars += line.length + 1
  }

  flush(lines.length)

  return {
    normalizedContent,
    totalLines: lines.length,
    docSha256,
    chunks,
  }
}
