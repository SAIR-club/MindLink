/**
 * `@mindlink/skills`: the skill format's pure core. It reads skill directories and checks them against each other;
 * it runs nothing and knows no app.
 */
export {
  checkSkills,
  type CheckOptions,
  type CheckResult,
  type SkillRegistry,
} from './registry.js'
export {
  parseSkill,
  parseRef,
  valueProblem,
  type ParsedSkill,
  type ParseContext,
} from './parse.js'
export { scan } from './markdown.js'
export * from './types.js'
