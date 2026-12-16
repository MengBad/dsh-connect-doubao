import { expect, it } from 'vitest'
import css from '../src/client/styles'

it('uses paired DSH surfaces and labels for controls, states and popovers', () => {
  expect(css).not.toMatch(/--color-|#fff\b/i)
  for (const selector of ['.dsm-doubao-btn,', ':hover', ':disabled,', 'select,option', '.dsm-doubao-popover-card']) {
    const rule = css.split('\n').find(line => line.includes(selector))
    expect(rule).toContain('background:var(--dsw-alias-bg-layer-')
    expect(rule).toContain('color:var(--dsw-alias-label-primary, #e6e6e6)')
  }
  expect(css).toContain('input[type="number"]{width:96px')
})
