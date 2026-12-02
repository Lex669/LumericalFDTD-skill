/**
 * DeepSeek Harness host half of the LumericalFDTD plugin.
 *
 * Registers one read-only skill provider on the harness-wide `ctx.skills`
 * registry. Sessions can load bundled skills with the `skill` tool or
 * `/skill-name`. The provider reads skill bodies on every load and refreshes
 * names and descriptions when DSH invalidates its catalog.
 */
import { readFile, readdir } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE_DIR = dirname(fileURLToPath(import.meta.url))
const DEFAULT_SKILLS_DIR = resolve(PACKAGE_DIR, '..', 'skills')
const PROVIDER_NAME = 'lumerical-fdtd'
const SOURCE = 'custom'
const RANK = 300
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export const name = 'lumerical-fdtd-skills'
export const inject = ['skills']

/**
 * Serve this repository's skills directory to the harness skill registry.
 * @param ctx - host plugin context carrying `ctx.skills`.
 * @param config - optional `{ skillsDir }`; a relative directory resolves against this package.
 */
export function apply(ctx, config = {}) {
  const skillsDir = resolveSkillsDir(config.skillsDir)
  const dispose = ctx.skills.registerProvider((control) => new RepositorySkillProvider(ctx, control, skillsDir))
  // The registry owns the entry; this effect guarantees that unloading the
  // bundle also releases the provider instead of leaving a stale registration.
  ctx.effect(function* () {
    yield () => { dispose() }
  }, 'lumerical-fdtd skill provider')
}

function resolveSkillsDir(configured) {
  if (typeof configured !== 'string' || configured.length === 0) return DEFAULT_SKILLS_DIR
  return isAbsolute(configured) ? resolve(configured) : resolve(PACKAGE_DIR, configured)
}

/** Read-only provider over `<skillsDir>/<name>/SKILL.md` and `<skillsDir>/<name>.md`. */
class RepositorySkillProvider {
  constructor(ctx, control, skillsDir) {
    this.ctx = ctx
    this.name = PROVIDER_NAME
    this.skillsDir = skillsDir
    this.disposed = false
    control.signal.addEventListener('abort', () => { this.disposed = true }, { once: true })
  }

  /** Discover every readable skill summary. */
  async list(options = {}) {
    const candidates = []
    let entries
    try {
      entries = await readdir(this.skillsDir, { withFileTypes: true })
    } catch (error) {
      this.ctx.logger.warn(`lumerical-fdtd skills: cannot read ${this.skillsDir}: ${errorMessage(error)}`)
      return { candidates, complete: false }
    }
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      if (this.disposed) break
      if (entry.name.startsWith('.')) continue
      const path = skillFileOf(this.skillsDir, entry)
      if (path === undefined) continue
      const parsed = await this.readSkill(path, options.signal)
      if (parsed === undefined) continue
      candidates.push({
        ...parsed.summary,
        provider: PROVIDER_NAME,
        source: SOURCE,
        rank: RANK,
        locator: { path, directory: dirname(path) },
        resourceBase: { kind: 'directory', path: dirname(path) },
      })
    }
    return { candidates, complete: true }
  }

  /** Load the current body for one previously discovered skill. */
  async get(candidate, options = {}) {
    const locator = candidate.locator
    const parsed = await this.readSkill(locator.path, options.signal)
    if (parsed === undefined) return undefined
    return {
      ...parsed.summary,
      provider: PROVIDER_NAME,
      source: SOURCE,
      resourceBase: { kind: 'directory', path: locator.directory },
      content: parsed.content,
    }
  }

  async readSkill(path, signal) {
    signal?.throwIfAborted()
    let raw
    try {
      raw = await readFile(path, 'utf8')
    } catch (error) {
      signal?.throwIfAborted()
      if (!isAbsentPathError(error)) {
        this.ctx.logger.warn(`lumerical-fdtd skills: cannot read ${path}: ${errorMessage(error)}`)
      }
      return undefined
    }
    signal?.throwIfAborted()
    const frontmatter = parseFrontmatter(raw)
    if (frontmatter === undefined) {
      this.ctx.logger.warn(`lumerical-fdtd skills: ${path} ignored, missing YAML frontmatter`)
      return undefined
    }
    const skillName = stringField(frontmatter.data, 'name')
    const description = stringField(frontmatter.data, 'description')
    if (skillName === undefined || description === undefined) {
      this.ctx.logger.warn(`lumerical-fdtd skills: ${path} ignored, frontmatter requires name and description`)
      return undefined
    }
    if (!SKILL_NAME.test(skillName)) {
      this.ctx.logger.warn(`lumerical-fdtd skills: ${path} ignored, invalid skill name "${skillName}"`)
      return undefined
    }
    let invocation
    try {
      invocation = parseInvocation(frontmatter.data)
    } catch (error) {
      this.ctx.logger.warn(`lumerical-fdtd skills: ${path} ignored, ${errorMessage(error)}`)
      return undefined
    }
    const whenToUse = stringField(frontmatter.data, 'whenToUse')
    return {
      summary: {
        name: skillName,
        description,
        ...whenToUse === undefined ? {} : { whenToUse },
        invocation,
        path,
      },
      content: frontmatter.body.trim(),
    }
  }
}

function skillFileOf(root, entry) {
  if (entry.isDirectory()) return join(root, entry.name, 'SKILL.md')
  if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) return join(root, entry.name)
  return undefined
}

function parseInvocation(data) {
  rejectLegacyInvocationKey(data, 'disableModelInvocation', 'disable-model-invocation')
  rejectLegacyInvocationKey(data, 'userInvocable', 'user-invocable')
  const disableModelInvocation = frontmatterBoolean(data, 'disable-model-invocation')
  const userInvocable = frontmatterBoolean(data, 'user-invocable')
  return {
    modelInvocable: disableModelInvocation !== true,
    userInvocable: userInvocable !== false,
  }
}

function rejectLegacyInvocationKey(data, legacy, canonical) {
  if (Object.hasOwn(data, legacy)) {
    throw new Error(`frontmatter field "${legacy}" is unsupported; use "${canonical}"`)
  }
}

function frontmatterBoolean(data, key) {
  if (!Object.hasOwn(data, key)) return undefined
  const value = data[key]
  if (typeof value === 'boolean') return value
  if (value === 1 || value === '1') return true
  if (value === 0 || value === '0') return false
  if (typeof value === 'string') {
    switch (value.trim().toLowerCase()) {
      case 'true':
      case 'yes':
      case 'on':
        return true
      case 'false':
      case 'no':
      case 'off':
        return false
    }
  }
  throw new TypeError(`frontmatter field "${key}" must be a boolean`)
}

/** Parse the leading `---` frontmatter block; only top-level scalars are meaningful here. */
function parseFrontmatter(raw) {
  const lines = raw.split(/\r?\n/)
  if (lines[0]?.trim() !== '---') return undefined
  let closing = -1
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index].trim() === '---') {
      closing = index
      break
    }
  }
  if (closing < 0) return undefined
  return {
    data: parseTopLevelScalars(lines.slice(1, closing)),
    body: lines.slice(closing + 1).join('\n'),
  }
}

function parseTopLevelScalars(lines) {
  const data = {}
  let index = 0
  while (index < lines.length) {
    const match = /^([A-Za-z0-9_-]+):[ \t]*(.*)$/.exec(lines[index])
    index += 1
    if (match === null) continue
    const [, key, rawValue] = match
    if (/^[|>][+-]?$/.test(rawValue.trim())) {
      const collected = []
      while (index < lines.length && (lines[index].trim() === '' || /^[ \t]/.test(lines[index]))) {
        collected.push(lines[index])
        index += 1
      }
      while (collected.length > 0 && collected.at(-1).trim() === '') collected.pop()
      const indents = collected.filter(line => line.trim() !== '').map(line => /^[ \t]*/.exec(line)[0].length)
      const indent = indents.length === 0 ? 0 : Math.min(...indents)
      const folded = rawValue.trim().startsWith('>')
      data[key] = collected.map(line => line.slice(indent)).join(folded ? ' ' : '\n')
      continue
    }
    data[key] = rawValue === '' ? '' : parseScalar(rawValue)
  }
  return data
}

function parseScalar(raw) {
  const value = raw.trim()
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    try {
      return JSON.parse(value)
    } catch {
      return value.slice(1, -1)
    }
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replaceAll("''", "'")
  }
  return value
}

function stringField(data, key) {
  const value = data[key]
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function isAbsentPathError(error) {
  return typeof error === 'object' && error !== null && 'code' in error
    && (error.code === 'ENOENT' || error.code === 'ENOTDIR')
}

function errorMessage(error) {
  return String(error)
}
