import { useEffect, useMemo, useState } from 'react'

export interface PickerItem {
  readonly id: string
  readonly label: string
  readonly note?: string
  readonly run?: () => void
}

interface Trigger {
  readonly mark: '#' | '@' | '/'
  readonly query: string
  readonly start: number
}

/** The last trigger word before the caret: `#` skills, `@` references, `/` commands. */
function triggerOf(value: string, caret: number): Trigger | undefined {
  const before = value.slice(0, caret)
  const match = /(?:^|\s)([#@/])([^\s#@/]*)$/u.exec(before)
  if (match === null || match.index === undefined) return undefined
  return {
    mark: match[1] as Trigger['mark'],
    query: match[2] ?? '',
    start: caret - (match[2] ?? '').length,
  }
}

/**
 * One picker for the three ways of addressing the agent from the composer. It uses the shared controls so the
 * composer reads like the rest of the product; the marks themselves are the pi agent's vocabulary.
 */
export function ComposerMenu(props: {
  readonly value: string
  readonly caret: number
  readonly skills: readonly PickerItem[]
  readonly references: readonly PickerItem[]
  readonly commands: readonly PickerItem[]
  readonly onPick: (text: string, item: PickerItem) => void
  /** The id of the option a screen reader should treat as active, or undefined when the menu is closed. */
  readonly onActive: (id: string | undefined) => void
}) {
  const trigger = useMemo(() => triggerOf(props.value, props.caret), [props.value, props.caret])
  const items =
    trigger === undefined
      ? []
      : trigger.mark === '#'
        ? props.skills
        : trigger.mark === '@'
          ? props.references
          : props.commands
  const shown = items
    .filter((item) => item.label.toLowerCase().includes(trigger?.query.toLowerCase() ?? ''))
    .slice(0, 8)
  const [active, setActive] = useState(0)

  useEffect(() => setActive(0), [trigger?.mark, trigger?.query])

  useEffect(() => {
    if (trigger === undefined || shown.length === 0) {
      props.onActive(undefined)
      return
    }
    props.onActive(`composer-option-${active}`)
  }, [trigger, shown.length, active, props.onActive])

  useEffect(() => {
    if (trigger === undefined || shown.length === 0) return
    const keydown = (event: KeyboardEvent): void => {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        event.stopPropagation()
        setActive((at) => (at + 1) % shown.length)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        event.stopPropagation()
        setActive((at) => (at - 1 + shown.length) % shown.length)
        return
      }
      if (event.key === 'Enter') {
        const item = shown[active]
        if (item === undefined) return
        event.preventDefault()
        event.stopPropagation()
        if (trigger.mark === '/') {
          props.onPick(props.value.slice(0, trigger.start - 1), item)
          return
        }
        const mark = trigger.mark === '#' ? `#${item.id}` : `@${item.label}`
        props.onPick(`${props.value.slice(0, trigger.start - 1)}${mark} `, item)
      }
    }
    document.addEventListener('keydown', keydown, true)
    return () => document.removeEventListener('keydown', keydown, true)
  }, [trigger, shown, active, props])

  if (trigger === undefined || shown.length === 0) return null

  return (
    <div id="composer-menu" className="composer-menu ui-sheet" role="listbox" aria-label="选择">
      <div className="composer-menu-head">
        <span className="ui-tag">{trigger.mark}</span>
        <span>{trigger.mark === '#' ? '技能' : trigger.mark === '@' ? '引用' : '命令'}</span>
      </div>
      {shown.map((item, index) => (
        <button
          key={item.id}
          id={`composer-option-${index}`}
          type="button"
          role="option"
          aria-selected={index === active}
          className="ui-list-row composer-menu-row"
          data-active={index === active ? 'true' : undefined}
          onMouseEnter={() => setActive(index)}
          onMouseDown={(event) => {
            event.preventDefault()
            if (trigger.mark === '/') {
              props.onPick(props.value.slice(0, trigger.start - 1), item)
              return
            }
            const mark = trigger.mark === '#' ? `#${item.id}` : `@${item.label}`
            props.onPick(`${props.value.slice(0, trigger.start - 1)}${mark} `, item)
          }}
        >
          <span>{trigger.mark === '/' ? `/${item.id}` : item.label}</span>
          {item.note !== undefined && <small>{item.note}</small>}
        </button>
      ))}
    </div>
  )
}
