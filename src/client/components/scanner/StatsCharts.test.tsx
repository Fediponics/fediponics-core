// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { wrapMonth, emptyRow, YearNav, MonthNav, ChartControls, ACTION_TYPES } from './StatsCharts.tsx'
import type { ActionKey, ChartType } from './StatsCharts.tsx'

describe('wrapMonth', () => {
  it('steps forward within the same year', () => {
    expect(wrapMonth(2025, 6, 1)).toEqual({ year: 2025, month: 7 })
  })

  it('steps backward within the same year', () => {
    expect(wrapMonth(2025, 6, -1)).toEqual({ year: 2025, month: 5 })
  })

  it('rolls over into the next year from December', () => {
    expect(wrapMonth(2025, 12, 1)).toEqual({ year: 2026, month: 1 })
  })

  it('rolls back into the previous year from January', () => {
    expect(wrapMonth(2025, 1, -1)).toEqual({ year: 2024, month: 12 })
  })
})

describe('emptyRow', () => {
  it('builds a zeroed row with the given period and label', () => {
    expect(emptyRow('2025-06', 'Jun')).toEqual({
      label: 'Jun', period: '2025-06', runs: 0, checked: 0, actioned: 0,
      silenced: 0, frozen: 0, suspended: 0, rejected: 0, approved: 0, ipqs_api_calls: 0, ipqs_cache_hits: 0,
    })
  })
})

describe('YearNav', () => {
  it('shows the current year', () => {
    render(<YearNav year={2025} maxYear={2026} onStep={vi.fn()} />)
    expect(screen.getByText('2025')).toBeInTheDocument()
  })

  it('calls onStep(-1) for the previous button', async () => {
    const onStep = vi.fn()
    render(<YearNav year={2025} maxYear={2026} onStep={onStep} />)
    await userEvent.click(screen.getByLabelText('Previous year'))
    expect(onStep).toHaveBeenCalledWith(-1)
  })

  it('calls onStep(1) for the next button when not at maxYear', async () => {
    const onStep = vi.fn()
    render(<YearNav year={2025} maxYear={2026} onStep={onStep} />)
    await userEvent.click(screen.getByLabelText('Next year'))
    expect(onStep).toHaveBeenCalledWith(1)
  })

  it('disables the next button at maxYear', () => {
    render(<YearNav year={2026} maxYear={2026} onStep={vi.fn()} />)
    expect(screen.getByLabelText('Next year')).toBeDisabled()
  })
})

describe('MonthNav', () => {
  it('shows a month+year label', () => {
    render(<MonthNav year={2025} month={6} maxYear={2025} maxMonth={6} onStep={vi.fn()} />)
    expect(screen.getByText('June 2025')).toBeInTheDocument()
  })

  it('disables the next button only when at the max year+month', () => {
    render(<MonthNav year={2025} month={6} maxYear={2025} maxMonth={6} onStep={vi.fn()} />)
    expect(screen.getByLabelText('Next month')).toBeDisabled()
  })

  it('enables the next button when not at the max month, even in the max year', () => {
    render(<MonthNav year={2025} month={5} maxYear={2025} maxMonth={6} onStep={vi.fn()} />)
    expect(screen.getByLabelText('Next month')).toBeEnabled()
  })

  it('enables the next button when in an earlier year than maxYear', () => {
    render(<MonthNav year={2024} month={12} maxYear={2025} maxMonth={6} onStep={vi.fn()} />)
    expect(screen.getByLabelText('Next month')).toBeEnabled()
  })

  it('calls onStep with the given direction', async () => {
    const onStep = vi.fn()
    render(<MonthNav year={2025} month={5} maxYear={2025} maxMonth={6} onStep={onStep} />)
    await userEvent.click(screen.getByLabelText('Previous month'))
    expect(onStep).toHaveBeenCalledWith(-1)
  })
})

describe('ChartControls', () => {
  const allVisible = new Set<ActionKey>(['silenced', 'frozen', 'suspended'])

  it('shows all three action toggle buttons', () => {
    render(<ChartControls visibleActions={allVisible} onToggleAction={vi.fn()} chartType="stacked" onChartType={vi.fn()} />)
    for (const { label } of ACTION_TYPES) {
      expect(screen.getByText(label)).toBeInTheDocument()
    }
  })

  it('calls onToggleAction with the clicked action key', async () => {
    const onToggleAction = vi.fn()
    render(<ChartControls visibleActions={allVisible} onToggleAction={onToggleAction} chartType="stacked" onChartType={vi.fn()} />)
    await userEvent.click(screen.getByText('Frozen'))
    expect(onToggleAction).toHaveBeenCalledWith('frozen')
  })

  it('calls onChartType with the clicked chart type', async () => {
    const onChartType = vi.fn()
    render(<ChartControls visibleActions={allVisible} onToggleAction={vi.fn()} chartType="stacked" onChartType={onChartType} />)
    await userEvent.click(screen.getByText('Line'))
    expect(onChartType).toHaveBeenCalledWith('line' as ChartType)
  })

  it('highlights the active chart type button', () => {
    render(<ChartControls visibleActions={allVisible} onToggleAction={vi.fn()} chartType="grouped" onChartType={vi.fn()} />)
    expect(screen.getByText('Grouped')).toHaveClass('bg-gray-100')
    expect(screen.getByText('Stacked')).not.toHaveClass('bg-gray-100')
  })
})
