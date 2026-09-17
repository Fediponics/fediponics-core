import { describe, expect, it } from 'vitest'
import { parseIftasCsv } from './iftas-csv.js'

describe('parseIftasCsv', () => {
  it('parses the real IFTAS export shape and skips the header', () => {
    const csv = [
      '#domain,#severity,#reject_media,#reject_reports,#public_comment,#obfuscate',
      '13bells.com,suspend,FALSE,FALSE,iftas:hate-speech;online-harassment,TRUE',
      '9kb.me,suspend,FALSE,FALSE,iftas:disinformation;cib;spam,TRUE',
    ].join('\n')
    const rows = parseIftasCsv(csv)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toEqual({
      domain: '13bells.com',
      severity: 'suspend',
      reject_media: false,
      reject_reports: false,
      public_comment: 'iftas:hate-speech;online-harassment',
      obfuscate: true,
    })
  })

  it('lowercases the domain and severity', () => {
    const rows = parseIftasCsv('Example.COM,SUSPEND,TRUE,TRUE,,FALSE')
    expect(rows[0].domain).toBe('example.com')
    expect(rows[0].severity).toBe('suspend')
  })

  it('skips blank lines', () => {
    const rows = parseIftasCsv('\na.example,suspend,FALSE,FALSE,,FALSE\n\n')
    expect(rows).toHaveLength(1)
  })

  it('treats a missing severity as silence (the least severe option) and a missing comment as null', () => {
    const rows = parseIftasCsv('a.example,,FALSE,FALSE,,FALSE')
    expect(rows[0].severity).toBe('silence')
    expect(rows[0].public_comment).toBeNull()
  })

  it('handles a quoted field containing a comma', () => {
    const rows = parseIftasCsv('a.example,suspend,FALSE,FALSE,"spam, farming",FALSE')
    expect(rows[0].public_comment).toBe('spam, farming')
  })

  it('skips rows with an empty domain', () => {
    const rows = parseIftasCsv(',suspend,FALSE,FALSE,,FALSE\na.example,suspend,FALSE,FALSE,,FALSE')
    expect(rows).toHaveLength(1)
    expect(rows[0].domain).toBe('a.example')
  })
})
