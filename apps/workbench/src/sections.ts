/**
 * The sections a textbook or a lecture repeats in every chapter, known by their headings.
 *
 * Exercises, summaries and reference lists write a chapter's terms densely, so a search finds them for almost any
 * question about the chapter, yet an exercise asks rather than explains and a reference list names papers. The search
 * weighs them less, and the notes export folds them into their material rather than naming a topic after them.
 */

export type SectionKind = 'exercises' | 'summary' | 'references'

const WORDS: Readonly<Record<SectionKind, string>> = {
  exercises:
    '练习|练习题|习题|课后习题|课后练习|思考题|讨论|讨论题|exercises?|problems|problem set|questions|review questions|discussions?',
  summary: '小结|总结|本章小结|本节小结|summary|key takeaways|recap',
  references: '参考文献|参考资料|延伸阅读|references|bibliography|further reading',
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
  return ASKED_FOR[kind].test(question)
}
