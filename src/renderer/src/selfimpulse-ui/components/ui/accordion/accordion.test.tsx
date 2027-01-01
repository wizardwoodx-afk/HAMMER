import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger
} from './accordion'

function mountAccordion(props: Parameters<typeof Accordion>[0] = {}): ReturnType<typeof render> {
  return render(
    <Accordion {...props}>
      <AccordionItem value="plan">
        <AccordionTrigger>Plan the run</AccordionTrigger>
        <AccordionContent>Decide the goal, tools and budget.</AccordionContent>
      </AccordionItem>
      <AccordionItem value="do">
        <AccordionTrigger>Execute the run</AccordionTrigger>
        <AccordionContent>Calls tools, streams tokens.</AccordionContent>
      </AccordionItem>
      <AccordionItem value="did" disabled>
        <AccordionTrigger>Review the run</AccordionTrigger>
        <AccordionContent>Audit trail and diffs.</AccordionContent>
      </AccordionItem>
    </Accordion>
  )
}

describe('Accordion', (): void => {
  test('renders triggers with the ARIA accordion contract', (): void => {
    mountAccordion()
    const triggers = screen.getAllByTestId('accordion-trigger')
    expect(triggers).toHaveLength(3)
    for (const trigger of triggers) {
      expect(trigger).toHaveAttribute('aria-expanded')
      expect(trigger).toHaveAttribute('aria-controls')
    }
  })

  test('single mode opens one pane at a time and folds the previous', async (): Promise<void> => {
    const user = userEvent.setup()
    mountAccordion({ type: 'single' })
    await user.click(screen.getByRole('button', { name: 'Plan the run' }))
    expect(screen.getByRole('button', { name: 'Plan the run' })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('button', { name: 'Execute the run' })).toHaveAttribute('aria-expanded', 'false')

    await user.click(screen.getByRole('button', { name: 'Execute the run' }))
    expect(screen.getByRole('button', { name: 'Execute the run' })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('button', { name: 'Plan the run' })).toHaveAttribute('aria-expanded', 'false')
  })

  test('single mode clicking the open pane closes it (collapsible)', async (): Promise<void> => {
    const user = userEvent.setup()
    mountAccordion({ type: 'single', defaultOpen: ['plan'] })
    await user.click(screen.getByRole('button', { name: 'Plan the run' }))
    expect(screen.getByRole('button', { name: 'Plan the run' })).toHaveAttribute('aria-expanded', 'false')
  })

  test('multiple mode keeps several panes open', async (): Promise<void> => {
    const user = userEvent.setup()
    mountAccordion({ type: 'multiple' })
    await user.click(screen.getByRole('button', { name: 'Plan the run' }))
    await user.click(screen.getByRole('button', { name: 'Execute the run' }))
    expect(screen.getByRole('button', { name: 'Plan the run' })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('button', { name: 'Execute the run' })).toHaveAttribute('aria-expanded', 'true')
  })

  test('reports open ids through onOpenChange', async (): Promise<void> => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()
    mountAccordion({ onOpenChange })
    await user.click(screen.getByRole('button', { name: 'Execute the run' }))
    expect(onOpenChange).toHaveBeenCalledWith(['do'])
  })

  test('honors controlled open state', (): void => {
    mountAccordion({ type: 'multiple', open: ['plan', 'do'] })
    expect(screen.getByRole('button', { name: 'Plan the run' })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('button', { name: 'Execute the run' })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('button', { name: 'Review the run' })).toHaveAttribute('aria-expanded', 'false')
  })

  test('disabled items are marked and inert', (): void => {
    mountAccordion()
    const disabled = screen.getByRole('button', { name: 'Review the run' }).closest('div')
    expect(disabled).toHaveAttribute('data-disabled', 'true')
  })

  test('arrow keys move focus between triggers', async (): Promise<void> => {
    const user = userEvent.setup()
    mountAccordion()
    screen.getByRole('button', { name: 'Plan the run' }).focus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('button', { name: 'Execute the run' })).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('button', { name: 'Review the run' })).toHaveFocus()
    await user.keyboard('{Home}')
    expect(screen.getByRole('button', { name: 'Plan the run' })).toHaveFocus()
    await user.keyboard('{End}')
    expect(screen.getByRole('button', { name: 'Review the run' })).toHaveFocus()
  })

  test('content region links trigger and pane ids', (): void => {
    mountAccordion({ defaultOpen: ['plan'] })
    const trigger = screen.getByRole('button', { name: 'Plan the run' })
    const contentId = trigger.getAttribute('aria-controls')
    expect(contentId).toBeTruthy()
    const content = document.getElementById(contentId as string)
    expect(content).not.toBeNull()
    expect(content).toHaveAttribute('aria-labelledby', trigger.id)
    expect(content).toHaveAttribute('role', 'region')
  })
})
