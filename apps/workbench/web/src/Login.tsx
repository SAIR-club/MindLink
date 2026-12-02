import { useState, type FormEvent } from 'react'
import { api } from './api.js'
import { DemoGraph } from './DemoGraph.js'
import { DEMO_ACTIVITY, DEMO_NODES, DEMO_PEOPLE, type DemoPerson } from './demo.js'
import { messageOf } from './Turns.js'

/**
 * The way into a shared space: a demonstration of whose understanding is whose on the left, and the people who
 * hold it on the right. Course accounts sign in with a token; on one person's own machine the demo identities let
 * the same page be shown without a service account.
 */
export function LoginPage(props: {
  readonly mode: 'local' | 'shared'
  readonly current?: DemoPerson | undefined
  readonly onDemo?: (person: DemoPerson) => void
  readonly onSignedIn: () => void
  readonly onCancel?: (() => void) | undefined
  readonly onSignOut?: (() => void) | undefined
  readonly notice?: string | undefined
}) {
  const [active, setActive] = useState<string>()
  const [token, setToken] = useState('')
  const [note, setNote] = useState<string>()
  const [busy, setBusy] = useState(false)

  const submit = (event: FormEvent): void => {
    event.preventDefault()
    setNote(undefined)
    setBusy(true)
    api
      .signIn(token.trim())
      .then(() => props.onSignedIn())
      .catch((error: unknown) => setNote(messageOf(error)))
      .finally(() => setBusy(false))
  }

  return (
    <div className="login-page">
      <section className="login-stage" aria-labelledby="login-heading">
        <header className="login-brand">
          <span className="wordmark login-wordmark">
            <img src="./icon.svg" alt="" />
            MindLink
          </span>
          <span className="ui-tag login-badge">共享知识图谱</span>
        </header>

        <div className="login-intro">
          <h1 id="login-heading">
            让每个人的理解，
            <br />
            连成一张共享的网。
          </h1>
          <p>
            每一次提问与确认，都留在这张可追溯的图谱里。谁提出、从哪里来、后来又被谁接着想下去。
          </p>
        </div>

        <div className="login-visual">
          <DemoGraph activePerson={active} compact />
        </div>

        <footer className="login-stage-foot">
          <span>
            <i aria-hidden="true" />
            {DEMO_PEOPLE.length} 位参与者 · {DEMO_NODES.length} 个共享节点 · 正在生长
          </span>
          <p>演示图谱：彩色的一笔，代表一位参与者的确认。</p>
        </footer>
      </section>

      <aside className="login-panel ui-sheet" aria-label="登录">
        <div className="login-panel-top">
          <span className="wordmark login-panel-brand">
            <img src="./icon.svg" alt="" />
            MindLink
          </span>
          {props.onCancel !== undefined && (
            <button type="button" className="login-back" onClick={props.onCancel}>
              返回工作台 <span aria-hidden="true">→</span>
            </button>
          )}
          <h2>{props.mode === 'local' ? '进入共同学习空间' : '登录你的学习空间'}</h2>
          <p className="login-sub">
            {props.mode === 'local'
              ? '选择一个演示身份，看看同一张图谱如何在不同的人之间生长。身份只改变页面上的称呼。'
              : '输入添加你时生成的登录令牌。登录后，你只会看到你有权查看的空间与共享成果。'}
          </p>
        </div>

        {props.mode === 'local' && props.onDemo !== undefined ? (
          <ul className="login-people" aria-label="演示身份">
            {DEMO_PEOPLE.map((person) => (
              <li key={person.id}>
                <button
                  type="button"
                  className="login-person"
                  data-current={props.current?.id === person.id ? '' : undefined}
                  onMouseEnter={() => setActive(person.id)}
                  onMouseLeave={() => setActive(undefined)}
                  onFocus={() => setActive(person.id)}
                  onBlur={() => setActive(undefined)}
                  onClick={() => props.onDemo?.(person)}
                >
                  <span
                    className="login-avatar"
                    style={{ background: person.soft, color: person.color }}
                  >
                    {person.name.slice(0, 1)}
                  </span>
                  <span className="login-person-main">
                    <strong>{person.name}</strong>
                    <span>
                      {person.role} · {person.field}
                    </span>
                  </span>
                  <span className="login-person-stats">
                    <b>{person.stats.shared}</b> 条共享
                  </span>
                  <span className="login-person-arrow" aria-hidden="true">
                    →
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <form className="login-token-form" onSubmit={submit}>
            <label>
              你的登录令牌
              <input
                className="ui-input"
                type="password"
                autoComplete="off"
                value={token}
                onChange={(event) => setToken(event.target.value)}
                placeholder="ep_…"
              />
            </label>
            {(note ?? props.notice) !== undefined && (
              <p className="login-note" role="alert">
                {note ?? props.notice}
              </p>
            )}
            <button
              className="login-submit ui-button"
              data-variant="primary"
              type="submit"
              disabled={busy || token.trim() === ''}
            >
              {busy ? '正在登录…' : '登录'}
            </button>
            <p className="login-token-hint">
              令牌在添加你的时候生成，只显示一次。没有的话，请找运行这个课程服务的人要一个。
            </p>
          </form>
        )}

        {props.mode === 'shared' && (
          <section className="login-promise" aria-label="登录后可以做什么">
            <h3>登录后</h3>
            <ul>
              <li>
                <strong>看见自己的来路</strong>
                <span>每条理解都能回到说它的那句话。</span>
              </li>
              <li>
                <strong>接住同学的分享</strong>
                <span>引用、分叉，原作者的原话不被改动。</span>
              </li>
              <li>
                <strong>在审阅里做决定</strong>
                <span>候选理解只有你确认后才写入图谱。</span>
              </li>
            </ul>
          </section>
        )}

        {props.mode === 'local' && (
          <section className="login-activity" aria-label="最近在共享">
            <h3>最近在共享</h3>
            <ul>
              {DEMO_ACTIVITY.map((entry) => {
                const person = DEMO_PEOPLE.find((candidate) => candidate.id === entry.person)
                return (
                  <li key={`${entry.person}-${entry.at}`}>
                    <span
                      className="login-activity-dot"
                      style={{ background: person?.soft, color: person?.color }}
                      aria-hidden="true"
                    >
                      {person?.name.slice(0, 1)}
                    </span>
                    <p>
                      <strong>{person?.name}</strong>
                      {entry.text}
                      <time>{entry.at}</time>
                    </p>
                  </li>
                )
              })}
            </ul>
          </section>
        )}

        {props.mode === 'local' && props.current !== undefined && props.onSignOut !== undefined && (
          <p className="login-signed-in">
            当前身份：{props.current.name}。{' '}
            <button type="button" className="login-link" onClick={props.onSignOut}>
              退出演示身份
            </button>
          </p>
        )}

        {props.mode === 'local' && props.onDemo !== undefined && (
          <details className="login-token">
            <summary>使用登录令牌进入</summary>
            <form onSubmit={submit}>
              <label>
                你的登录令牌
                <input
                  className="ui-input"
                  type="password"
                  autoComplete="off"
                  value={token}
                  onChange={(event) => setToken(event.target.value)}
                  placeholder="ep_…"
                />
              </label>
              {(note ?? props.notice) !== undefined && (
                <p className="login-note" role="alert">
                  {note ?? props.notice}
                </p>
              )}
              <button
                className="login-submit ui-button"
                data-variant="primary"
                type="submit"
                disabled={busy || token.trim() === ''}
              >
                {busy ? '正在登录…' : '登录'}
              </button>
            </form>
          </details>
        )}

        <footer className="login-panel-foot">
          <p>演示身份只保存在本机浏览器，不会改动图谱里的任何内容。</p>
          <p className="login-trust">
            数据留在这台服务上。<span aria-hidden="true">·</span> 每次确认都有来源。
          </p>
        </footer>
      </aside>
    </div>
  )
}
