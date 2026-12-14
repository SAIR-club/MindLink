import { useState } from 'react'
import { api, type QuizResult, type QuizRound } from './api.js'
import { QuestionForm } from './Learning.js'
import { MarkdownPreview, messageOf } from './Turns.js'

/**
 * Going back over what the person confirmed: one question on each item, from the material it was learned from. An
 * answer is evidence only. It marks an item as worth another look and never changes what the person holds.
 */
export function QuizPanel(props: {
  space: string
  /** Without a model only blanks can be asked, and they are checked against the quote. */
  simulated: boolean
  shaky: number
  onAnswered: () => void
}) {
  const [round, setRound] = useState<QuizRound>()
  const [index, setIndex] = useState(0)
  const [result, setResult] = useState<QuizResult>()
  const [working, setWorking] = useState(false)
  const [note, setNote] = useState<string>()

  const start = (only?: 'shaky'): void => {
    setWorking(true)
    setNote(undefined)
    api
      .startQuiz(props.space, {
        ...(only === undefined ? {} : { only }),
        kinds: props.simulated ? ['cloze'] : ['choice', 'cloze', 'short'],
      })
      .then((started) => {
        setRound(started)
        setIndex(0)
        setResult(undefined)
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
    setResult(undefined)
    setIndex((at) => at + 1)
  }

  if (round === undefined || current === undefined) {
    return (
      <div className="quiz">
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
          <p className="decisions">
            <button type="button" onClick={next}>
              {index + 1 < round.questions.length ? '下一题' : '结束'}
            </button>
          </p>
        </div>
      )}
      {note !== undefined && <p className="hint">{note}</p>}
    </section>
  )
}

const outcomeOf = (result: QuizResult): string =>
  result.correct === true || result.estimate === 'correct'
    ? 'correct'
    : result.correct === false || result.estimate !== undefined
      ? 'shaky'
      : 'unjudged'
