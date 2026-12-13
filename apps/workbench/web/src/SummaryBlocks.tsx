import type { SummaryBlock } from './api.js'
import { InlineMarkdown } from './Markdown.js'

/**
 * The summary's content grammar. The model chooses the shape that fits the discussion; this component only renders
 * it. Blocks stay compact so the rail reads as one continuous thread rather than a dashboard of cards.
 */

function Head({ block }: { block: SummaryBlock }) {
  if (block.label === undefined && block.note === undefined) return null
  return (
    <div className="sum-head">
      {block.label !== undefined && <span>{block.label}</span>}
      {block.note !== undefined && <span className="sum-note">{block.note}</span>}
    </div>
  )
}

export function SummaryBlocks({ blocks }: { blocks: readonly SummaryBlock[] }) {
  if (blocks.length === 0) return null
  return (
    <div className="sum-blocks">
      {blocks.map((block, index) => {
        if (block.type === 'table') {
          return (
            <div className="sum-block" key={index}>
              <Head block={block} />
              <table className="sum-table">
                <thead>
                  <tr>
                    <th aria-label="维度" />
                    {block.columns.map((column) => (
                      <th key={column} scope="col">
                        {column}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, rowIndex) => (
                    <tr key={rowIndex}>
                      <th scope="row">{row[0]}</th>
                      {block.columns.slice(1).map((_, columnIndex) => (
                        <td key={columnIndex}>{row[columnIndex + 1]}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
        if (block.type === 'chart') {
          return (
            <div className="sum-block" key={index}>
              <Head block={block} />
              <div className="sum-chart">
                {block.rows.map((row) => (
                  <div className="sum-chart-row" key={row.label}>
                    <span>{row.label}</span>
                    <span className="sum-chart-track" aria-hidden="true">
                      <span style={{ width: `${row.pct}%` }} />
                    </span>
                    <span className="sum-chart-value">
                      {row.value}
                      {block.rows.some((item) => item.pct > 0) ? '%' : ''}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )
        }
        if (block.type === 'decision') {
          return (
            <div className="sum-block" key={index}>
              <Head block={block} />
              <dl className="sum-decision">
                {block.rows.map(([key, value], rowIndex) => (
                  <div key={rowIndex}>
                    <dt>{key}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )
        }
        if (block.type === 'ladder') {
          return (
            <ol className="sum-ladder" key={index}>
              <Head block={block} />
              {block.rows.map((row, rowIndex) => (
                <li key={rowIndex}>
                  <span className="sum-code">{row.code}</span>
                  <span className="sum-name">{row.name}</span>
                  {row.note !== undefined && <span className="sum-note">{row.note}</span>}
                </li>
              ))}
            </ol>
          )
        }
        if (block.type === 'note') {
          return (
            <div className="sum-block sum-note-block" key={index}>
              <Head block={block} />
              {block.stats !== undefined && block.stats.length > 0 && (
                <div className="sum-stats">
                  {block.stats.map(([value, label]) => (
                    <span key={label}>
                      <b>{value}</b>
                      {label}
                    </span>
                  ))}
                </div>
              )}
              <p>
                <InlineMarkdown text={block.text} />
              </p>
            </div>
          )
        }
        return (
          <div className="sum-block" key={index}>
            <Head block={block} />
            <div className="sum-columns">
              {block.columns.map((column) => (
                <div key={column.title}>
                  <h5>{column.title}</h5>
                  <ul>
                    {column.items.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        )
      })}
    </div>
  )
}
