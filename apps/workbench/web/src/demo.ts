/**
 * Demonstration identities and the understanding they share.
 *
 * The workbench is one service on one graph. Until course accounts exist, these people let the page show what a
 * shared knowledge graph feels like: several hands adding to one network, each node traceable to a person.
 * Everything here is authored demo material, not a claim about a course or a real class.
 */

export interface DemoPerson {
  readonly id: string
  readonly name: string
  readonly role: string
  readonly field: string
  readonly color: string
  readonly soft: string
  readonly quote: string
  readonly stats: {
    readonly understanding: number
    readonly shared: number
    readonly spaces: number
  }
}

export interface DemoNode {
  readonly id: string
  readonly label: string
  /** Who first confirmed it. */
  readonly person: string
  /** Others who confirmed or cited it since, so several hands show on one node. */
  readonly also?: readonly string[]
  /** The space the understanding lives in, for the detail card. */
  readonly space: string
  /** The day it was first confirmed, as month-day: the drawing grows along these. */
  readonly day: string
  /** The person's own words for it. */
  readonly words: string
}

export interface DemoEdge {
  readonly from: string
  readonly to: string
  readonly kind: 'supports' | 'contradicts' | 'evolves' | 'belongs'
}

export const DEMO_PEOPLE: readonly DemoPerson[] = [
  {
    id: 'lin',
    name: '林知远',
    role: '计算机科学 · 大三',
    field: '在学具身智能',
    color: '#13998f',
    soft: '#d9f4ef',
    quote: '世界模型不是预测下一个词，是预测下一步会发生什么。',
    stats: { understanding: 18, shared: 4, spaces: 2 },
  },
  {
    id: 'chen',
    name: '陈以宁',
    role: '认知科学 · 大二',
    field: '在学机器学习基础',
    color: '#a2600a',
    soft: '#fbf2e3',
    quote: '预测编码先解释大脑，再反过来解释模型。',
    stats: { understanding: 12, shared: 3, spaces: 1 },
  },
  {
    id: 'zhou',
    name: '周明睿',
    role: '课程助教',
    field: '在整理课程答疑',
    color: '#6652c8',
    soft: '#ece8fb',
    quote: '策略梯度卡住时，先回去看奖励是怎么定义的。',
    stats: { understanding: 26, shared: 9, spaces: 3 },
  },
  {
    id: 'su',
    name: '苏老师',
    role: '课程教师',
    field: '在看本周共享理解',
    color: '#2f6fbf',
    soft: '#e4eefb',
    quote: '这张图能看出同学们在哪一步掉队。',
    stats: { understanding: 8, shared: 6, spaces: 1 },
  },
]

/** In the order the four spaces are drawn, top to bottom. */
export const DEMO_SPACES: readonly string[] = ['具身智能', '机器学习基础', '课程答疑', '课程设计']

export const DEMO_NODES: readonly DemoNode[] = [
  {
    id: 'predictive',
    label: '预测编码',
    person: 'chen',
    space: '机器学习基础',
    day: '11-10',
    words: '大脑一直在猜下一刻会看到什么，只把猜错的部分往上传。',
  },
  {
    id: 'free-energy',
    label: '自由能原理',
    person: 'chen',
    space: '机器学习基础',
    day: '11-11',
    words: '生物体在减少“意外”，预测编码是它的一种实现方式。',
  },
  {
    id: 'world-model',
    label: '世界模型',
    person: 'lin',
    also: ['chen'],
    space: '具身智能',
    day: '11-12',
    words: '世界模型不是预测下一个词，是预测下一步会发生什么。',
  },
  {
    id: 'embodied',
    label: '具身智能',
    person: 'lin',
    space: '具身智能',
    day: '11-14',
    words: '智能要在身体和环境的来回里长出来，不只在文本里。',
  },
  {
    id: 'representation',
    label: '表征学习',
    person: 'chen',
    space: '机器学习基础',
    day: '11-16',
    words: '好的表征让下游任务变简单，预测得准是一个信号。',
  },
  {
    id: 'generalize',
    label: '泛化',
    person: 'chen',
    space: '机器学习基础',
    day: '11-18',
    words: '表征抓住的是规律而不是样本，才谈得上泛化。',
  },
  {
    id: 'self-improve',
    label: '自我改进',
    person: 'lin',
    space: '具身智能',
    day: '11-20',
    words: '能用世界模型在脑子里试错，才能不靠人教也变好。',
  },
  {
    id: 'goal',
    label: '课程目标',
    person: 'su',
    space: '课程设计',
    day: '11-21',
    words: '本周要能说清楚：为什么预测能力不等于理解。',
  },
  {
    id: 'policy',
    label: '策略梯度',
    person: 'zhou',
    space: '课程答疑',
    day: '11-23',
    words: '策略梯度卡住时，先回去看奖励是怎么定义的。',
  },
  {
    id: 'feedback',
    label: '人类反馈',
    person: 'zhou',
    space: '课程答疑',
    day: '11-25',
    words: '人类反馈补的是奖励里说不清的那部分偏好。',
  },
  {
    id: 'assessment',
    label: '评估',
    person: 'su',
    space: '课程设计',
    day: '11-27',
    words: '评估要看同学能不能把具身的例子讲回到课程目标上。',
  },
  {
    id: 'reward',
    label: '奖励建模',
    person: 'zhou',
    space: '课程答疑',
    day: '11-30',
    words: '奖励模型学的是人更喜欢哪一个，不是哪一个对。',
  },
]

export interface DemoActivity {
  readonly person: string
  readonly text: string
  readonly at: string
}

export const DEMO_ACTIVITY: readonly DemoActivity[] = [
  { person: 'zhou', text: '在「课程答疑」里确认了「奖励建模」', at: '刚刚' },
  { person: 'chen', text: '引用了林知远的「世界模型」', at: '12 分钟前' },
  { person: 'su', text: '把「评估」连到了课程目标上', at: '今天 09:40' },
]

export const DEMO_EDGES: readonly DemoEdge[] = [
  { from: 'world-model', to: 'embodied', kind: 'supports' },
  { from: 'predictive', to: 'world-model', kind: 'supports' },
  { from: 'free-energy', to: 'predictive', kind: 'supports' },
  { from: 'representation', to: 'predictive', kind: 'supports' },
  { from: 'representation', to: 'generalize', kind: 'supports' },
  { from: 'embodied', to: 'self-improve', kind: 'evolves' },
  { from: 'self-improve', to: 'policy', kind: 'contradicts' },
  { from: 'policy', to: 'feedback', kind: 'supports' },
  { from: 'feedback', to: 'reward', kind: 'supports' },
  { from: 'goal', to: 'assessment', kind: 'supports' },
  { from: 'assessment', to: 'embodied', kind: 'belongs' },
]

const DEMO_KEY = 'workbench.demo-person'

export function demoPerson(id: string | undefined): DemoPerson | undefined {
  return id === undefined ? undefined : DEMO_PEOPLE.find((person) => person.id === id)
}

/** The demonstration identity this browser last chose, if it still names someone in the list. */
export function keptDemoPerson(): DemoPerson | undefined {
  try {
    return demoPerson(localStorage.getItem(DEMO_KEY) ?? undefined)
  } catch {
    return undefined
  }
}

export function keepDemoPerson(person: DemoPerson | undefined): void {
  try {
    if (person === undefined) localStorage.removeItem(DEMO_KEY)
    else localStorage.setItem(DEMO_KEY, person.id)
  } catch {
    // Only a convenience: the login page returns next time.
  }
}

/** Nodes this person contributed to, first or since, for highlighting one hand in the shared drawing. */
export function demoNodesOf(person: string | undefined): ReadonlySet<string> {
  return new Set(
    person === undefined
      ? []
      : DEMO_NODES.filter(
          (node) => node.person === person || node.also?.includes(person) === true,
        ).map((node) => node.id),
  )
}
