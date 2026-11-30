/**
 * What a learning process is made of, as data. The runner in `learning.ts` knows only the four interactions; it
 * knows no block by name, so a new way of learning is a new entry here, not new code.
 *
 * Blocks are grouped into layers for the page. The layers are only a default: `EPISTEME_WORKFLOWS` may replace
 * them, so a course can put the same blocks in its own order without new code.
 */

export type Interaction =
  /** The model explains, from the material. The person reads and moves on. */
  | 'tell'
  /** The person says something, the model responds, up to `maxRounds`. The person can ask for the explanation. */
  | 'dialog'
  /** A question, an answer, and feedback that says what it rests on. */
  | 'practice'
  /** What happened in this plan, read back from what was recorded. Calls no model. */
  | 'report'

export type QuestionKind = 'choice' | 'cloze' | 'short'

export interface Block {
  readonly id: string
  readonly title: string
  /** One line for the block palette. */
  readonly description?: string
  readonly interaction: Interaction
  /** Added to the system prompt. It cannot lift the rules on evidence, which come first. */
  readonly instruction?: string
  /** What a `dialog` opens with; `{focus}` is replaced. Fixed text, so opening a step spends nothing. */
  readonly opening?: string
  readonly maxRounds?: number
  readonly kinds?: readonly QuestionKind[]
  /** This block's share of a focus's time. */
  readonly weight: number
}

export interface Workflow {
  readonly id: string
  readonly title: string
  readonly description: string
  /** Once, at the start. */
  readonly opening: readonly string[]
  /** Once for each focus of the plan. */
  readonly perFocus: readonly string[]
  /** Once, at the end. */
  readonly closing: readonly string[]
  /** How many minutes a focus takes, which decides how many fit in the time. */
  readonly minutesPerFocus: number
  /** Whether a focus the person has already confirmed understanding of starts out skipped. */
  readonly skipsUnderstood: boolean
}

/** A named group of blocks in the palette. The built-in layers are a default; a course may define its own. */
export interface Layer {
  readonly id: string
  readonly title: string
  readonly description: string
  /** Block ids, in the order the palette shows them. */
  readonly blocks: readonly string[]
}

export interface Library {
  /** The palette's groups. A library without them still runs; the page then shows a flat list. */
  readonly layers?: readonly Layer[]
  readonly blocks: readonly Block[]
  readonly workflows: readonly Workflow[]
}

/** The groups a library shows, if it names any. */
export const layersOf = (library: Library): readonly Layer[] => library.layers ?? []

export const BUILT_IN_LIBRARY: Library = {
  layers: [
    {
      id: 'start',
      title: '启动',
      description: '先把这次要学的东西框出来：目标、范围、已知和未知。',
      blocks: ['overview', 'goal', 'map'],
    },
    {
      id: 'understand',
      title: '理解',
      description: '把材料里的说法讲清楚，用例子、比较和类比自己接住。',
      blocks: ['explain', 'example', 'compare', 'analogy'],
    },
    {
      id: 'practice',
      title: '练习',
      description: '在低风险的问题里试手，错了也能马上看到依据。',
      blocks: ['check', 'cloze', 'practice', 'apply', 'spot-error'],
    },
    {
      id: 'lesson',
      title: '课程',
      description: '按一条完整的学习线走：复述、追问、反思、教回去、连到旧知识。',
      blocks: ['retell', 'probe', 'reflect', 'teach', 'connect', 'question'],
    },
    {
      id: 'review',
      title: '复盘',
      description: '把这次学到的收回来：自测、回顾、总结，留下下次还能用的线索。',
      blocks: ['self-test', 'review', 'summary'],
    },
  ],
  blocks: [
    {
      id: 'overview',
      title: '总览',
      description: '先看全貌：这几段材料在讲什么。',
      interaction: 'tell',
      weight: 1,
      instruction: '用几句话说明这部分内容讲什么，重点在哪里。不要展开细节。',
    },
    {
      id: 'goal',
      title: '定目标',
      description: '把这次想解决的问题说清楚。',
      interaction: 'dialog',
      weight: 1,
      maxRounds: 1,
      opening: '先说说你希望通过「{focus}」达到什么？不用完整，想到哪说到哪。',
      instruction:
        '帮学习者把目标说具体：他要用这个知识做什么、做到什么程度、哪里最没底。只追问，不替他定目标。目标清楚后，用一句话复述给他确认。',
    },
    {
      id: 'map',
      title: '画地图',
      description: '把主题拆成几个部分，先看见结构。',
      interaction: 'tell',
      weight: 1,
      instruction:
        '用简短的分点列出这个主题的几个部分，以及它们之间的关系。每点不超过一句话，不要展开论证。',
    },
    {
      id: 'explain',
      title: '解释',
      description: '把关键概念讲明白，包括依据和边界。',
      interaction: 'tell',
      weight: 2,
      instruction: '用简洁的解释讲清楚重点：讲清结论，也说明依据，不要写成论文。可以用小标题分段。',
    },
    {
      id: 'example',
      title: '举例',
      description: '用一个具体例子把抽象说法落地。',
      interaction: 'tell',
      weight: 1,
      instruction:
        '给一个和材料直接相关的具体例子，说明它对应哪个说法。例子要短，不要把例子讲成第二个概念。',
    },
    {
      id: 'compare',
      title: '比较',
      description: '和相近的概念放在一起，看边界在哪。',
      interaction: 'dialog',
      weight: 2,
      maxRounds: 2,
      opening: '「{focus}」和它相近的概念有什么不同？先说一个你想到的。',
      instruction:
        '让学习者先说自己看到的区别，再补充材料里的边界。指出相同点和不同点，不要只列定义。学习者说不清时，给一个最小提示。',
    },
    {
      id: 'analogy',
      title: '打个比方',
      description: '用日常经验解释它像什么、哪里不像。',
      interaction: 'tell',
      weight: 1,
      instruction:
        '用一个日常类比解释这个说法，并明确类比在哪里成立、在哪里会失效。不要把类比当成证据。',
    },
    {
      id: 'check',
      title: '快速检查',
      description: '一两道小题，看刚才的讲解有没有接住。',
      interaction: 'practice',
      weight: 1,
      kinds: ['choice', 'cloze'],
    },
    {
      id: 'cloze',
      title: '填空',
      description: '把关键句挖空，回忆准确的词。',
      interaction: 'practice',
      weight: 1,
      kinds: ['cloze'],
    },
    {
      id: 'practice',
      title: '练习',
      description: '用一道完整的题把知识用出来。',
      interaction: 'practice',
      weight: 2,
      kinds: ['short', 'choice'],
    },
    {
      id: 'apply',
      title: '用一次',
      description: '换一个场景，看能不能迁移过去。',
      interaction: 'practice',
      weight: 2,
      kinds: ['short'],
    },
    {
      id: 'spot-error',
      title: '找错',
      description: '看一段有问题的说法，指出错在哪里。',
      interaction: 'practice',
      weight: 2,
      kinds: ['short', 'choice'],
    },
    {
      id: 'retell',
      title: '复述',
      description: '不看材料，用自己的话说一遍。',
      interaction: 'dialog',
      weight: 2,
      maxRounds: 3,
      opening: '先别看材料，用你自己的话说说「{focus}」是怎么回事。说错也没关系。',
      instruction:
        '学习者刚说了自己的理解。先指出说对的地方，再指出和材料不符或漏掉的地方并给出依据，最后提一个追问。直接问，不要说明你在追问。不要把答案全说出来。',
    },
    {
      id: 'probe',
      title: '追问',
      description: '用一个具体情境追到理解的边上。',
      interaction: 'dialog',
      weight: 2,
      maxRounds: 3,
      opening: '围绕「{focus}」，举一个例子或想一个如果……会怎样？',
      instruction:
        '检查学习者的例子或假设是否符合材料，指出依据。如果例子不成立，说明哪里不对，再追问一次。直接问，不要绕弯子。',
    },
    {
      id: 'reflect',
      title: '反思',
      description: '回头看：哪里变了，哪里还没懂。',
      interaction: 'dialog',
      weight: 1,
      maxRounds: 1,
      opening: '回头看「{focus}」，你原来的想法哪里变了？现在还有什么没弄懂？',
      instruction: '接住学习者的回顾，指出值得回看材料的地方，引用原文。不要逼问。',
    },
    {
      id: 'teach',
      title: '教回去',
      description: '把它讲给一个没学过的人听。',
      interaction: 'dialog',
      weight: 2,
      maxRounds: 2,
      opening: '假设我是没学过的人，把「{focus}」讲给我听。你会怎么开头？',
      instruction:
        '扮演一个认真但不懂的听众。学习者讲得跳跃时，问一个具体问题；讲得清楚时，指出他哪里讲得好。不要替他讲。',
    },
    {
      id: 'connect',
      title: '连起来',
      description: '把它接到已经会的东西上。',
      interaction: 'dialog',
      weight: 2,
      maxRounds: 2,
      opening: '「{focus}」和你已经会的什么有联系？说一个具体的连接。',
      instruction:
        '让学习者说出旧知识和新知识的连接。检查这个连接是否被材料支持，指出依据；如果只是表面相似，说明边界。',
    },
    {
      id: 'question',
      title: '提问',
      description: '把还没想通的地方变成好问题。',
      interaction: 'dialog',
      weight: 1,
      maxRounds: 2,
      opening: '关于「{focus}」，你有哪些还没想通的问题？先提一个。',
      instruction:
        '接住学习者的问题，不急着回答。帮他把问题说具体；如果材料里有直接依据，引用原文；没有就说明材料没说。',
    },
    {
      id: 'self-test',
      title: '自测',
      description: '合上材料，自己出一两道题。',
      interaction: 'practice',
      weight: 1,
      kinds: ['short', 'choice'],
    },
    {
      id: 'review',
      title: '回顾',
      description: '把最容易忘的地方再看一眼。',
      interaction: 'dialog',
      weight: 1,
      maxRounds: 1,
      opening: '回顾「{focus}」，你觉得哪里最容易忘？为什么？',
      instruction: '接住学习者的回顾，指出材料里最值得再看的一处，引用原文。不要重新讲一遍。',
    },
    {
      id: 'summary',
      title: '总结',
      description: '把这次学到的收成几句话。',
      interaction: 'report',
      weight: 1,
    },
  ],
  workflows: [
    {
      id: 'speedrun',
      title: '速通',
      description: '时间紧的时候用。短讲、快检查，跳过已经确认理解的内容。',
      opening: ['overview'],
      perFocus: ['explain', 'check'],
      closing: ['summary'],
      minutesPerFocus: 15,
      skipsUnderstood: true,
    },
    {
      id: 'deep',
      title: '深入',
      description: '想把事弄明白时用。先讲、再追问，并通过追问和练习把理解留下来。',
      opening: ['overview'],
      perFocus: ['retell', 'probe', 'practice'],
      closing: ['reflect', 'summary'],
      minutesPerFocus: 30,
      skipsUnderstood: false,
    },
  ],
}

const INTERACTIONS: readonly Interaction[] = ['tell', 'dialog', 'practice', 'report']

/** What is wrong with a library, so a mistake in it is refused at start rather than found halfway through a plan. */
export function libraryProblems(library: Library): readonly string[] {
  const problems: string[] = []
  const known = new Set(library.blocks.map((block) => block.id))
  if (known.size !== library.blocks.length) problems.push('two blocks share an id')
  for (const block of library.blocks) {
    if (!INTERACTIONS.includes(block.interaction)) {
      problems.push(`block "${block.id}" has unknown interaction "${String(block.interaction)}"`)
    }
    if (!(block.weight > 0)) problems.push(`block "${block.id}" needs a positive weight`)
    if (block.interaction === 'dialog' && block.opening === undefined) {
      problems.push(`dialog "${block.id}" needs an opening`)
    }
    if (block.interaction === 'dialog' && !((block.maxRounds ?? 0) > 0)) {
      // No block may keep asking for ever (PRD G2.4).
      problems.push(`dialog "${block.id}" needs a positive maxRounds`)
    }
  }
  const layerIds = new Set<string>()
  const inLayer = new Map<string, string>()
  for (const layer of library.layers ?? []) {
    if (layerIds.has(layer.id)) problems.push(`two layers share an id "${layer.id}"`)
    layerIds.add(layer.id)
    if (layer.blocks.length === 0) problems.push(`layer "${layer.id}" is empty`)
    for (const id of layer.blocks) {
      if (!known.has(id)) problems.push(`layer "${layer.id}" names unknown block "${id}"`)
      const already = inLayer.get(id)
      if (already !== undefined) {
        problems.push(`block "${id}" is in both "${already}" and "${layer.id}"`)
      } else {
        inLayer.set(id, layer.id)
      }
    }
  }
  if (library.layers !== undefined) {
    for (const block of library.blocks) {
      if (!inLayer.has(block.id)) problems.push(`block "${block.id}" is in no layer`)
    }
  }
  for (const workflow of library.workflows) {
    for (const id of [...workflow.opening, ...workflow.perFocus, ...workflow.closing]) {
      if (!known.has(id)) problems.push(`workflow "${workflow.id}" names unknown block "${id}"`)
    }
    if (!(workflow.minutesPerFocus > 0)) {
      problems.push(`workflow "${workflow.id}" needs positive minutesPerFocus`)
    }
  }
  return problems
}
