/**
 * The sections a textbook or a lecture repeats in every chapter, known by their headings.
 *
 * Exercises, summaries and reference lists write a chapter's terms densely, so a search finds them for almost any
 * question about the chapter, yet an exercise asks rather than explains and a reference list names papers. The search
 * weighs them less, and the notes export folds them into their material rather than naming a topic after them.
 */

import { LIST_MARK } from './excerpt.js'

export type SectionKind = 'exercises' | 'summary' | 'references' | 'outline'

const WORDS: Readonly<Record<SectionKind, string>> = {
  exercises:
    '练习|练习题|习题|课后习题|课后练习|思考题|讨论|讨论题|exercises?|problems|problem set|questions|review questions|discussions?',
  summary: '小结|总结|本章小结|本节小结|summary|key takeaways|recap',
  references: '参考文献|参考资料|延伸阅读|references|bibliography|further reading',
  outline:
    '目录|大纲|提纲|课程大纲|本讲内容|本章内容|本节内容|本课内容|内容提要|内容概要|outline|agenda|contents|table of contents',
}

/** A heading's number before it (`8.3.5`, `1.`) or after it (`练习 2`, `习题（3）`) does not change its kind. */
const HEADING_OF = Object.fromEntries(
  Object.entries(WORDS).map(([kind, words]) => [
    kind,
    new RegExp(`^(?:\\d+(?:\\.\\d+)*\\.?\\s*)?(?:${words})(?:\\s*[(（]?\\d+[)）]?)?$`, 'iu'),
  ]),
) as Readonly<Record<SectionKind, RegExp>>

/** Words of a question that ask for such a section itself, so it is weighed as any other. */
const ASKED_FOR: Readonly<Record<SectionKind, RegExp>> = {
  exercises:
    /练习|习题|思考题|课后|题目|第\s*[一二三四五六七八九十百\d]+\s*[题问]|exercise|homework|problem\s*(?:set|\d)|question\s*\d/iu,
  summary: /小结|总结|概括|summary|summari[sz]e|recap|takeaway/iu,
  references: /参考文献|参考资料|文献|论文|出处|引用|reference|bibliograph|citation|\bcite|paper/iu,
  outline:
    /目录|大纲|提纲|哪几部分|哪些部分|讲了(?:哪些|什么)|(?:讲|章|节|课)(?:的|里|中)?(?:主要)?(?:内容|结构)|outline|agenda|syllabus|overview|table of contents/iu,
}

/** The kind of section a heading opens, once its markup (`**练习**`, `{#sec-exercises}`, a closing colon) is set aside. */
export function sectionKind(heading: string): SectionKind | undefined {
  const plain = heading
    .replace(/\s*\{#[^}]*\}\s*$/u, '')
    .replace(/[*_`[\]]/gu, '')
    .trim()
    .replace(/[：:]$/u, '')
    .trim()
  return (Object.keys(HEADING_OF) as SectionKind[]).find((kind) => HEADING_OF[kind].test(plain))
}

/** Whether a question asks for a section of this kind itself: an exercise by number, the summary, the references. */
export function asksFor(question: string, kind: SectionKind): boolean {
  return ASKED_FOR[kind].test(question) || (kind === 'outline' && asksWhatIsCovered(question))
}

/**
 * `What is covered in lecture 3`, `which topics are in this chapter`: on one line, `what` or `which`, then `in` or
 * `cover`, then `lecture`, `chapter` or `course`. Read word by word, each found after the one before, so a long
 * question costs one pass however often it repeats them; one regular expression with a wildcard between each took
 * seconds on a question of a few thousand characters, and runs for every passage a search weighs.
 */
function asksWhatIsCovered(question: string): boolean {
  const steps = [
    /(?:what|which)\b/giu,
    /\b(?:in|cover(?:s|ed)?)\b/giu,
    /\b(?:lecture|chapter|course)\b/giu,
  ]
  return question.split('\n').some((line) => {
    let from = 0
    for (const step of steps) {
      step.lastIndex = from
      const found = step.exec(line)
      if (found === null) return false
      from = found.index + found[0].length
    }
    return true
  })
}

/**
 * A heading-less page of slides that only finds the way: its agenda (`本讲内容`, `Outline`), the deck's title page, or
 * the divider that opens a part (`第二部分 多头注意力`). It names the words the slides after it explain, so a search
 * finds it for questions it does not answer. A page of a chapter's exercises, summary or references is known by its
 * first line as a heading would be.
 */
export function pageKind(page: string): SectionKind | undefined {
  const lines = page
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
  const first = sectionKind(lines[0] ?? '')
  if (first !== undefined) return first
  // A title page or a divider: a few short lines and nothing else, no point, formula, caption or sentence.
  const bare =
    lines.length > 0 &&
    lines.length <= 3 &&
    lines.join('').length <= 80 &&
    lines.every(
      (line) =>
        line.length <= 40 &&
        !LIST_MARK.test(line) &&
        !line.startsWith('$') &&
        !/^(?:图|表|Fig\.?|Figure|Table)\s*\d/iu.test(line) &&
        !/[。！？；]|[.!?;](?:\s|$)/u.test(line),
    )
  return bare ? 'outline' : undefined
}
