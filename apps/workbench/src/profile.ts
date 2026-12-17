import { recordableDimensions, type SessionScene } from '@episteme/application'
import { asId, defineDomainPack, type DimensionId } from '@episteme/core'
import { learnDomainPack, learnPresentations, learnStateDimensions } from '@episteme/domain-learn'
import { learnDistillationPolicy } from '@episteme/domain-learn/distillation'
import { BLANK_TOPIC, type SceneProfile } from '@episteme/service'
import { agentRoutes } from './agent-routes.js'
import { agentSessionRoutes } from './agent-sessions.js'
import type { AgentEnvironment, Agents } from './agents.js'
import { BUILT_IN_LIBRARY, type Library, type Workflow } from './blocks.js'
import { hostLearningTools } from './host-learning.js'
import { MaterialAccess } from './materials.js'
import type { ModelClient } from './model.js'
import type { ModelSettings } from './model-settings.js'
import type { WorkflowCatalog } from './project/index.js'
import { projectTools } from './project/mcp.js'
import { projectRoutes } from './project/routes.js'
import { checkFiling } from './requests.js'
import { reviewTools } from './review-tools.js'
import { workbenchRoutes } from './routes.js'
import { builtinRegistry, type RegistryProvider } from './skills/index.js'
import { workflowTools } from './skills/mcp.js'
import { skillReadTools } from './skills/reads/mcp.js'
import { workflowRoutes } from './skills/routes.js'
import { STANCE } from './understanding.js'

/**
 * What an agent's credential may do here besides read (ADR 0020): open a space, add material, draft a plan, and turn
 * words already on record into candidates that wait for the person. Nothing here deletes, archives or replaces, says
 * anything in the person's voice, or settles anything; those routes are not named, so they are the person's.
 */
const PROPOSING_ROUTES = [
  '/spaces',
  '/materials',
  '/plans',
  '/candidates',
  '/candidates/turn',
  '/candidates/thread',
] as const

/**
 * What only the person may read: what is on their computer outside the graph, such as which agents it has, their
 * settings files, and the conversations those agents keep. An agent reads none of it, and none of it reaches a model.
 */
const PRIVATE_ROUTES = ['/agents', '/agent-sessions', '/agent-sessions/read'] as const

export const WORKBENCH_SCENE = 'workbench'

/**
 * Whether a person still holds something. Withdrawing is a state and not a deletion, so the event, its reason and what
 * they held before all stay in the history.
 */
const STANCE_DIMENSION = {
  id: asId<DimensionId>(STANCE),
  label: 'Stance',
  kind: 'ordinal',
  ordered: false,
  levels: ['held', 'withdrawn'],
} as const

/**
 * The Learn vocabulary and a stance. Its name stays `learn`, because a scene's records are kept by its name and the
 * workbench's graphs keep theirs under it.
 */
export const workbenchScene: SessionScene = {
  name: 'learn',
  packs: [
    learnDomainPack,
    defineDomainPack('episteme-workbench', { stateDimensions: [STANCE_DIMENSION] }),
  ],
  distillationPolicy: learnDistillationPolicy,
  recordableDimensions: [
    ...recordableDimensions(
      learnStateDimensions,
      learnPresentations.map((presentation) => ({
        ...presentation,
        id: asId<DimensionId>(presentation.id),
      })),
    ),
    ...recordableDimensions(
      [STANCE_DIMENSION],
      [
        {
          id: STANCE_DIMENSION.id,
          labelZh: '立场',
          levelLabelsZh: { held: '我持有', withdrawn: '已撤回' },
          description: 'Whether the person still holds this.',
          descriptionZh: '你现在还持有这条理解吗。',
        },
      ],
    ),
  ],
}

/**
 * The workbench as a scene of the service, on the learning vocabulary, starting from an empty graph.
 *
 * Make one per service start: its routes hold a store on that graph's connection.
 */
export function workbenchProfile(options: {
  readonly model: ModelClient
  readonly library?: Library
  /** Saves a flow composed on the page. Without it, only built-in flows are offered. */
  readonly saveFlow?: (flow: Workflow) => Promise<void>
  readonly modelSettings?: ModelSettings
  /** The skill library to run and to offer flows from; the built-in one unless a test passes its own. */
  readonly registry?: RegistryProvider
  /** The agents of this computer, for the page that connects them. Without it there is no such page. */
  readonly agents?: Agents
  /** This computer, for reading the conversations its agents keep. Without it there is no such page. */
  readonly agentEnvironment?: AgentEnvironment
  /** A folder to keep the search index of each space in between starts. Without it each start indexes again. */
  readonly materialIndexes?: string
  /**
   * The service's material store, for one that has to write what it holds before it stops (`MaterialAccess.flush`).
   * Given, it is used as is and `materialIndexes` is not read.
   */
  readonly materials?: MaterialAccess
}): SceneProfile {
  const registry = options.registry ?? builtinRegistry
  // One store for the routes and the review tools: only a route can open it, and the tools read the same one.
  const materials =
    options.materials ??
    new MaterialAccess(
      options.materialIndexes === undefined ? {} : { indexes: options.materialIndexes },
    )
  // The project feature (L1) cannot see the flow library (L2), so it is handed the flows instead.
  const workflows: WorkflowCatalog = async (ports) =>
    (await registry(ports))
      .list()
      .filter((skill) => skill.level === 'flow')
      .map((skill) => skill.key)
  return {
    name: WORKBENCH_SCENE,
    proposingRoutes: PROPOSING_ROUTES,
    privateRoutes: PRIVATE_ROUTES,
    checkFiling,
    seed: BLANK_TOPIC,
    scene: workbenchScene,
    routes: [
      ...workbenchRoutes({ ...options, materials }),
      ...(options.agents === undefined ? [] : agentRoutes(options.agents)),
      ...(options.agentEnvironment === undefined
        ? []
        : agentSessionRoutes(options.agentEnvironment)),
      ...projectRoutes(workflows),
      ...workflowRoutes({ registry }),
    ],
    mcpTools: [
      ...hostLearningTools({
        library: options.library ?? BUILT_IN_LIBRARY,
        now: Date.now,
      }),
      ...projectTools(workflows),
      ...workflowTools({ registry }),
      ...skillReadTools,
      ...reviewTools(materials),
    ],
  }
}
