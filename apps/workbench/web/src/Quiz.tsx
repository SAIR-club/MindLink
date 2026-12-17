import { useEffect, useRef, useState } from 'react'
import { api, type Citation, type PublicQuestion, type QuizResult, type QuizRound } from './api.js'
import { QuestionForm } from './Learning.js'
import { roundLine, roundSummary, type RoundEntry, type RoundSummary } from './quizRound.js'
import { MarkdownPreview, ReadAgain } from './Turns.js'
import { messageOf } from './turnLinks.js'

/**
 * Going back over what the person confirmed: one question on each item, from the material it was learned from. An
 * answer is evidence only. It marks an item as worth another look and never changes what the person holds.
 */
export function QuizPanel(props: {
  space: string
  /** Without a model only blanks can be asked, and they are checked against the quote. */
  simulated: boolean
  shaky: number
  /** The items of the one material the list is narrowed to, and which they are, as `《笔记.md》里的`. */
  scope?: { readonly which: string; readonly nodes: readonly string[] }
  /** An answer, or the person setting one aside, changed where an item stands. */
  onAnswered: () => void
  /** Opens the material beside the page at a passage. */
  onCite?: (citation: Citation) => void
}) {
  const [round, setRound] = useState<QuizRound>()
  const [index, setIndex] = useState(0)
  const [result, setResult] = useState<QuizResult>()
  // The person's say that the question itself was wrong: the answer then counts nowhere, and stays on record.
  const [disputed, setDisputed] = useState(false)
  const [working, setWorking] = useState(false)
  const [note, setNote] = useState<string>()
  // What became of each question so far, and, once the round is over, what went wrong in it.
  const [entries, setEntries] = useState<readonly RoundEntry[]>([])
  const [ended, setEnded] = useState<RoundSummary>()
  // Once an answer is judged, Enter or Space on the focused button moves on: no reaching for the mouse.
  const onward = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (result !== undefined) onward.current?.focus()
  }, [result])

  const start = (only?: 'shaky'): void => {
    setWorking(true)
    setNote(undefined)
    setEnded(undefined)
    setEntries([])
    api
      .startQuiz(props.space, {
        ...(only === undefined ? {} : { only }),
        ...(props.scope === undefined ? {} : { nodes: props.scope.nodes }),
        kinds: props.simulated ? ['cloze'] : ['choice', 'cloze', 'short'],
      })
      .then((started) => {
        setRound(started)
        setIndex(0)
        setResult(undefined)
        setDisputed(false)
        setNote(
          started.notice ??
            (started.questions.length === 0 ? '这些理解在材料里找不到可以出题的出处。' : undefined),
        )
      })
      .catch((error: unknown) => setNote(messageOf(error)))
      .finally(() => setWorking(false))
  }

  const current = round?.questions[index]
  const next = (): void => {
    if (round !== undefined && current !== undefined) {
      const all = [
        ...entries,
        { label: current.label, ...(result === undefined ? {} : { result }), disputed },
      ]
      if (index + 1 < round.questions.length) setEntries(all)
      else {
        setEntries([])
        setEnded(roundSummary(all))
      }
    }
    setResult(undefined)
    setDisputed(false)
    setIndex((at) => at + 1)
  }

  if (round === undefined || current === undefined) {
    return (
      <div className="quiz">
        {ended !== undefined && (
          <RoundEnd
            summary={ended}
            {...(props.onCite === undefined ? {} : { onCite: props.onCite })}
          />
        )}
        <p className="decisions">
          <button type="button" disabled={working} onClick={() => start()}>
            考考我
          </button>
          {props.shaky > 0 && (
            <button type="button" disabled={working} onClick={() => start('shaky')}>
              只考不稳的
            </button>
          )}
        </p>
        {props.scope !== undefined && <p className="hint">只考{props.scope.which}理解。</p>}
        {note !== undefined && <p className="hint">{note}</p>}
      </div>
    )
  }

  return (
    <section className="quiz" aria-label="练习">
      <ol className="quiz-dots" aria-label={`第 ${index + 1} 题，共 ${round.questions.length} 题`}>
        {round.questions.map((question, at) => (
          <li
            key={question.attempt}
            data-at={at < index ? 'done' : at === index ? 'now' : 'ahead'}
          />
        ))}
      </ol>
      <div className="quiz-about">
        <MarkdownPreview text={current.label} />
      </div>
      {result === undefined ? (
        <QuestionForm
          key={current.attempt}
          question={current.question}
          working={working}
          skipLabel="跳过这题"
          focusOnShow
          onSkip={next}
          onAnswer={(response) => {
            setWorking(true)
            setNote(undefined)
            api
              .answerQuiz(current.attempt, response)
              .then((answered) => {
                if (answered.failure !== undefined) {
                  setNote(answered.failure.message)
                  return
                }
                setResult(answered)
                props.onAnswered()
              })
              .catch((error: unknown) => setNote(messageOf(error)))
              .finally(() => setWorking(false))
          }}
        />
      ) : (
        <div className="quiz-result" data-outcome={outcomeOf(result)}>
          {result.verdict !== undefined && result.verdict !== '' && <p>{result.verdict}</p>}
          {result.feedback !== undefined && (
            <MarkdownPreview
              text={result.feedback.segments.map((segment) => segment.text).join('')}
            />
          )}
          {result.source !== undefined && (
            <ReadAgain
              source={result.source}
              {...(result.focus === undefined ? {} : { focus: result.focus })}
              {...(props.onCite === undefined ? {} : { onCite: props.onCite })}
            />
          )}
          {judged(result) && (
            <p className="hint dispute">
              {disputed && '你标记这道题有问题，不计入。'}
              <button
                type="button"
                className="link"
                disabled={working}
                onClick={() => {
                  setWorking(true)
                  setNote(undefined)
                  api
                    .disputeQuiz(current.attempt, !disputed)
                    .then(() => {
                      setDisputed(!disputed)
                      props.onAnswered()
                    })
                    .catch((error: unknown) => setNote(messageOf(error)))
                    .finally(() => setWorking(false))
                }}
              >
                {disputed ? '撤回标记' : '这道题有问题'}
              </button>
            </p>
          )}
          <p className="decisions">
            <button ref={onward} type="button" onClick={next}>
              {index + 1 < round.questions.length ? '下一题' : '结束'}
            </button>
          </p>
        </div>
      )}
      {note !== undefined && <p className="hint">{note}</p>}
      <p className="hint quiz-keys">{keysFor(current.question, result !== undefined)}</p>
    </section>
  )
}

/** The keys that work right now, shown only where there is a keyboard and a mouse (see style.css). */
const keysFor = (question: PublicQuestion, answered: boolean): string => {
  if (answered) return 'Enter 继续'
  const count = Math.min(question.options?.length ?? 0, 9)
  if (count > 0) return `1–${count} 或 A–${'ABCDEFGHI'.charAt(count - 1)} 选择 · Enter 提交`
  return question.kind === 'short' ? 'Enter 提交 · Shift+Enter 换行' : 'Enter 提交'
}

const judged = (result: QuizResult): boolean =>
  result.correct !== undefined || result.estimate !== undefined

const outcomeOf = (result: QuizResult): string =>
  result.correct === true || result.estimate === 'correct'
    ? 'correct'
    : result.correct === false || result.estimate !== undefined
      ? 'shaky'
      : 'unjudged'

/** The end of a round: how many were answered, and which went wrong or partly right, each with where to read. */
function RoundEnd(props: { summary: RoundSummary; onCite?: (citation: Citation) => void }) {
  const { summary, onCite } = props
  return (
    <section className="quiz-end" aria-label="这一轮">
      <p>{roundLine(summary)}</p>
      {summary.missed.length > 0 && (
        <ul>
          {summary.missed.map((miss, at) => (
            <li key={`${at}-${miss.label}`}>
              <div className="quiz-about">
                <MarkdownPreview text={miss.label} />
                <span className="hint">{miss.how === 'wrong' ? '答错' : '只对一部分'}</span>
              </div>
              {miss.source !== undefined && (
                <ReadAgain source={miss.source} {...(onCite === undefined ? {} : { onCite })} />
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
