import { posix } from 'node:path'

/**
 * Checks MindLink's layering against `architecture.json`.
 *
 * A pure function over a map of repository-relative paths to file contents, so every rule can be shown to fail on a
 * deliberate violation without touching the real code. The rules (MindLink spec, section 2.2):
 *
 * 1. Every source file belongs to a module in the layer table.
 * 2. A module imports only modules in lower layers; modules in one layer do not import each other.
 * 3. A module is imported only through its public entry: a package by its name or a declared export, never its
 *    testing entry from source; an app feature by its `index`.
 * 4. A feature's MCP tools and REST routes (`mcp.ts`, `routes.ts`) are imported only by the assembly.
 * 5. A feature's pages, under `<web>/features/<feature>/`, import only their own feature's files and the shared
 *    shell (everything under `<web>` outside `features/`); nothing under `<web>` imports past it.
 * 6. Only the modules listed under `episteme` import `@episteme/*`, and only the packages listed for them; the
 *    skill engine names no built-in skill; the front end never writes HTML (`v-html`, `innerHTML` and its
 *    relatives), in `.vue` and `.ts` alike.
 *
 * `<web>` is `architecture.json`'s `web`: the front end's source, `apps/workbench/web/src`.
 */

export interface ArchitectureConfig {
  readonly layers: readonly { readonly name: string; readonly modules: readonly string[] }[]
  readonly episteme: Readonly<Record<string, readonly string[] | string>>
  readonly assembly: string
  readonly web: string
  /** Once the skill engine exists: its module, and the directory of built-in skills it must not name. */
  readonly skills?: { readonly engine: string; readonly library: string }
}

/** A workspace package: its name, its directory, and the subpaths it exports (`.` included). */
export interface PackageInfo {
  readonly name: string
  readonly dir: string
  readonly exports: readonly string[]
}

export interface Violation {
  readonly rule: number
  readonly file: string
  readonly message: string
}

const SOURCE = /\.(ts|js|mjs)$/
const WEB_SOURCE = /\.(ts|tsx|js|mjs)$/
const HTML_WRITERS = /\b(innerHTML|outerHTML|insertAdjacentHTML|dangerouslySetInnerHTML)\b/i

/** Removes comments (and a template's `<!-- -->`), so a path in prose is not mistaken for an import. */
function stripComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^\s*\/\/.*$/gm, '')
}

/** The feature a front-end file belongs to, from its path inside `<web>`, or `undefined` for the shell. */
function featureOf(inside: readonly string[]): string | undefined {
  return inside[0] === 'features' && inside.length > 2 ? inside[1] : undefined
}

/** Every module specifier the file imports or re-exports, static or dynamic. */
function importsOf(text: string): readonly string[] {
  const code = stripComments(text)
  const found: string[] = []
  const patterns = [
    /\b(?:import|export)\s[^'"`;]*?\sfrom\s*['"]([^'"]+)['"]/g,
    /\bimport\s*['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ]
  for (const pattern of patterns) {
    for (const match of code.matchAll(pattern)) {
      if (match[1] !== undefined) found.push(match[1])
    }
  }
  return found
}

interface ModuleEntry {
  readonly path: string
  readonly layer: number
}

function modulesOf(config: ArchitectureConfig): readonly ModuleEntry[] {
  return config.layers.flatMap((layer, index) =>
    layer.modules.map((path) => ({ path, layer: index })),
  )
}

/** The module a file belongs to: the longest listed path that is the file or a directory containing it. */
function moduleOf(file: string, modules: readonly ModuleEntry[]): ModuleEntry | undefined {
  return modules
    .filter((entry) => file === entry.path || file.startsWith(`${entry.path}/`))
    .sort((left, right) => right.path.length - left.path.length)[0]
}

/** The source file a relative specifier points at, as a repository-relative path. */
function resolveRelative(from: string, specifier: string, files: ReadonlySet<string>): string {
  const target = posix.normalize(posix.join(posix.dirname(from), specifier))
  const candidates = [target, target.replace(/\.js$/, '.ts'), `${target}.ts`, `${target}/index.ts`]
  return candidates.find((candidate) => files.has(candidate)) ?? target
}

/** Whether a file is a feature's public entry: its `index`, directly under the module directory. */
function isPublicEntry(file: string, module: string): boolean {
  return file === module || /^index\.(ts|js)$/.test(file.slice(module.length + 1))
}

function isSourceFile(file: string, config: ArchitectureConfig): boolean {
  if (file.startsWith(`${config.web}/`)) return WEB_SOURCE.test(file)
  return SOURCE.test(file) && /^(packages|apps)\/[^/]+\/src\//.test(file)
}

export function check(
  files: ReadonlyMap<string, string>,
  config: ArchitectureConfig,
  packages: readonly PackageInfo[],
): readonly Violation[] {
  const violations: Violation[] = []
  const modules = modulesOf(config)
  const paths = new Set(files.keys())
  const report = (rule: number, file: string, message: string): void => {
    violations.push({ rule, file, message })
  }
  const moduleOfPackage = (pkg: PackageInfo): ModuleEntry | undefined =>
    modules.find((entry) => entry.path === pkg.dir)

  for (const [file, text] of files) {
    if (!isSourceFile(file, config)) continue
    const isWeb = file.startsWith(`${config.web}/`)

    if (isWeb) {
      if (HTML_WRITERS.test(stripComments(text))) {
        report(6, file, 'writes HTML; show text with {{ }} or textContent')
      }
      const feature = featureOf(file.slice(config.web.length + 1).split('/'))
      for (const specifier of importsOf(text)) {
        if (!specifier.startsWith('.')) continue
        const target = resolveRelative(file, specifier, paths)
        if (!target.startsWith(`${config.web}/`)) {
          report(5, file, `imports ${specifier}, outside the front end; reach it through REST`)
          continue
        }
        const inside = target.slice(config.web.length + 1).split('/')
        const targetFeature = featureOf(inside)
        // The registry of features imports each feature's entry, and nothing else of it.
        const registering =
          file === `${config.web}/features/index.ts` &&
          inside.length === 3 &&
          /^index\.(ts|js)$/.test(inside[2] ?? '')
        if (targetFeature !== undefined && targetFeature !== feature && !registering) {
          report(
            5,
            file,
            `imports the "${targetFeature}" pages (${specifier}); reach them through REST`,
          )
        }
      }
      continue
    }

    const module = moduleOf(file, modules)
    if (module === undefined) {
      report(1, file, 'belongs to no module in architecture.json')
      continue
    }
    const allowedEpisteme = config.episteme[module.path]
    const episteme = Array.isArray(allowedEpisteme) ? allowedEpisteme : []

    for (const specifier of importsOf(text)) {
      if (specifier.startsWith('node:')) continue

      if (specifier.startsWith('@episteme/') && !specifier.startsWith('@episteme/domain-learn')) {
        const name = specifier.split('/').slice(0, 2).join('/')
        if (!episteme.includes(name)) {
          report(6, file, `imports ${specifier}; only @mindlink/platform reaches Episteme`)
        }
        continue
      }

      let target: ModuleEntry | undefined
      let targetFile: string
      if (specifier.startsWith('.')) {
        targetFile = resolveRelative(file, specifier, paths)
        target = moduleOf(targetFile, modules)
        if (target === undefined) {
          report(1, file, `imports ${specifier}, which belongs to no module`)
          continue
        }
        if (target.path === module.path) continue
        if (target.path.startsWith('packages/')) {
          report(
            3,
            file,
            `imports ${specifier}, inside ${target.path}; import the package by its name`,
          )
        } else if (/\/(mcp|routes)\.(ts|js)$/.test(targetFile) && file !== config.assembly) {
          report(4, file, `imports ${specifier}; only ${config.assembly} wires tools and routes`)
        } else if (
          !isPublicEntry(targetFile, target.path) &&
          !/\/(mcp|routes)\.(ts|js)$/.test(targetFile)
        ) {
          report(3, file, `imports ${specifier}, inside ${target.path}; use its index`)
        }
      } else {
        const pkg = packages.find(
          (candidate) => specifier === candidate.name || specifier.startsWith(`${candidate.name}/`),
        )
        if (pkg === undefined) continue
        target = moduleOfPackage(pkg)
        if (target === undefined || target.path === module.path) continue
        const subpath = specifier === pkg.name ? '.' : `.${specifier.slice(pkg.name.length)}`
        if (!pkg.exports.includes(subpath)) {
          report(3, file, `imports ${specifier}, which ${pkg.name} does not export`)
        } else if (subpath === './testing') {
          report(3, file, `imports ${specifier}; the testing entry is for tests only`)
        }
      }

      if (target.layer > module.layer) {
        report(2, file, `imports ${target.path}, in a higher layer`)
      } else if (target.layer === module.layer) {
        report(2, file, `imports ${target.path}, in the same layer`)
      }
    }
  }

  if (config.skills !== undefined) {
    const { engine, library } = config.skills
    const ids = new Set(
      [...files.keys()]
        .filter((file) => file.startsWith(`${library}/`))
        .map((file) => file.slice(library.length + 1).split('/')[0])
        .filter((id): id is string => id !== undefined && id !== ''),
    )
    for (const [file, text] of files) {
      if (!file.startsWith(`${engine}/`) || !SOURCE.test(file)) continue
      const code = stripComments(text)
      for (const id of ids) {
        if (new RegExp(`['"\`]${id}['"\`]`).test(code)) {
          report(6, file, `names the built-in skill "${id}"; the engine knows no specific skill`)
        }
      }
    }
  }

  return violations
}
