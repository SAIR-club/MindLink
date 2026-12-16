import { useState, type FormEvent } from 'react'
import type { Plan, PlanProposal, WorkflowInfo } from './api.js'

/** Plans in the shelf beside every page, apart from the plan page so the shelf does not load it. */
export function PlanShelf(props: {
  plans: readonly Plan[]
  current: string | undefined
  workflows: readonly WorkflowInfo[]
  hasMaterial: boolean
  archived: boolean
  guard: (work: () => Promise<unknown>) => void
  onCreate: (topic: string, minutes: number, workflow: string) => Promise<PlanProposal>
  onCreated: (plan: Plan, notice?: string) => void
  onSelect: (id: string) => void
}) {
  const { workflows } = props
  const [topic, setTopic] = useState('')
  const [minutes, setMinutes] = useState('60')
  const [workflow, setWorkflow] = useState('speedrun')
  const [creating, setCreating] = useState(false)
  // The form waits behind a link, so the sidebar stays a list of conversations.
  const [adding, setAdding] = useState(false)
  const chosen = workflows.find((candidate) => candidate.id === workflow)

  const create = (event: FormEvent): void => {
    event.preventDefault()
    const wanted = topic.trim()
    if (wanted === '' || creating) return
    setCreating(true)
    props.guard(async () => {
      try {
        const { plan, notice } = await props.onCreate(wanted, Number(minutes), workflow)
        setTopic('')
        setAdding(false)
        props.onCreated(plan, notice)
      } finally {
        setCreating(false)
      }
    })
  }

  return (
    <section className="plan-shelf">
      {props.plans.length > 0 && <h2>学习计划</h2>}
      <ul className="list">
        {props.plans.map((plan) => (
          <li key={plan.id}>
            <button
              type="button"
              className="row"
              aria-current={plan.id === props.current}
              onClick={() => props.onSelect(plan.id)}
            >
              {plan.topic}
              {plan.origin === 'host' && '（Agent 带领）'}
              {plan.status === 'paused' && '（已暂停）'}
              {plan.status === 'done' && '（已结束）'}
            </button>
          </li>
        ))}
      </ul>
      {!props.hasMaterial || props.archived ? (
        props.plans.length > 0 ? null : (
          <p className="hint">上传材料后，可以生成学习计划。</p>
        )
      ) : !adding ? (
        <button type="button" className="link" onClick={() => setAdding(true)}>
          新建学习计划
        </button>
      ) : (
        <form className="plan-form" onSubmit={create}>
          <input
            className="ui-input"
            aria-label="想学什么"
            placeholder="想学什么"
            value={topic}
            onChange={(event) => setTopic(event.target.value)}
          />
          <label className="minutes">
            可用时间
            <input
              className="ui-input"
              type="number"
              min={5}
              max={600}
              value={minutes}
              onChange={(event) => setMinutes(event.target.value)}
            />
            分钟
          </label>
          <fieldset className="modes">
            <legend className="visually-hidden">学习方式</legend>
            {workflows.map((candidate) => (
              <label key={candidate.id}>
                <input
                  type="radio"
                  name="workflow"
                  checked={candidate.id === workflow}
                  onChange={() => setWorkflow(candidate.id)}
                />
                {candidate.title}
              </label>
            ))}
          </fieldset>
          {chosen !== undefined && <p className="hint">{chosen.description}</p>}
          <p className="plan-form-actions">
            <button
              type="submit"
              className="ui-button"
              data-variant="primary"
              disabled={creating || topic.trim() === ''}
            >
              {creating ? '正在拟计划…' : '生成计划'}
            </button>
            <button type="button" className="link" onClick={() => setAdding(false)}>
              取消
            </button>
          </p>
        </form>
      )}
    </section>
  )
}
