// src/host/plugin-skills.ts — Zero-watcher packaged skill provider for `ctx.skills`
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'

const BUNDLED_SKILL_RANK = 600
const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export interface BundledSkillCandidate {
  name: string
  description: string
  invocation: { modelInvocable: boolean; userInvocable: boolean }
  provider: string
  source: 'bundled'
  rank: number
  resourceBase: { kind: 'directory'; path: string }
  locator: string
}

export interface BundledSkillDefinition extends Omit<BundledSkillCandidate, 'rank' | 'locator'> {
  content: string
}

interface SkillsServiceFace {
  registerProvider(factory: () => {
    name: string
    list: () => Promise<BundledSkillCandidate[]>
    get: (candidate: BundledSkillCandidate, options?: { signal?: AbortSignal }) => Promise<BundledSkillDefinition>
  }): (() => void) | void
}

export function parseBundledSkillMarkdown(raw: string, filePath = 'SKILL.md'): {
  meta: { name: string; description: string }
  content: string
} {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw)
  if (!match) {
    throw new Error(`plugin-skills: ${filePath} is missing YAML frontmatter`)
  }
  const metaRecord: Record<string, string> = {}
  for (const line of (match[1] ?? '').split(/\r?\n/)) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line)
    if (!kv) continue
    let val = (kv[2] ?? '').trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1)
    }
    if (kv[1]) metaRecord[kv[1]] = val
  }

  const name = metaRecord['name'] ?? ''
  const description = metaRecord['description'] ?? ''
  if (!name || !SKILL_NAME_RE.test(name)) {
    throw new Error(`plugin-skills: ${filePath} requires a kebab-case frontmatter name`)
  }
  if (!description) {
    throw new Error(`plugin-skills: ${filePath} requires a frontmatter description`)
  }

  return {
    meta: { name, description },
    content: raw.slice(match[0].length).trim(),
  }
}

export function resolvePackagedSkillsDir(): string | undefined {
  const candidates = [
    new URL('../skills', import.meta.url),    // Bundled runtime: lib/host.js -> skills/
    new URL('../../skills', import.meta.url), // Source/test runtime: src/host/plugin-skills.ts -> skills/
  ]
  for (const url of candidates) {
    const dir = fileURLToPath(url)
    if (existsSync(dir) && statSync(dir).isDirectory()) {
      return dir
    }
  }
  return undefined
}

export function discoverBundledSkills(skillsRoot: string, providerName = 'plugin-dsh-doc-atlas'): BundledSkillCandidate[] {
  if (!existsSync(skillsRoot)) return []
  const discovered: BundledSkillCandidate[] = []

  for (const entry of readdirSync(skillsRoot).sort()) {
    const skillDir = path.join(skillsRoot, entry)
    const skillFile = path.join(skillDir, 'SKILL.md')
    try {
      if (!statSync(skillDir).isDirectory() || !existsSync(skillFile)) continue
      const { meta } = parseBundledSkillMarkdown(readFileSync(skillFile, 'utf8'), skillFile)
      if (meta.name !== entry) continue
      discovered.push({
        name: meta.name,
        description: meta.description,
        invocation: { modelInvocable: true, userInvocable: true },
        provider: providerName,
        source: 'bundled',
        rank: BUNDLED_SKILL_RANK,
        resourceBase: { kind: 'directory', path: skillDir.split(path.sep).join('/') },
        locator: skillFile,
      })
    } catch {
      // Skip malformed skill files without crashing host startup
    }
  }

  return discovered
}

export function registerPackagedSkills(ctx: Context): number {
  const skillsDir = resolvePackagedSkillsDir()
  if (!skillsDir) return 0

  const providerName = 'plugin-dsh-doc-atlas'
  const candidates = discoverBundledSkills(skillsDir, providerName)
  if (candidates.length === 0) return 0

  const provider = {
    name: providerName,
    list: () => Promise.resolve(candidates),
    async get(candidate: BundledSkillCandidate, options?: { signal?: AbortSignal }): Promise<BundledSkillDefinition> {
      const raw = await readFile(candidate.locator, { encoding: 'utf8', signal: options?.signal })
      const { content } = parseBundledSkillMarkdown(raw, candidate.locator)
      return {
        name: candidate.name,
        description: candidate.description,
        invocation: candidate.invocation,
        provider: candidate.provider,
        source: candidate.source,
        resourceBase: candidate.resourceBase,
        content,
      }
    },
  }

  ctx.inject(['skills'], (scoped) => {
    const skillsSvc = (scoped as unknown as { skills?: SkillsServiceFace }).skills
    if (!skillsSvc || typeof skillsSvc.registerProvider !== 'function') return
    scoped.effect(() => {
      const dispose = skillsSvc.registerProvider(() => provider)
      return typeof dispose === 'function' ? dispose : () => {}
    })
  })

  return candidates.length
}
