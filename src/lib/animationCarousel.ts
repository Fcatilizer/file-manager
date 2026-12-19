/** Pure scroll-geometry helpers for the horizontal animation catalog. */

export function catalogScrollBounds(scrollLeft: number, scrollWidth: number, clientWidth: number) {
  const maxScroll = Math.max(0, scrollWidth - clientWidth)
  return {
    canScrollLeft: scrollLeft > 2,
    canScrollRight: scrollLeft < maxScroll - 2,
    maxScroll,
  }
}

export function nextCatalogScrollTarget(
  currentLeft: number,
  scrollWidth: number,
  clientWidth: number,
  direction: -1 | 1,
): number {
  const maxScroll = Math.max(0, scrollWidth - clientWidth)
  const step = Math.max(150, Math.round(clientWidth * 0.68))
  return Math.max(0, Math.min(maxScroll, Math.round(currentLeft + direction * step)))
}

export function wheelScrollDelta(
  deltaX: number,
  deltaY: number,
  deltaMode: number,
  clientWidth: number,
  modifiers: { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean } = {},
): number {
  if (modifiers.ctrlKey || modifiers.metaKey || modifiers.altKey) return 0
  if (deltaY === 0 || Math.abs(deltaY) <= Math.abs(deltaX)) return 0
  const scale = deltaMode === 1 ? 36 : deltaMode === 2 ? Math.max(150, clientWidth) : 1
  return deltaY * scale
}

export function nextWheelScrollLeft(
  scrollLeft: number,
  scrollWidth: number,
  clientWidth: number,
  delta: number,
): number | null {
  if (!Number.isFinite(delta) || delta === 0) return null
  const maxScroll = Math.max(0, scrollWidth - clientWidth)
  if (maxScroll <= 1) return null
  const next = Math.max(0, Math.min(maxScroll, scrollLeft + delta))
  return Math.abs(next - scrollLeft) >= 0.5 ? next : null
}

/** Computes a horizontal scrollLeft to keep a card visible without vertical scroll jumps. */
export function horizontalRevealScrollLeft(
  currentLeft: number,
  viewportWidth: number,
  maxScroll: number,
  cardLeftOffset: number,
  cardWidth: number,
  center: boolean,
): number | null {
  if (maxScroll <= 0 || viewportWidth <= 0) return null
  const cardRightOffset = cardLeftOffset + cardWidth
  const margin = 6
  if (cardLeftOffset >= margin && cardRightOffset <= viewportWidth - margin) return null

  const target = center
    ? currentLeft + cardLeftOffset - (viewportWidth - cardWidth) / 2
    : cardLeftOffset < margin
      ? currentLeft + cardLeftOffset - margin
      : currentLeft + (cardRightOffset - viewportWidth) + margin

  const clamped = Math.max(0, Math.min(maxScroll, Math.round(target)))
  return Math.abs(clamped - currentLeft) >= 1 ? clamped : null
}
