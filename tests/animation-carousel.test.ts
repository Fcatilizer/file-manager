import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import {
  catalogScrollBounds,
  horizontalRevealScrollLeft,
  nextCatalogScrollTarget,
  nextWheelScrollLeft,
  wheelScrollDelta,
} from '../src/lib/animationCarousel.ts'

test('catalogScrollBounds reports left/right scroll availability with sub-pixel tolerance', () => {
  assert.deepEqual(catalogScrollBounds(0, 1200, 500), {
    canScrollLeft: false,
    canScrollRight: true,
    maxScroll: 700,
  })
  assert.deepEqual(catalogScrollBounds(1.5, 1200, 500), {
    canScrollLeft: false,
    canScrollRight: true,
    maxScroll: 700,
  })
  assert.deepEqual(catalogScrollBounds(350, 1200, 500), {
    canScrollLeft: true,
    canScrollRight: true,
    maxScroll: 700,
  })
  assert.deepEqual(catalogScrollBounds(698.5, 1200, 500), {
    canScrollLeft: true,
    canScrollRight: false,
    maxScroll: 700,
  })
  assert.deepEqual(catalogScrollBounds(0, 480, 500), {
    canScrollLeft: false,
    canScrollRight: false,
    maxScroll: 0,
  })
})

test('nextCatalogScrollTarget steps smoothly and clamps within catalog bounds', () => {
  // ~68% of 500px = 340px step
  assert.equal(nextCatalogScrollTarget(0, 1200, 500, 1), 340)
  assert.equal(nextCatalogScrollTarget(340, 1200, 500, 1), 680)
  assert.equal(nextCatalogScrollTarget(680, 1200, 500, 1), 700)
  assert.equal(nextCatalogScrollTarget(500, 1200, 500, -1), 160)
  assert.equal(nextCatalogScrollTarget(160, 1200, 500, -1), 0)

  // Narrow viewport still uses at least a 150px step
  assert.equal(nextCatalogScrollTarget(0, 800, 180, 1), 150)
})

test('wheelScrollDelta normalizes wheel modes and preserves native horizontal or zoom gestures', () => {
  assert.equal(wheelScrollDelta(0, 120, 0, 500), 120)
  assert.equal(wheelScrollDelta(0, 3, 1, 500), 108)
  assert.equal(wheelScrollDelta(0, 1, 2, 500), 500)

  // Ignore native horizontal scrolling and modified shortcuts (pinch-zoom / browser shortcuts)
  assert.equal(wheelScrollDelta(40, 15, 0, 500), 0)
  assert.equal(wheelScrollDelta(0, 120, 0, 500, { ctrlKey: true }), 0)
  assert.equal(wheelScrollDelta(0, 120, 0, 500, { metaKey: true }), 0)
  assert.equal(wheelScrollDelta(0, 120, 0, 500, { altKey: true }), 0)
})

test('nextWheelScrollLeft scrolls horizontally inside bounds and yields at edges', () => {
  assert.equal(nextWheelScrollLeft(0, 1200, 500, 120), 120)
  assert.equal(nextWheelScrollLeft(650, 1200, 500, 120), 700)
  // At right edge scrolling down -> yield to vertical modal scroll
  assert.equal(nextWheelScrollLeft(700, 1200, 500, 120), null)
  // At left edge scrolling up -> yield to vertical modal scroll
  assert.equal(nextWheelScrollLeft(0, 1200, 500, -120), null)
  // No horizontal overflow -> yield
  assert.equal(nextWheelScrollLeft(0, 500, 500, 120), null)
})

test('horizontalRevealScrollLeft centers initially off-screen selections and reveals clipped edges', () => {
  // Already visible first card
  assert.equal(horizontalRevealScrollLeft(0, 500, 700, 6, 152, true), null)
  // Initially off-screen card (e.g. Zen Garden) gets centered
  assert.equal(horizontalRevealScrollLeft(0, 500, 700, 920, 152, true), 700)
  assert.equal(horizontalRevealScrollLeft(0, 500, 900, 600, 152, true), 426)

  // Subsequent change reveals clipped card on right edge cleanly
  assert.equal(horizontalRevealScrollLeft(100, 500, 700, 420, 152, false), 178)
  // Subsequent change reveals clipped card on left edge cleanly
  assert.equal(horizontalRevealScrollLeft(300, 500, 700, -60, 152, false), 234)
})

test('AnimationsPanel and animation-settings.css include mouse-friendly arrows, wheel, drag, and scrollbar', () => {
  const panel = readFileSync(resolve(process.cwd(), 'src/components/settings/AnimationsPanel.tsx'), 'utf8')
  const css = readFileSync(resolve(process.cwd(), 'src/styles/animation-settings.css'), 'utf8')

  assert.ok(panel.includes('chevronLeft'))
  assert.ok(panel.includes('chevronRight'))
  assert.ok(panel.includes('Scroll animations left'))
  assert.ok(panel.includes('Scroll animations right'))
  assert.ok(panel.includes("addEventListener('wheel', onWheel, { passive: false })"))
  assert.ok(panel.includes('onPointerDown={handlePointerDown}'))
  assert.ok(panel.includes('onClickCapture={handleClickCapture}'))

  assert.ok(css.includes('.animation-picker__viewport'))
  assert.ok(css.includes('.animation-picker__arrow--prev'))
  assert.ok(css.includes('.animation-picker__arrow--next'))
  assert.ok(css.includes('.animation-picker__catalog--dragging'))
  assert.ok(css.includes('.animation-picker__catalog::-webkit-scrollbar'))
})
