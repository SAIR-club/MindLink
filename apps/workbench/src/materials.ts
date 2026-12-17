import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, rmSync } from 'node:fs'
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import MiniSearch, { type Options } from 'minisearch'
import type { SceneLog, SceneWrites } from '@episteme/application'
import { chunkText, headingPaths, proseOf, type Chunk, type PageSpan } from './chunk.js'
import type { MaterialKind, NoteLink, ParsedMaterial } from './parse.js'
import { replaceFile } from './replace-file.js'
import { asksFor, pageKind, sectionKind, type SectionKind } from './sections.js'
import { counterparts, glossaryWords, sharedWords, TERM_PREFIX } from './terms.js'
import { isGeneric, tokenize } from './tokens.js'

/**
 * The material of each person's spaces, kept in the graph's own file.
 *
 * Material is never understanding: nothing here reaches the graph. Removing a material removes its text from the
 * database, so what a person deleted is gone. Citations an earlier answer made keep their own quotes.
 */

export interface Material {
  readonly id: string
  readonly owner: string
  readonly space: string
  /** The name a person reads: the file's own title, or one they gave it. */
  readonly title: string
  /**
   * The file it was read from (`lecture02.pdf`, `第3章/注意力.md`): a note's links and a lecture's number go by it. A
   * material kept before titles were read has none; its title is its file name.
   */
  readonly fileName?: string
  /** Set once the person gave it a title of their own, which a new version of its file then keeps. */
  readonly named?: true
  readonly kind: MaterialKind
  readonly text: string
  readonly pages?: readonly PageSpan[]
  /** A note's wikilinks over its text; a material kept before links were read has none. */
  readonly links?: readonly NoteLink[]
  readonly digest: string
  /** 1, then one more each time its content is replaced. */
  readonly version: number
  readonly addedAt: number
}

/** The file a material was read from; one kept before titles were read is titled by it. */
export function fileNameOf(material: Pick<Material, 'title' | 'fileName'>): string {
  return material.fileName ?? material.title
}

/** What may follow a material's name after `@`: the end, a space or punctuation, never more of a longer name. */
const MENTION_END = /^$|^[\s，。！？、（）"“”,.!?;:；：()]/u

/** What a list shows: everything but the text. */
export type MaterialSummary = Omit<Material, 'text' | 'pages' | 'links' | 'owner'> & {
  readonly characters: number
  readonly chunks: number
}

export interface SearchHit {
  readonly material: Material
  readonly chunk: Chunk
  readonly score: number
  /** How much of the query this passage contains, from 0 to 1. */
  readonly coverage: number
}

const SCHEMA_VERSION = 1
/** Passages one material gives an answer when the space has several; a space of one or two files gives more. */
const MAX_HITS_PER_MATERIAL = 3
/**
 * A passage at least this long takes one of a material's places in the answer; a shorter one, such as one slide of a
 * deck, takes its share of one, so a deck cut page by page keeps as much text in the answer as a book cut into full
 * passages.
 */
const FULL_PASSAGE = 400
/** The share of a space's passages a word may appear in and still be rare enough to carry a question alone. */
const RARE_SHARE = 0.15
/**
 * The Chinese spelling of an English term of the question weighs more than the question's own words. In a course
 * written in Chinese the English words of a term meet mostly code and labels (`sec_bptt`, `use_bias`), while its
 * Chinese spelling is where the prose explains it. On 30 English questions over eight chapters of a Chinese
 * textbook, 1.25 to 2 answered 26 and 0.5 or 1 answered 24 or 25; Chinese questions scored the same throughout.
 */
const COUNTERPART_WEIGHT = 1.5
/**
 * The Chinese spelling of a shorter term inside an English term of the question (`偏差` for the `bias` of
 * `bias correction`) weighs half as much as the whole term's, as it says only part of what the question asks. Without
 * it the Adam chapter's `初始偏差` stayed out of the six for `why does Adam need bias correction`; at 0.75 to 1.5 it
 * came in, and no question on eight chapters of a Chinese textbook (as eight files, one and two) lost its passage.
 */
const PART_WEIGHT = 0.75
/**
 * A material counts as one the question matched, and so keeps a place in the answer, when its best passage scores at
 * least this share of the best passage's. A material that matched only a generic word or a name in code (`need`,
 * `bias` in `use_bias`) took a place from the one the question is about: over eight chapters every chapter matched
 * `why does Adam need bias correction`, leaving the Adam chapter three passages and its explanation fourth. At 0.1 to
 * 0.2 no question lost its passage; at 0.3 one did.
 */
const MATCHED_SHARE = 0.2
/**
 * A generic word of the question (`use`, `values`, `问题`; see `isGeneric`) weighs half as much as the rest. In a
 * Chinese course an English one is rare, written only in code, so it would otherwise count as a telling word.
 */
const GENERIC_WEIGHT = 0.5
/** The share of its score a passage keeps for a question in prose when it holds the question's words only in code. */
const CODE_PENALTY = 0.5
/**
 * The share of its score a passage keeps when it lies in a chapter's exercises, summary or references, unless the
 * question asks for that section. Exercises and summaries write a chapter's terms densely, yet an exercise asks
 * rather than explains: on eight chapters of a Chinese textbook `Adam 偏差校正` found the exercises first. Over those
 * chapters (as eight files, one and two) and their slides, exercises came first for 11 questions and summaries for
 * 18; summaries sometimes hold the answer, exercises only where joined chapters put the next one's opening under the
 * last one's exercises. With these weights exercises come first for none and summaries for 11, and no set lost a
 * question answered with the right passage. Exercises at 0.6 or below lost one such joined passage; summaries at 0.8
 * raised MRR on the slides from 0.60 to 0.65. No set had a reference list.
 */
const SECTION_WEIGHT: Readonly<Record<SectionKind, number>> = {
  exercises: 0.7,
  summary: 0.8,
  references: 0.3,
  outline: 0.3,
}
/** How many times the asked-for number of passages are weighed for code and section before the rest. */
const RERANKED = 8
/**
 * Passages the store indexes ahead of any search, across all spaces it holds an index for. A passage costs about
 * 7 KB of memory once indexed, so this is some 200 MB; a space that would go past it is left for its first search.
 */
const WARM_PASSAGES = 30_000
/** How long one turn of background indexing holds the event loop before letting requests in. */
const WARM_SLICE_MS = 4
/**
 * How long a space's index goes unchanged before it is kept on disk. A folder arrives as hundreds of uploads in a row;
 * the index is written once they stop, not after each.
 */
const KEEP_AFTER_MS = 2_000

/**
 * What a kept index was made by: the code that cuts and tokenizes passages, the index library, and the Unicode data
 * the segmenter reads. A kept index made by anything else is not used. `undefined` when these cannot be read, and
 * then no index is kept.
 */
const madeBy: () => string | undefined = (() => {
  let made: string | undefined | null = null
  return () => {
    if (made === null) {
      try {
        const hash = createHash('sha256').update(
          `${process.versions.icu ?? ''} ${process.versions.unicode ?? ''}\n`,
        )
        const files = ['materials.js', 'chunk.js', 'terms.js', 'tokens.js'].map((name) =>
          fileURLToPath(new URL(`./${name}`, import.meta.url)),
        )
        for (const file of [...files, createRequire(import.meta.url).resolve('minisearch')]) {
          hash.update(readFileSync(file))
        }
        made = hash.digest('hex')
      } catch {
        made = undefined
      }
    }
    return made
  }
})()

const INDEX_OPTIONS: Options<IndexedChunk> = {
  fields: ['text', 'title', 'terms'],
  storeFields: ['material', 'chunk'],
  // `terms` holds the glossary terms a passage writes in Chinese, kept apart so they do not make `text` longer.
  tokenize: (text, field) => (field === 'terms' ? glossaryWords(text) : tokenize(text)),
  searchOptions: { tokenize, fields: ['text', 'title'] },
  // `tokenize` has already lowercased and normalized.
  processTerm: (term) => term,
}

function digestOf(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

interface IndexedChunk {
  readonly id: string
  readonly text: string
  readonly terms: string
  readonly title: string
  readonly material: string
  readonly chunk: number
}

/** An index being filled a few passages at a time, from the materials its space held when it began. */
interface Build {
  readonly owner: string
  readonly space: string
  readonly index: MiniSearch<IndexedChunk>
  /** In the order they were kept; one kept while the build runs joins the end, as a fresh build would add it. */
  readonly materials: Material[]
  next: number
  documents: readonly IndexedChunk[]
  added: number
}

export interface WarmOptions {
  /** See `WARM_PASSAGES`. */
  readonly passages?: number
  /** See `WARM_SLICE_MS`. */
  readonly sliceMs?: number
}

export interface StoreOptions extends WarmOptions {
  /**
   * A folder to keep each space's index in between starts, so a large space is read back rather than indexed again.
   * Without it indexes live only in memory.
   */
  readonly indexes?: string
  /** See `KEEP_AFTER_MS`. */
  readonly keepAfterMs?: number
}

/** What a kept index was made from: each material as `[id, version, digest, title, passages]`, in the order added. */
type KeptMaterial = readonly [string, number, string, string, number]
interface KeptHeader {
  readonly madeBy: string
  readonly materials: readonly KeptMaterial[]
}

const nextTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

export class MaterialStore {
  readonly #log: SceneLog
  readonly #materials = new Map<string, Material>()
  /**
   * Built in the background once a person is around (`warm`), or else on the first search of a space or the first
   * material added to it, then kept current as material arrives, so a folder of hundreds of files is not indexed again
   * for every file. Replacing or removing a material drops it. With `indexes` given, each is also kept in a file of
   * its own there, read back after a restart while its space holds the same material (more may have been added since),
   * and deleted when a material of its space is replaced or removed, so a removed material leaves no words behind.
   * The graph holds no index, so an export carries none.
   */
  readonly #indexes = new Map<string, MiniSearch<IndexedChunk>>()
  /** The indexes read back from a kept file rather than built here: a damaged file can make one fail in use. */
  readonly #readBack = new WeakSet<MiniSearch<IndexedChunk>>()
  /** Indexes `warm` is filling. A search of the space finishes the same build rather than starting another. */
  readonly #building = new Map<string, Build>()
  readonly #warmQueue: { readonly owner: string; readonly space: string }[] = []
  #warming: Promise<void> | undefined
  readonly #warmOptions: Required<WarmOptions>
  #builds = 0
  #reads = 0
  readonly #keptIn: string | undefined
  readonly #keepAfterMs: number
  /** Each space's pending write of its index to `#keptIn`. */
  readonly #keeping = new Map<
    string,
    {
      readonly owner: string
      readonly space: string
      readonly timer: ReturnType<typeof setTimeout>
    }
  >()
  /** How many passages each material has, counted once: a list of hundreds would cut every file again each time. */
  readonly #chunkCounts = new WeakMap<Material, number>()
  /**
   * The passages and heading paths of the materials searches have found, cut once rather than again for every
   * question: a large library's search spent a fifth of its time on them.
   */
  readonly #chunks = new WeakMap<Material, readonly Chunk[]>()
  readonly #paths = new WeakMap<Material, (at: number) => readonly string[]>()
  #tail: Promise<unknown> = Promise.resolve()

  private constructor(log: SceneLog, options: StoreOptions) {
    this.#log = log
    this.#warmOptions = {
      passages: options.passages ?? WARM_PASSAGES,
      sliceMs: options.sliceMs ?? WARM_SLICE_MS,
    }
    this.#keptIn = options.indexes
    this.#keepAfterMs = options.keepAfterMs ?? KEEP_AFTER_MS
  }

  static async open(log: SceneLog, warm: StoreOptions = {}): Promise<MaterialStore> {
    const store = new MaterialStore(log, warm)
    for (const [index, body] of (await log.read()).entries()) {
      const record = JSON.parse(body) as { schemaVersion?: unknown; material?: Material }
      if (record.schemaVersion !== SCHEMA_VERSION || record.material === undefined) {
        throw new Error(`record ${index + 1} of the material log is not one this build reads`)
      }
      store.#materials.set(record.material.id, record.material)
    }
    return store
  }

  /** One write at a time, so two uploads of one file cannot both find it absent. */
  #exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#tail.then(work, work)
    this.#tail = run.catch(() => undefined)
    return run
  }

  list(owner: string, space: string): readonly MaterialSummary[] {
    return this.#of(owner, space).map((material) => {
      const { text, pages: _pages, links: _links, owner: _owner, ...summary } = material
      return { ...summary, characters: text.length, chunks: this.#chunkCount(material) }
    })
  }

  /** A material of this person's, or `undefined` for any other. */
  get(owner: string, id: string): Material | undefined {
    const material = this.#materials.get(id)
    return material?.owner === owner ? material : undefined
  }

  /**
   * The material of this person's a question names, when it is in another space than the one asked in: a file name it
   * writes (`lecture02.pdf`, `@笔记.md`), or a title or file name after an `@` (`@Attention Mechanisms`), as the page
   * puts it in. A name that a material of this space also has is this space's, whatever other spaces hold one by it.
   */
  mentionedElsewhere(owner: string, space: string, question: string): Material | undefined {
    const own = [...this.#materials.values()].filter((material) => material.owner === owner)
    const lower = question.toLowerCase()
    const named = new Set(
      [...lower.matchAll(/@?([^\s@，。！？、（）"“”]+\.(?:pdf|md|txt))/gu)].map(
        (match) => match[1] ?? '',
      ),
    )
    const names = [...new Set(own.flatMap((material) => [material.title, fileNameOf(material)]))]
      .map((name) => name.toLowerCase())
      .filter((name) => name !== '')
      .sort((left, right) => right.length - left.length)
    for (let at = lower.indexOf('@'); at !== -1; at = lower.indexOf('@', at + 1)) {
      const name = names.find(
        (candidate) =>
          lower.startsWith(candidate, at + 1) &&
          MENTION_END.test(lower.charAt(at + 1 + candidate.length)),
      )
      if (name !== undefined) named.add(name)
    }
    for (const name of named) {
      const matching = own.filter(
        (material) =>
          material.title.toLowerCase() === name || fileNameOf(material).toLowerCase() === name,
      )
      if (matching.length > 0 && !matching.some((material) => material.space === space)) {
        return matching[0]
      }
    }
    return undefined
  }

  add(input: {
    readonly owner: string
    readonly space: string
    readonly title: string
    /** The file it came from, when the title is not that file's name. */
    readonly fileName?: string
    readonly parsed: ParsedMaterial
    readonly at: number
  }): Promise<{ readonly material: Material; readonly duplicate: boolean }> {
    return this.#exclusive(async () => {
      const digest = digestOf(input.parsed.text)
      const same = this.#of(input.owner, input.space).find((kept) => kept.digest === digest)
      if (same !== undefined) return { material: same, duplicate: true }
      const material: Material = {
        id: `mat_${randomUUID()}`,
        owner: input.owner,
        space: input.space,
        title: input.title,
        ...(input.fileName === undefined ? {} : { fileName: input.fileName }),
        kind: input.parsed.kind,
        text: input.parsed.text,
        ...(input.parsed.pages === undefined ? {} : { pages: input.parsed.pages }),
        ...(input.parsed.links === undefined ? {} : { links: input.parsed.links }),
        digest,
        version: 1,
        addedAt: input.at,
      }
      await this.#log.append(this.#line(material))
      this.#materials.set(material.id, material)
      this.#indexAdded(material)
      return { material, duplicate: false }
    })
  }

  /**
   * New content under the same id. The old text leaves the database, and the next search sees only the new. `file` is
   * the new file's name and the title it gives itself: its name is what links and lecture numbers go by from now on,
   * kept in the old file's folder when it names none, and its title replaces the old unless the person named this one.
   */
  replace(
    owner: string,
    id: string,
    parsed: ParsedMaterial,
    file?: { readonly name: string; readonly title: string },
  ): Promise<Material | undefined> {
    return this.#exclusive(async () => {
      const kept = this.get(owner, id)
      if (kept === undefined) return undefined
      const { pages: _pages, links: _links, ...rest } = kept
      const folder = /^(.*[\\/])/u.exec(fileNameOf(kept))?.[1] ?? ''
      const material: Material = {
        ...rest,
        ...(file === undefined
          ? {}
          : {
              fileName: /[\\/]/u.test(file.name) ? file.name : `${folder}${file.name}`,
              ...(kept.named === true ? {} : { title: file.title }),
            }),
        kind: parsed.kind,
        text: parsed.text,
        ...(parsed.pages === undefined ? {} : { pages: parsed.pages }),
        ...(parsed.links === undefined ? {} : { links: parsed.links }),
        digest: digestOf(parsed.text),
        version: kept.version + 1,
      }
      await this.#rewrite(new Map(this.#materials).set(id, material))
      this.#drop(this.#spaceKey(material))
      await this.#forgetKept(this.#spaceKey(material))
      return material
    })
  }

  /**
   * Gives a material of this person's another title. Its text, version and file name stay, and so does its index: a
   * search weighs the file's name, as it did before titles were read.
   */
  rename(owner: string, id: string, title: string): Promise<Material | undefined> {
    return this.#exclusive(async () => {
      const kept = this.get(owner, id)
      if (kept === undefined) return undefined
      if (kept.title === title) return kept
      const material: Material = {
        ...kept,
        title,
        named: true,
        // One kept before titles were read is named by its file, which its links and lecture number still go by.
        ...(kept.fileName === undefined ? { fileName: kept.title } : {}),
      }
      // A search reads the file's name, as it did before titles were read, so the index stays as it is.
      await this.#rewrite(new Map(this.#materials).set(id, material))
      return material
    })
  }

  /** Removes a material of this person's. Returns whether there was one. */
  remove(owner: string, id: string): Promise<boolean> {
    return this.#exclusive(async () => {
      const kept = this.get(owner, id)
      if (kept === undefined) return false
      const next = new Map(this.#materials)
      next.delete(id)
      await this.#rewrite(next)
      this.#drop(this.#spaceKey(kept))
      await this.#forgetKept(this.#spaceKey(kept))
      return true
    })
  }

  /** Indexes begun so far, warmed or not: one per space until material is replaced or removed. For diagnostics. */
  get builds(): number {
    return this.#builds
  }

  /** Indexes read back from `indexes` rather than built. For diagnostics. */
  get reads(): number {
    return this.#reads
  }

  /** Whether background indexing is still running. */
  get warming(): boolean {
    return this.#warming !== undefined
  }

  /**
   * Indexes this person's spaces in the background, so their first question after a restart finds its index ready:
   * the space with the newest material first (nothing else records which space was used last), one space at a time,
   * a few milliseconds at a time so requests keep being answered. Only `spaces` (the ones they can still ask in) are considered, only
   * their own material goes in, and a space that would take the store past its passage budget is left for its first
   * search. Resolves when nothing is left to index; calling it again while it runs only adds to the queue.
   */
  warm(owner: string, spaces: readonly string[]): Promise<void> {
    const open = new Set(spaces)
    const newest = new Map<string, number>()
    for (const material of this.#materials.values()) {
      if (material.owner !== owner || !open.has(material.space)) continue
      newest.set(material.space, Math.max(newest.get(material.space) ?? 0, material.addedAt))
    }
    const order = [...newest.entries()]
      .sort((left, right) => right[1] - left[1])
      .map(([space]) => space)
    for (const space of order) {
      const key = this.#spaceKey({ owner, space })
      if (
        this.#indexes.has(key) ||
        this.#warmQueue.some((entry) => this.#spaceKey(entry) === key)
      ) {
        continue
      }
      this.#warmQueue.push({ owner, space })
    }
    if (this.#warmQueue.length === 0) return this.#warming ?? Promise.resolve()
    return this.#startWarming()
  }

  #startWarming(): Promise<void> {
    this.#warming ??= this.#drainWarmQueue().finally(() => {
      this.#warming = undefined
      // Queued in the moment the last one ended.
      if (this.#warmQueue.length > 0) void this.#startWarming()
    })
    return this.#warming
  }

  /** The passages of a space that best match `query`, best first, each with how much of the query it holds. */
  search(owner: string, space: string, query: string, limit = 6): readonly SearchHit[] {
    return this.#using(owner, space, (index) => this.#searchIn(index, owner, space, query, limit))
  }

  #searchIn(
    index: MiniSearch<IndexedChunk>,
    owner: string,
    space: string,
    query: string,
    limit: number,
  ): readonly SearchHit[] {
    const fuzzy = (term: string): number | false => (/^[a-z]{5,}$/.test(term) ? 0.2 : false)
    const found = counterparts(query)
    const spelt = (part: boolean): string[] =>
      found
        .filter((counterpart) => (counterpart.part === true) === part)
        .flatMap((counterpart) =>
          counterpart.chinese.map((spelling) => `${TERM_PREFIX}${spelling}`),
        )
    const others = [
      { words: spelt(false), weight: COUNTERPART_WEIGHT },
      { words: spelt(true), weight: PART_WEIGHT },
    ].filter(({ words, weight }) => words.length > 0 && weight > 0)
    const results = index.search(
      others.length === 0
        ? query
        : {
            combineWith: 'OR',
            queries: [
              query,
              ...others.map(({ words, weight }) => ({
                queries: words,
                // Each is one word of `terms` already, as `glossaryWords` wrote it.
                tokenize: (word: string) => [word],
                fields: ['terms'],
                boost: { terms: weight },
              })),
            ],
          },
      {
        combineWith: 'OR',
        fuzzy,
        boost: { title: 0.5 },
        boostTerm: (term: string) => (isGeneric(term) ? GENERIC_WEIGHT : 1),
      },
    )
    // A question in prose is seldom answered by code, though code may write its words many times over (`bias` in
    // `v_bias_corr`, `bias=False`). A passage that holds some of the question's words only in its code keeps less of
    // its score, down to `CODE_PENALTY` when its prose holds none of them.
    const prose = !/[`_=]|[a-z]\.[a-z]|\w\(/iu.test(query)
    const passageOf = (result: (typeof results)[number]) => {
      const material = this.#materials.get(result['material'] as string)
      // Only this space's: an index read back from disk names its passages by id, and is no proof of whose they are.
      if (material === undefined || material.owner !== owner || material.space !== space) {
        return undefined
      }
      const chunk = this.#chunksOf(material)[result['chunk'] as number]
      return chunk === undefined ? undefined : { material, chunk }
    }
    // A passage in a chapter's exercises, summary or references keeps less of its score, unless the question asks for
    // that section. One that runs on into the next section keeps what that section would; into a chapter's prose, all
    // of it. A slide has no Markdown heading; its title is its first line, and a page that only finds the way (an
    // agenda, a title page, a part's divider) is weighed as an outline.
    const weightOf = (kind: SectionKind | undefined): number =>
      kind === undefined || asksFor(query, kind) ? 1 : SECTION_WEIGHT[kind]
    const sectionWeight = ({ material, chunk }: { material: Material; chunk: Chunk }): number => {
      let paths = this.#paths.get(material)
      if (paths === undefined) {
        paths = headingPaths(material.text)
        this.#paths.set(material, paths)
      }
      const kindAt = (at: number) =>
        paths(at)
          .map(sectionKind)
          .findLast((kind) => kind !== undefined)
      if (paths(chunk.start).length === 0) {
        return chunk.page === undefined ? 1 : weightOf(pageKind(chunk.text))
      }
      return Math.max(weightOf(kindAt(chunk.start)), weightOf(kindAt(chunk.end - 1)))
    }
    // Only the best few are weighed again; the rest keep their order after them.
    const weighed = limit * RERANKED
    const scoreOf = new Map<(typeof results)[number], number>()
    for (const result of results.slice(0, weighed)) {
      const passage = passageOf(result)
      if (passage === undefined) continue
      let weight = sectionWeight(passage)
      const all = prose ? sharedWords(query, passage.chunk.text).found : 0
      if (all > 0) {
        const inProse = sharedWords(query, proseOf(passage.material.text, passage.chunk)).found
        weight *= CODE_PENALTY + (1 - CODE_PENALTY) * (inProse / all)
      }
      if (weight !== 1) scoreOf.set(result, result.score * weight)
    }
    const scored = (result: (typeof results)[number]): number => scoreOf.get(result) ?? result.score
    const ranked = [
      ...results.slice(0, weighed).sort((left, right) => scored(right) - scored(left)),
      ...results.slice(weighed),
    ]
    // Each other material that matched (see `MATCHED_SHARE`) keeps a place, so one or two big files can fill the rest;
    // with many, three apiece keeps the answer from leaning on one file.
    const best = ranked[0] === undefined ? 0 : scored(ranked[0])
    const matched = new Set(
      ranked
        .filter((result) => scored(result) >= best * MATCHED_SHARE)
        .map((result) => result['material'] as string),
    ).size
    const perMaterialLimit = Math.max(MAX_HITS_PER_MATERIAL, limit - (matched - 1))
    const perMaterial = new Map<string, number>()
    const hits: SearchHit[] = []
    for (const result of ranked) {
      const materialId = result['material'] as string
      const used = perMaterial.get(materialId) ?? 0
      if (used >= perMaterialLimit) continue
      const passage = passageOf(result)
      if (passage === undefined) continue
      const { material, chunk } = passage
      perMaterial.set(materialId, used + Math.min(1, chunk.text.length / FULL_PASSAGE))
      const { found, of } = sharedWords(query, `${fileNameOf(material)}\n${chunk.text}`)
      hits.push({ material, chunk, score: scored(result), coverage: of === 0 ? 0 : found / of })
      if (hits.length >= limit) break
    }
    return hits
  }

  /**
   * Whether a word is rare in a space: written by at most `RARE_SHARE` of its passages, or by one passage in a space
   * too small for a share to mean anything. Read from the space's index, each word once per predicate.
   */
  rarity(owner: string, space: string): (word: string) => boolean {
    const documents = this.#using(owner, space, (index) => index.documentCount)
    const most = Math.max(1, Math.floor(documents * RARE_SHARE))
    const known = new Map<string, boolean>()
    return (word) => {
      let rare = known.get(word)
      if (rare === undefined) {
        const passages = this.#using(
          owner,
          space,
          (index) =>
            index.search(word, {
              fields: ['text', 'title'],
              tokenize: (term: string) => [term],
              prefix: false,
              fuzzy: false,
            }).length,
        )
        rare = passages > 0 && passages <= most
        known.set(word, rare)
      }
      return rare
    }
  }

  #of(owner: string, space: string): readonly Material[] {
    return [...this.#materials.values()].filter(
      (material) => material.owner === owner && material.space === space,
    )
  }

  #spaceKey(material: Pick<Material, 'owner' | 'space'>): string {
    return JSON.stringify([material.owner, material.space])
  }

  #chunkCount(material: Material): number {
    let count = this.#chunkCounts.get(material)
    if (count === undefined) {
      count = chunkText(material.text, material.pages).length
      this.#chunkCounts.set(material, count)
    }
    return count
  }

  #chunksOf(material: Material): readonly Chunk[] {
    let chunks = this.#chunks.get(material)
    if (chunks === undefined) {
      chunks = chunkText(material.text, material.pages)
      this.#chunks.set(material, chunks)
      this.#chunkCounts.set(material, chunks.length)
    }
    return chunks
  }

  #documentsOf(material: Material): IndexedChunk[] {
    const chunks = chunkText(material.text, material.pages)
    this.#chunkCounts.set(material, chunks.length)
    return chunks.map((chunk) => ({
      id: `${material.id}:${chunk.index}`,
      text: chunk.text,
      terms: chunk.text,
      title: fileNameOf(material),
      material: material.id,
      chunk: chunk.index,
    }))
  }

  /**
   * Adds a material just kept to its space's index. Materials go in in the order they were kept, as a fresh build
   * would add them, so a search scores and orders exactly as it would on an index built from the whole log.
   */
  #indexAdded(material: Material): void {
    const key = this.#spaceKey(material)
    const building = this.#building.get(key)
    if (building !== undefined) {
      building.materials.push(material)
      return
    }
    try {
      const index = this.#indexes.get(key)
      if (index === undefined) this.#indexOf(material.owner, material.space)
      else {
        index.addAll(this.#documentsOf(material))
        this.#keepLater(material.owner, material.space)
      }
    } catch {
      // The material is kept already. Half an index answers wrongly, so none: the next search builds it again.
      this.#drop(key)
    }
  }

  /**
   * Uses a space's index. One read back from a kept file that fails in use, its file damaged or edited past what the
   * header can tell, is let go with its file, and the space's index is built again from its material and used instead.
   */
  #using<T>(owner: string, space: string, use: (index: MiniSearch<IndexedChunk>) => T): T {
    const index = this.#indexOf(owner, space)
    if (!this.#readBack.has(index)) return use(index)
    try {
      return use(index)
    } catch {
      const key = this.#spaceKey({ owner, space })
      this.#drop(key)
      this.#removeKept(key)
      const build = this.#begin(owner, space)
      this.#fill(key, build, Number.POSITIVE_INFINITY)
      return use(build.index)
    }
  }

  /** Deletes a kept file that could not be used, so the next start does not read it again. A rebuild writes anew. */
  #removeKept(key: string): void {
    const file = this.#keptFile(key)
    if (file === undefined) return
    try {
      rmSync(file, { force: true })
    } catch {
      // Left as it is; the rebuilt index is written over it once the space goes quiet.
    }
  }

  #indexOf(owner: string, space: string): MiniSearch<IndexedChunk> {
    const key = this.#spaceKey({ owner, space })
    const existing = this.#indexes.get(key)
    if (existing !== undefined) return existing
    let build = this.#building.get(key)
    if (build === undefined) {
      const kept = this.#readKept(owner, space)
      if (kept !== undefined) return kept
      build = this.#begin(owner, space)
    }
    this.#fill(key, build, Number.POSITIVE_INFINITY)
    return build.index
  }

  #begin(owner: string, space: string): Build {
    const build: Build = {
      owner,
      space,
      index: this.#emptyIndex(),
      materials: [...this.#of(owner, space)],
      next: 0,
      documents: [],
      added: 0,
    }
    this.#builds += 1
    this.#building.set(this.#spaceKey({ owner, space }), build)
    return build
  }

  /**
   * Adds passages until the build is complete or `deadline` passes; true when complete, and then the index is the
   * space's. Passages go in in the order a build in one go adds them, so the index is the same either way.
   */
  #fill(key: string, build: Build, deadline: number): boolean {
    try {
      for (;;) {
        if (build.added < build.documents.length) {
          build.index.add(build.documents[build.added] as IndexedChunk)
          build.added += 1
        } else if (build.next < build.materials.length) {
          build.documents = this.#documentsOf(build.materials[build.next] as Material)
          build.next += 1
          build.added = 0
        } else {
          this.#building.delete(key)
          this.#indexes.set(key, build.index)
          this.#keepLater(build.owner, build.space)
          return true
        }
        if (performance.now() >= deadline) return false
      }
    } catch (error) {
      // Half an index answers wrongly, so none: the next search builds it again.
      this.#building.delete(key)
      throw error
    }
  }

  /** Forgets a space's index and any build of it, after its material was replaced or removed. */
  #drop(key: string): void {
    this.#indexes.delete(key)
    this.#building.delete(key)
  }

  #held(): number {
    let passages = 0
    for (const index of this.#indexes.values()) passages += index.documentCount
    for (const build of this.#building.values()) passages += build.index.documentCount
    return passages
  }

  async #drainWarmQueue(): Promise<void> {
    for (
      let entry = this.#warmQueue.shift();
      entry !== undefined;
      entry = this.#warmQueue.shift()
    ) {
      await nextTurn()
      const key = this.#spaceKey(entry)
      if (this.#indexes.has(key)) continue
      // A kept index is read back instead, unless it would take the store past its budget.
      if (!this.#building.has(key) && (await this.#readKeptLater(entry.owner, entry.space))) {
        continue
      }
      if (this.#indexes.has(key)) continue
      let build = this.#building.get(key)
      if (build === undefined) {
        const passages = this.#of(entry.owner, entry.space).reduce(
          (sum, material) => sum + this.#chunkCount(material),
          0,
        )
        if (this.#held() + passages > this.#warmOptions.passages) continue
        build = this.#begin(entry.owner, entry.space)
      }
      // A search may finish the build, or a replacement drop it, while this waits its turn.
      while (this.#building.get(key) === build) {
        try {
          if (this.#fill(key, build, performance.now() + this.#warmOptions.sliceMs)) break
        } catch {
          break
        }
        await nextTurn()
      }
    }
  }

  #emptyIndex(): MiniSearch<IndexedChunk> {
    return new MiniSearch<IndexedChunk>(INDEX_OPTIONS)
  }

  /** Where a space's index is kept, if anywhere: a name that says nothing of whose space it is. */
  #keptFile(key: string): string | undefined {
    return this.#keptIn === undefined
      ? undefined
      : join(this.#keptIn, `${digestOf(key).slice(0, 32)}.json`)
  }

  #keptMaterials(owner: string, space: string): KeptMaterial[] {
    return this.#of(owner, space).map((material) => [
      material.id,
      material.version,
      material.digest,
      fileNameOf(material),
      this.#chunkCount(material),
    ])
  }

  /**
   * The kept index of a space, as a file's text holds it, if it was made by this build from material the space still
   * holds in the same order; with how many of the space's materials it holds (any after them were added since).
   */
  #usableKept(
    owner: string,
    space: string,
    body: string,
  ): { readonly json: string; readonly header: KeptHeader } | undefined {
    const made = madeBy()
    const end = body.indexOf('\n')
    if (made === undefined || end < 0) return undefined
    const header = JSON.parse(body.slice(0, end)) as KeptHeader
    if (header.madeBy !== made) return undefined
    const now = this.#of(owner, space)
    if (header.materials.length > now.length) return undefined
    const same = header.materials.every(([id, version, digest, title], at) => {
      const material = now[at]
      return (
        material?.id === id &&
        material.version === version &&
        material.digest === digest &&
        fileNameOf(material) === title
      )
    })
    return same ? { json: body.slice(end + 1), header } : undefined
  }

  /** Makes a kept index the space's, adding what arrived after it was kept, as `#indexAdded` would have. */
  #adopt(
    owner: string,
    space: string,
    header: KeptHeader,
    index: MiniSearch<IndexedChunk>,
  ): MiniSearch<IndexedChunk> {
    const materials = this.#of(owner, space)
    for (const [at, kept] of header.materials.entries()) {
      const material = materials[at]
      if (material !== undefined) this.#chunkCounts.set(material, kept[4])
    }
    for (const material of materials.slice(header.materials.length)) {
      index.addAll(this.#documentsOf(material))
    }
    this.#reads += 1
    this.#readBack.add(index)
    this.#indexes.set(this.#spaceKey({ owner, space }), index)
    if (materials.length > header.materials.length) this.#keepLater(owner, space)
    return index
  }

  /** Reads a space's kept index back, on the spot. A file that cannot be read or used is as good as none. */
  #readKept(owner: string, space: string): MiniSearch<IndexedChunk> | undefined {
    const file = this.#keptFile(this.#spaceKey({ owner, space }))
    if (file === undefined) return undefined
    let body: string
    try {
      body = readFileSync(file, 'utf8')
    } catch {
      return undefined
    }
    try {
      const usable = this.#usableKept(owner, space, body)
      if (usable === undefined) return undefined
      const index = MiniSearch.loadJSON<IndexedChunk>(usable.json, INDEX_OPTIONS)
      return this.#adopt(owner, space, usable.header, index)
    } catch {
      this.#removeKept(this.#spaceKey({ owner, space }))
      return undefined
    }
  }

  /**
   * Reads a space's kept index back a little at a time, for `warm`. True when there was one to read, whether it is
   * now the space's or would have taken the store past its passage budget.
   */
  async #readKeptLater(owner: string, space: string): Promise<boolean> {
    const key = this.#spaceKey({ owner, space })
    const file = this.#keptFile(key)
    if (file === undefined) return false
    let body: string
    try {
      body = await readFile(file, 'utf8')
    } catch {
      return false
    }
    try {
      const usable = this.#usableKept(owner, space, body)
      if (usable === undefined) return false
      const passages = usable.header.materials.reduce((sum, kept) => sum + kept[4], 0)
      if (this.#held() + passages > this.#warmOptions.passages) return true
      const index = await MiniSearch.loadJSONAsync<IndexedChunk>(usable.json, INDEX_OPTIONS)
      // A search may have built or read the index, or material changed, while this read.
      if (this.#indexes.has(key) || this.#building.has(key)) return true
      const still = this.#usableKept(owner, space, body)
      if (still === undefined) return false
      this.#adopt(owner, space, still.header, index)
      return true
    } catch {
      // Unless a search built or read the space's index meanwhile, which may have written the file anew.
      if (!this.#indexes.has(key) && !this.#building.has(key)) this.#removeKept(key)
      return false
    }
  }

  /** Keeps a space's index on disk once it has gone `KEEP_AFTER_MS` unchanged. */
  #keepLater(owner: string, space: string): void {
    const key = this.#spaceKey({ owner, space })
    if (this.#keptFile(key) === undefined || madeBy() === undefined) return
    clearTimeout(this.#keeping.get(key)?.timer)
    const timer = setTimeout(() => {
      this.#keeping.delete(key)
      void this.#exclusive(() => this.#keep(owner, space)).catch(() => undefined)
    }, this.#keepAfterMs)
    timer.unref()
    this.#keeping.set(key, { owner, space, timer })
  }

  /**
   * Writes now every index still waiting for its space to go quiet, for a service that is stopping. Waits at most
   * `withinMs`: a write still under way then is left, and the next start reads the index it finds or builds it again.
   * True when every write finished in time, and none failed.
   */
  async flush(withinMs = KEEP_AFTER_MS): Promise<boolean> {
    const pending = [...this.#keeping.values()]
    this.#keeping.clear()
    if (pending.length === 0) return true
    for (const { timer } of pending) clearTimeout(timer)
    const writes = Promise.all(
      pending.map(({ owner, space }) =>
        this.#exclusive(() => this.#keep(owner, space)).then(
          () => true,
          () => false,
        ),
      ),
    ).then((written) => written.every(Boolean))
    return withinTime(writes, withinMs)
  }

  /**
   * Writes a space's index as it stands, between writes of material (`#exclusive`), so it matches the material it
   * names. Into the folder only if the folder or the one holding it is there: a store whose graph was deleted makes
   * none.
   */
  async #keep(owner: string, space: string): Promise<void> {
    const key = this.#spaceKey({ owner, space })
    const index = this.#indexes.get(key)
    const file = this.#keptFile(key)
    const made = madeBy()
    if (
      index === undefined ||
      file === undefined ||
      made === undefined ||
      this.#keptIn === undefined
    ) {
      return
    }
    const header: KeptHeader = { madeBy: made, materials: this.#keptMaterials(owner, space) }
    // Only its owner reads it, as only they read the graph: it holds the words of their material.
    await mkdir(this.#keptIn, { mode: 0o700 }).catch((error: unknown) => {
      if ((error as { code?: unknown }).code !== 'EEXIST') throw error
    })
    await chmod(this.#keptIn, 0o700).catch(() => undefined)
    const partial = `${file}.partial`
    // A partial file left by an earlier run keeps its mode when written over, so it goes first.
    await rm(partial, { force: true })
    await writeFile(partial, `${JSON.stringify(header)}\n${JSON.stringify(index)}`, {
      encoding: 'utf8',
      mode: 0o600,
    })
    await replaceFile(partial, file)
  }

  /** Deletes a space's kept index, and any write of it still to come, once material of the space is gone. */
  async #forgetKept(key: string): Promise<void> {
    clearTimeout(this.#keeping.get(key)?.timer)
    this.#keeping.delete(key)
    const file = this.#keptFile(key)
    if (file === undefined) return
    await rm(file, { force: true })
    await rm(`${file}.partial`, { force: true })
  }

  #line(material: Material): string {
    return JSON.stringify({ schemaVersion: SCHEMA_VERSION, material })
  }

  /** Written first and kept in memory only once written, so a failed write changes nothing. */
  async #rewrite(next: ReadonlyMap<string, Material>): Promise<void> {
    await this.#log.replace([...next.values()].map((material) => this.#line(material)))
    this.#materials.clear()
    for (const [id, material] of next) this.#materials.set(id, material)
  }
}

/**
 * The one material store of a service, shared by its routes and its MCP tools. Only a route can open it, because only
 * a route has the scene's logs; a tool reads it once a route has, which the page and the service's start both do.
 */
export class MaterialAccess {
  #opened: Promise<MaterialStore> | undefined

  readonly #options: StoreOptions

  constructor(options: StoreOptions = {}) {
    this.#options = options
  }

  of(writes: SceneWrites): Promise<MaterialStore> {
    this.#opened ??= MaterialStore.open(writes.log('materials'), this.#options)
    return this.#opened
  }

  /** The store once a route opened it, else `undefined`. */
  opened(): Promise<MaterialStore> | undefined {
    return this.#opened
  }

  /** Writes the indexes still waiting to be kept, within `withinMs` in all, for a service that is stopping. */
  async flush(withinMs = KEEP_AFTER_MS): Promise<boolean> {
    const opened = this.#opened
    if (opened === undefined) return true
    const started = Date.now()
    const store = await withinTime(
      opened.catch(() => undefined),
      withinMs,
    )
    if (store === false) return false
    // A store that never opened has nothing waiting.
    if (store === undefined) return true
    return store.flush(Math.max(0, withinMs - (Date.now() - started)))
  }
}

/** `work`'s result, or false once `ms` have passed without one. The timer never keeps the process alive. */
async function withinTime<T>(work: Promise<T>, ms: number): Promise<T | false> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms)
    timer.unref()
  })
  try {
    return await Promise.race([work, late])
  } finally {
    clearTimeout(timer)
  }
}
