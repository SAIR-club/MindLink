import { SimulatedModel } from './simulated-model.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addPerson, addToken, startService } from '@episteme/service'
import {
  ankiField,
  ankiTag,
  buildAnkiExport,
  ModelSettings,
  workbenchProfile,
  type AnkiExport,
  type Citation,
  type HeldNode,
  type Space,
} from '@mindlink/workbench'
import { expect, it } from 'vitest'
import { pageBody, rest } from './rest.js'

const quote = (text: string, page?: number): Citation => ({
  n: 1,
  materialId: 'm',
  title: '讲义 <一>',
  materialVersion: 1,
  start: 0,
  end: text.length,
  line: 1,
  ...(page === undefined ? {} : { page }),
  quote: text,
})

it('escapes fields for a tab-separated HTML import', () => {
  expect(ankiField('a\tb\nc\r\nd <b>&"#x')).toBe('a b<br>c<br>d &lt;b&gt;&amp;&quot;&#35;x')
  expect(ankiTag(' 机器 学习::期末 "A" ')).toBe('机器_学习_期末_A')
  expect(ankiTag('  ')).toBe('space')
})

it('writes one note per item with the header, sources, standing tags and a shaky-only filter', () => {
  const items = [
    {
      label: '注意力\t用点积',
      quotes: [quote('注意力用查询和键的点积。', 12)],
      status: 'shaky' as const,
      cloze: {
        kind: 'cloze' as const,
        prompt: '填空：注意力用查询和键的____。',
        answer: '点积',
        citation: quote('注意力用查询和键的点积。', 12),
      },
    },
    { label: '#损失\n反向传播', quotes: [], status: 'steady' as const },
  ]
  const all = buildAnkiExport({ spaceName: '机器 学习', items })
  expect(all.fileName).toBe('机器 学习-Anki.txt')
  expect(all.count).toBe(2)
  const lines = all.text.trimEnd().split('\n')
  expect(lines.slice(0, 4)).toEqual([
    '#separator:tab',
    '#html:true',
    '#deck:机器 学习',
    '#tags column:3',
  ])
  expect(lines).toHaveLength(6)
  for (const line of lines.slice(4)) expect(line.split('\t')).toHaveLength(3)
  expect(lines[4]!.split('\t')).toEqual([
    '注意力 用点积<br><br>填空：注意力用查询和键的____。',
    '答案：点积<br><br>注意力用查询和键的点积。<br>—— 《讲义 &lt;一&gt;》 第 12 页',
    '机器_学习 shaky',
  ])
  expect(lines[5]).toBe('&#35;损失<br>反向传播\t（这条理解没有引用材料原文）\t机器_学习 steady')

  // A slide's title follows its page.
  const onSlide = { ...quote('困惑度是平均交叉熵的指数。', 29), slide: '困惑度（Perplexity）' }
  const slides = buildAnkiExport({
    spaceName: '期末',
    items: [{ label: '困惑度', quotes: [onSlide], status: 'shaky' as const }],
  })
  expect(slides.text).toContain('—— 《讲义 &lt;一&gt;》 第 29 页 · 困惑度（Perplexity）')

  const shaky = buildAnkiExport({ spaceName: '机器 学习', items, onlyShaky: true })
  expect(shaky.count).toBe(1)
  expect(shaky.text).toContain('注意力')
  expect(shaky.text).not.toContain('损失')
})

it('exports only the person’s own confirmed items in the space, with their standing', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mindlink-export-anki-'))
  const users = join(directory, 'users.json')
  const lin = await addPerson(users, '林')
  const wei = await addPerson(users, '魏')
  const linToken = await addToken(users, lin, 'human', 'workbench')
  const weiToken = await addToken(users, wei, 'human', 'workbench')
  const service = await startService({
    graph: join(directory, 'graph.db'),
    port: 0,
    profile: workbenchProfile({ model: new SimulatedModel() }),
    mode: 'shared',
    users,
    publicOrigin: 'https://workbench.example.edu',
    sharing: true,
    embeddings: false,
  })
  try {
    const scene = '/scene/workbench'
    const call = <T>(path: string, body?: unknown, token = weiToken) =>
      pageBody<T>({ ...service, humanToken: token }, path, body)
    const newSpace = async (name: string, token = weiToken) =>
      (await call<{ space: Space }>(`${scene}/spaces`, { name }, token)).space.id
    const space = await newSpace('期末复习')
    const foreignSpace = await newSpace('林的空间', linToken)
    const direct = async (where: string, label: string, token?: string) =>
      (
        await call<{ node: HeldNode }>(
          '/nodes',
          { scope: `workbench:${where}`, label, kind: 'claim' },
          token,
        )
      ).node.nodeId
    const foreign = await direct(foreignSpace, '别人发布并被引用的理解', linToken)
    const { publication } = await call<{ publication: { id: string } }>(
      '/publications',
      { root: foreign },
      linToken,
    )
    await call(`/publications/${publication.id}/adopt`, {
      node: foreign,
      dimensions: { confidence: 'medium' },
    })
    await call(`${scene}/sharing/cite`, { space, node: foreign, publication: publication.id })

    await call(`${scene}/materials`, {
      space,
      fileName: '笔记.md',
      contentBase64: Buffer.from(
        '# 注意力\n\n注意力用查询和键的点积决定权重。\n\n# 训练\n\n训练循环要算交叉熵损失再反向传播。',
      ).toString('base64'),
    })
    async function offer(question: string) {
      const { thread, turn } = await call<{ thread: string; turn: string }>(`${scene}/ask`, {
        space,
        question,
      })
      const { suggestions } = await call<{ suggestions: readonly { id: string }[] }>(
        `${scene}/candidates/turn`,
        { space, thread, turn },
      )
      return suggestions[0]!.id
    }
    await call('/suggestions/decide', {
      id: await offer('注意力看查询和键有多相似'),
      action: 'accept',
    })
    await call('/suggestions/decide', {
      id: await offer('训练循环要算交叉熵损失再反向传播'),
      action: 'accept',
    })
    await offer('这条仍然在等待确认')

    // One wrong answer makes an item shaky.
    const round = await call<{ questions: readonly { attempt: string; label: string }[] }>(
      `${scene}/quiz/start`,
      { space },
    )
    const asked = round.questions.find((each) => each.label.startsWith('注意力'))
    expect(asked).toBeDefined()
    await call(`${scene}/quiz/answer`, { attempt: asked!.attempt, response: '完全不对的词' })

    const all = await call<AnkiExport>(`${scene}/understanding/anki?space=${space}`)
    expect(all.fileName).toBe('期末复习-Anki.txt')
    expect(all.count).toBe(2)
    const notes = all.text.split('\n').filter((line) => line !== '' && !line.startsWith('#'))
    expect(notes.find((line) => line.startsWith('注意力'))).toMatch(
      // The back is the blank's sentence, not the whole passage from its heading.
      /^注意力[^\t]+\t答案：[^\t]+<br><br>注意力用查询和键的点积决定权重。<br>—— 《笔记\.md》\t期末复习 shaky$/u,
    )
    expect(notes.find((line) => line.startsWith('训练'))).toMatch(/\t期末复习 untested$/u)
    expect(all.text).not.toMatch(/等待确认|别人发布/u)

    const shaky = await call<AnkiExport>(`${scene}/understanding/anki?space=${space}&only=shaky`)
    expect(shaky.count).toBe(1)
    expect(shaky.text).not.toMatch(/^训练/mu)

    const forbidden = await rest(
      service.apiUrl,
      `${scene}/understanding/anki?space=${encodeURIComponent(foreignSpace)}`,
      undefined,
      weiToken,
    )
    expect(forbidden.body.code).toBe('unknown_space')
  } finally {
    await service.close()
    await rm(directory, { recursive: true, force: true })
  }
})

it('gives an item that quotes nothing the passage its quiz asks from, with no model set', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mindlink-export-anki-'))
  // No model on this computer: asking fails, so what the person confirms is their own words, quoting nothing.
  const model = await ModelSettings.open(join(directory, 'model.json'), undefined)
  const service = await startService({
    graph: join(directory, 'graph.db'),
    port: 0,
    profile: workbenchProfile({ model }),
  })
  try {
    const scene = '/scene/workbench'
    const call = <T>(path: string, body?: unknown) => pageBody<T>(service, path, body)
    const { space } = await call<{ space: Space }>(`${scene}/spaces`, { name: '期末复习' })
    await call(`${scene}/materials`, {
      space: space.id,
      fileName: '笔记.md',
      contentBase64: Buffer.from(
        '# 优化\n\n在估计动量和二次矩时，Adam算法使用偏差校正来调整缓慢的启动速度。\n',
      ).toString('base64'),
    })
    const { thread, turn } = await call<{ thread: string; turn: string }>(`${scene}/ask`, {
      space: space.id,
      question: 'Adam算法用偏差校正调整启动速度',
    })
    const { suggestions } = await call<{ suggestions: readonly { id: string }[] }>(
      `${scene}/candidates/turn`,
      { space: space.id, thread, turn },
    )
    await call('/suggestions/decide', { id: suggestions[0]!.id, action: 'accept' })

    const round = await call<{ questions: readonly { question: { prompt: string } }[] }>(
      `${scene}/quiz/start`,
      { space: space.id },
    )
    const prompt = round.questions[0]!.question.prompt
    const exported = await call<AnkiExport>(`${scene}/understanding/anki?space=${space.id}`)
    const [note] = exported.text.split('\n').filter((line) => line !== '' && !line.startsWith('#'))
    const [front, back] = note!.split('\t')
    // The same blank the quiz asked, with its answer and where it is in the material: not an empty back.
    expect(front).toBe(`Adam算法用偏差校正调整启动速度<br><br>${prompt}`)
    expect(back).toMatch(/^答案：[^<]+<br><br>.*偏差校正.*<br>—— 《笔记\.md》/u)
    expect(back).not.toContain('没有引用材料原文')
  } finally {
    await service.close()
    await rm(directory, { recursive: true, force: true })
  }
})
