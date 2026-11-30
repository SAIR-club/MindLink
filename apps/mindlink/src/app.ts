import { learnDomainPack, learnPresentations, learnStateDimensions } from '@episteme/domain-learn'
import { learnDistillationPolicy } from '@episteme/domain-learn/distillation'
import { launch, sceneOf, type LaunchOptions, type Launched } from '@mindlink/platform'
import { skillAndProjectExtensions } from '@mindlink/workbench'
import type { RegistryProvider } from '@mindlink/workbench/skills'

/**
 * MindLink's composition root (layer L3): the one place every feature is wired into the service.
 *
 * A feature exports its MCP tools and REST routes; adding one is one line in each list in `startMindLink`. Nothing
 * else imports a feature's tools or routes (`tests/architecture.test.ts`).
 */

/** The Learn scene: its vocabulary, how material is distilled, and what a learner may record by hand. */
export const mindlinkScene = sceneOf({
  packs: [learnDomainPack],
  distillationPolicy: learnDistillationPolicy,
  dimensions: learnStateDimensions,
  presentations: learnPresentations,
})

export type StartOptions = Omit<LaunchOptions, 'scene' | 'tools' | 'routes'> & {
  /** The skill library to run and to offer flows from; the built-in one unless a test passes its own. */
  readonly registry?: RegistryProvider
}

/**
 * Starts MindLink: Episteme's service, owning the graph, with the scene, tools and routes above. The workbench is the
 * web front end and runs as its own service, so this one serves MCP and REST only.
 */
export function startMindLink(options: StartOptions): Promise<Launched> {
  const { registry, ...launchOptions } = options
  const extensions = skillAndProjectExtensions(registry === undefined ? undefined : { registry })
  return launch({
    ...launchOptions,
    scene: mindlinkScene,
    tools: extensions.tools,
    routes: extensions.routes,
  })
}
