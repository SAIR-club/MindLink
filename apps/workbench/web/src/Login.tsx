import { useState, type FormEvent } from 'react'
import { api } from './api.js'
import { DemoGraph } from './DemoGraph.js'
import { DEMO_ACTIVITY, DEMO_NODES, DEMO_PEOPLE, type DemoPerson } from './demo.js'
import { messageOf } from './turnLinks.js'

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

        <footer
          className="login-stage-foot"
          aria-label={`${DEMO_PEOPLE.length} 位参与者，${DEMO_NODES.length} 个共享节点。彩色的一笔代表一位参与者的确认。`}
        >
          <span className="login-fact" title={`${DEMO_PEOPLE.length} 位参与者`}>
            <UsersGlyph />
            {DEMO_PEOPLE.length}
          </span>
          <span className="login-fact" title={`${DEMO_NODES.length} 个共享节点`}>
            <NodesGlyph />
            {DEMO_NODES.length}
          </span>
          <span className="login-fact login-graph-key" title="彩色的一笔代表一位参与者的确认">
            <i aria-hidden="true" />
            <i aria-hidden="true" />
            <i aria-hidden="true" />
          </span>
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
              <span className="login-label">
                你的登录令牌
                <span
                  className="login-help"
                  role="img"
                  aria-label="令牌在添加你的时候生成，只显示一次。没有的话，请找运行这个课程服务的人要一个。"
                  title="令牌在添加你的时候生成，只显示一次。没有的话，请找运行这个课程服务的人要一个。"
                >
                  <InfoGlyph />
                </span>
              </span>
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
                <span className="login-label">
                  你的登录令牌
                  <span
                    className="login-help"
                    role="img"
                    aria-label="令牌在添加你的时候生成，只显示一次。没有的话，请找运行这个课程服务的人要一个。"
                    title="令牌在添加你的时候生成，只显示一次。没有的话，请找运行这个课程服务的人要一个。"
                  >
                    <InfoGlyph />
                  </span>
                </span>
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

        <footer
          className="login-panel-foot"
          aria-label="演示身份只保存在本机浏览器，不会改动图谱里的任何内容。数据留在这台服务上，每次确认都有来源。"
        >
          <span
            className="login-trust-icon"
            title="演示身份只保存在本机浏览器，不会改动图谱里的内容"
          >
            <LockGlyph />
          </span>
          <span className="login-trust-icon" title="数据留在这台服务上">
            <ServerGlyph />
          </span>
          <span className="login-trust-icon" title="每次确认都有来源">
            <LinkGlyph />
          </span>
        </footer>
      </aside>
    </div>
  )
}

function UsersGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="6" cy="5" r="2.3" stroke="currentColor" strokeWidth="1.2" />
      <path
        d="M2 13c.3-2.3 2-3.7 4-3.7s3.7 1.4 4 3.7M11 4.2a2.1 2.1 0 0 1 0 4.1M12 13c-.1-1.4-.6-2.5-1.4-3.2 2 .1 3.2 1.3 3.4 3.2"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </svg>
  )
}

function NodesGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="2.2" stroke="currentColor" strokeWidth="1.2" />
      <circle cx="3" cy="4" r="1.4" stroke="currentColor" strokeWidth="1.2" />
      <circle cx="13" cy="4" r="1.4" stroke="currentColor" strokeWidth="1.2" />
      <path
        d="M4.2 5.1 6.5 7M11.8 5.1 9.5 7M5.8 8.8 4 12M10.2 8.8 12 12"
        stroke="currentColor"
        strokeWidth="1.1"
      />
    </svg>
  )
}

function InfoGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="5.8" stroke="currentColor" strokeWidth="1.2" />
      <path d="M8 7.2v4M8 4.8v.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  )
}

function LockGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect
        x="3.2"
        y="7"
        width="9.6"
        height="6.2"
        rx="1.4"
        stroke="currentColor"
        strokeWidth="1.2"
      />
      <path d="M5.3 7V5.3a2.7 2.7 0 0 1 5.4 0V7" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  )
}

function ServerGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect
        x="2.8"
        y="3"
        width="10.4"
        height="4.2"
        rx="1"
        stroke="currentColor"
        strokeWidth="1.2"
      />
      <rect
        x="2.8"
        y="8.8"
        width="10.4"
        height="4.2"
        rx="1"
        stroke="currentColor"
        strokeWidth="1.2"
      />
      <path d="M5 5.1h.1M5 10.9h.1" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  )
}

function LinkGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M6.2 9.8 9.8 6.2M6.9 4.6l.9-.9a2.5 2.5 0 0 1 3.5 3.5l-.9.9M9.1 11.4l-.9.9a2.5 2.5 0 0 1-3.5-3.5l.9-.9"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </svg>
  )
}
