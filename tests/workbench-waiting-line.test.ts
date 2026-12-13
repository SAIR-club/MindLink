import { describe, expect, it } from 'vitest'
import { waitingLine } from '../apps/workbench/web/src/waiting.js'

// A model that thinks before its first word must not look like a page that hung.
describe('waitingLine', () => {
  it('says only what is happening for the first five seconds', () => {
    expect(waitingLine('正在回答…', '模型正在思考…', 0)).toBe('正在回答…')
    expect(waitingLine('正在回答…', '模型正在思考…', 4)).toBe('正在回答…')
  })

  it('then says how long the model has been at it', () => {
    expect(waitingLine('正在回答…', '模型正在思考…', 5)).toBe('模型正在思考…（已 5 秒）')
    expect(waitingLine('正在回答…', '模型正在思考…', 63)).toBe('模型正在思考…（已 63 秒）')
  })
})
