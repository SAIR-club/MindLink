import { describe, expect, it } from 'vitest'
import { mergeUnderstandingLabels } from '../apps/workbench/web/src/mergeLabels.js'

describe('mergeUnderstandingLabels', () => {
  it('strips a trailing Chinese period before joining with a semicolon', () => {
    expect(mergeUnderstandingLabels('TD 用自举更新估计值。', '不必等到一局结束再学习')).toBe(
      'TD 用自举更新估计值；不必等到一局结束再学习',
    )
  })

  it('strips trailing semicolons, ASCII periods, and whitespace before joining', () => {
    expect(mergeUnderstandingLabels('已有理解。  ', '新增理解')).toBe('已有理解；新增理解')
    expect(mergeUnderstandingLabels('已有理解；', '新增理解')).toBe('已有理解；新增理解')
    expect(mergeUnderstandingLabels('Existing point.', 'New point')).toBe(
      'Existing point；New point',
    )
    expect(mergeUnderstandingLabels('Existing point; ', 'New point')).toBe(
      'Existing point；New point',
    )
  })

  it('keeps labels without trailing stops unchanged around the semicolon', () => {
    expect(mergeUnderstandingLabels('TD 用自举更新估计值', '不必等到一局结束再学习')).toBe(
      'TD 用自举更新估计值；不必等到一局结束再学习',
    )
  })

  it('strips leading semicolons and whitespace from the incoming text', () => {
    expect(mergeUnderstandingLabels('已有理解。', '；新增理解')).toBe('已有理解；新增理解')
    expect(mergeUnderstandingLabels('已有理解', ' ; 新增理解')).toBe('已有理解；新增理解')
  })

  it('avoids stray semicolons when either side is empty', () => {
    expect(mergeUnderstandingLabels('', '新增理解')).toBe('新增理解')
    expect(mergeUnderstandingLabels('。', '；新增理解')).toBe('新增理解')
    expect(mergeUnderstandingLabels('已有理解。', '')).toBe('已有理解。')
  })
})
