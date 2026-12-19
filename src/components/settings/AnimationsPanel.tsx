import { useCallback, useEffect, useId, useRef, useState, type MouseEvent, type PointerEvent } from 'react'
import { ACCENTS, ANIMATIONS, selectedAnimation, type Preferences } from '../../lib/preferences'
import { ANIMATION_CATALOG } from '../../lib/animationCatalog'
import {
  catalogScrollBounds,
  horizontalRevealScrollLeft,
  nextCatalogScrollTarget,
  nextWheelScrollLeft,
  wheelScrollDelta,
} from '../../lib/animationCarousel'
import type { AnimationAppearance } from '../../lib/animationSettings'
import AnimationBackground from '../AnimationBackground'
import { Icon } from '../Icon'
import ParticleSettingsControls from './ParticleSettingsControls'
import { RangeSetting, SwitchSetting } from './SettingsControls'
import '../../styles/animation-settings.css'

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export default function AnimationsPanel({ value, disabled, onChange }: { value: Preferences; disabled: boolean; onChange: (value: Preferences) => void }) {
  const name = useId()
  const selected = selectedAnimation(value)
  const themeColor = ACCENTS[value.accent][value.theme]
  const effect = selected === 'none' ? null : ANIMATION_CATALOG[selected]
  const settings = selected === 'none' ? null : value.animations.settings[selected]

  const catalogRef = useRef<HTMLDivElement>(null)
  const prevArrowRef = useRef<HTMLButtonElement>(null)
  const nextArrowRef = useRef<HTMLButtonElement>(null)
  const pendingTargetRef = useRef<number | null>(null)
  const scrollIdleTimerRef = useRef<number | null>(null)
  const suppressClickRef = useRef(false)
  const suppressTimerRef = useRef<number | null>(null)
  const dragCleanupRef = useRef<(() => void) | null>(null)
  const hasInitializedScrollRef = useRef(false)

  const [scrollBounds, setScrollBounds] = useState({ canScrollLeft: false, canScrollRight: false })
  const [isDragging, setIsDragging] = useState(false)

  const syncScrollBounds = useCallback(() => {
    const catalog = catalogRef.current
    if (!catalog) return
    const { canScrollLeft, canScrollRight } = catalogScrollBounds(
      catalog.scrollLeft,
      catalog.scrollWidth,
      catalog.clientWidth,
    )
    if (
      (!canScrollLeft && document.activeElement === prevArrowRef.current) ||
      (!canScrollRight && document.activeElement === nextArrowRef.current)
    ) {
      catalog.focus({ preventScroll: true })
    }
    setScrollBounds((prev) =>
      prev.canScrollLeft === canScrollLeft && prev.canScrollRight === canScrollRight
        ? prev
        : { canScrollLeft, canScrollRight },
    )
  }, [])

  useEffect(() => {
    const catalog = catalogRef.current
    if (!catalog) return

    const clearIdleTimer = () => {
      if (scrollIdleTimerRef.current !== null) {
        window.clearTimeout(scrollIdleTimerRef.current)
        scrollIdleTimerRef.current = null
      }
    }

    const onScroll = () => {
      syncScrollBounds()
      clearIdleTimer()
      scrollIdleTimerRef.current = window.setTimeout(() => {
        pendingTargetRef.current = null
        scrollIdleTimerRef.current = null
      }, 160)
    }

    const onScrollEnd = () => {
      clearIdleTimer()
      pendingTargetRef.current = null
      syncScrollBounds()
    }

    const onWheel = (event: WheelEvent) => {
      if (disabled) return
      const delta = wheelScrollDelta(event.deltaX, event.deltaY, event.deltaMode, catalog.clientWidth, event)
      const nextLeft = nextWheelScrollLeft(catalog.scrollLeft, catalog.scrollWidth, catalog.clientWidth, delta)
      if (nextLeft === null) return
      event.preventDefault()
      pendingTargetRef.current = null
      catalog.scrollLeft = nextLeft
    }

    const rafId = window.requestAnimationFrame(syncScrollBounds)
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncScrollBounds) : null
    observer?.observe(catalog)
    catalog.addEventListener('scroll', onScroll, { passive: true })
    catalog.addEventListener('scrollend', onScrollEnd)
    catalog.addEventListener('wheel', onWheel, { passive: false })

    return () => {
      window.cancelAnimationFrame(rafId)
      clearIdleTimer()
      observer?.disconnect()
      catalog.removeEventListener('scroll', onScroll)
      catalog.removeEventListener('scrollend', onScrollEnd)
      catalog.removeEventListener('wheel', onWheel)
    }
  }, [disabled, syncScrollBounds])

  useEffect(() => {
    const catalog = catalogRef.current
    if (!catalog) return
    const cards = Array.from(catalog.querySelectorAll<HTMLElement>('[data-animation]'))
    const card = cards.find((element) => element.dataset.animation === selected)
    const initial = !hasInitializedScrollRef.current
    hasInitializedScrollRef.current = true
    if (!card) return

    const catalogRect = catalog.getBoundingClientRect()
    const cardRect = card.getBoundingClientRect()
    const maxScroll = Math.max(0, catalog.scrollWidth - catalog.clientWidth)
    const target = horizontalRevealScrollLeft(
      catalog.scrollLeft,
      catalog.clientWidth,
      maxScroll,
      cardRect.left - catalogRect.left,
      cardRect.width,
      initial,
    )
    if (target === null) return

    const instant = initial || prefersReducedMotion()
    pendingTargetRef.current = instant ? null : target
    catalog.scrollTo({ left: target, behavior: instant ? 'auto' : 'smooth' })
  }, [selected])

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.()
      if (suppressTimerRef.current !== null) window.clearTimeout(suppressTimerRef.current)
    }
  }, [])

  const scrollByArrow = (direction: -1 | 1) => {
    const catalog = catalogRef.current
    if (!catalog || disabled) return
    const base = pendingTargetRef.current ?? catalog.scrollLeft
    const target = nextCatalogScrollTarget(base, catalog.scrollWidth, catalog.clientWidth, direction)
    if (Math.abs(target - catalog.scrollLeft) < 1 && pendingTargetRef.current === null) return
    const instant = prefersReducedMotion()
    pendingTargetRef.current = instant ? null : target
    catalog.scrollTo({ left: target, behavior: instant ? 'auto' : 'smooth' })
  }

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled || event.pointerType !== 'mouse' || event.button !== 0) return
    const catalog = catalogRef.current
    if (!catalog || catalog.scrollWidth <= catalog.clientWidth + 1) return

    dragCleanupRef.current?.()
    const state = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startScrollLeft: catalog.scrollLeft,
      active: false,
    }

    const onMove = (moveEvent: globalThis.PointerEvent) => {
      if (moveEvent.pointerId !== state.pointerId) return
      const dx = moveEvent.clientX - state.startX
      if (!state.active && Math.abs(dx) > 6) {
        state.active = true
        pendingTargetRef.current = null
        setIsDragging(true)
      }
      if (state.active) catalog.scrollLeft = state.startScrollLeft - dx
    }

    const finish = (endEvent: globalThis.PointerEvent) => {
      if (endEvent.pointerId !== state.pointerId) return
      if (state.active) {
        suppressClickRef.current = true
        if (suppressTimerRef.current !== null) window.clearTimeout(suppressTimerRef.current)
        suppressTimerRef.current = window.setTimeout(() => {
          suppressClickRef.current = false
          suppressTimerRef.current = null
        }, 0)
      }
      cleanup()
    }

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      dragCleanupRef.current = null
      setIsDragging(false)
    }

    dragCleanupRef.current = cleanup
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
  }

  const handleClickCapture = (event: MouseEvent<HTMLDivElement>) => {
    if (!suppressClickRef.current) return
    event.preventDefault()
    event.stopPropagation()
    suppressClickRef.current = false
    if (suppressTimerRef.current !== null) {
      window.clearTimeout(suppressTimerRef.current)
      suppressTimerRef.current = null
    }
  }

  const updateSettings = (patch: Partial<AnimationAppearance> & Record<string, unknown>) => {
    if (selected === 'none' || !settings) return
    onChange({ ...value, animations: { ...value.animations, settings: { ...value.animations.settings, [selected]: { ...settings, ...patch } } } })
  }

  return <section className="animation-settings" aria-label="Animations">
    <fieldset className="animation-picker" disabled={disabled}>
      <legend>Animations</legend>
      <p className="animation-settings__intro">Choose a little atmosphere. Scroll, drag, or use the arrows to explore.</p>
      <div
        className="animation-picker__viewport"
        data-scroll-left={scrollBounds.canScrollLeft ? 'true' : undefined}
        data-scroll-right={scrollBounds.canScrollRight ? 'true' : undefined}
      >
        <button
          ref={prevArrowRef}
          type="button"
          className="animation-picker__arrow animation-picker__arrow--prev"
          aria-label="Scroll animations left"
          title="Scroll left"
          disabled={disabled || !scrollBounds.canScrollLeft}
          aria-hidden={!scrollBounds.canScrollLeft}
          onClick={() => scrollByArrow(-1)}
        >
          <Icon name="chevronLeft" size={16} />
        </button>
        <div
          ref={catalogRef}
          className={`animation-picker__catalog${isDragging ? ' animation-picker__catalog--dragging' : ''}`}
          role="region"
          aria-label="Animation catalog"
          tabIndex={0}
          onPointerDown={handlePointerDown}
          onClickCapture={handleClickCapture}
        >
          {ANIMATIONS.map(option => <label className="animation-card" key={option.value} data-animation={option.value}>
            <input type="radio" name={name} value={option.value} checked={selected === option.value}
              aria-label={option.label} onChange={() => onChange({ ...value, animations: { ...value.animations, type: option.value } })} />
            <span className="animation-card__surface">
              <span className="animation-card__preview" aria-hidden="true">
                <span className="animation-card__horizon" />
                <AnimationBackground preferences={value} kind={option.value} preview />
                {option.value === 'none' && <span className="animation-card__still">◆</span>}
              </span>
              <span className="animation-card__label">{option.label}<span className="animation-card__check" aria-hidden="true">✓</span></span>
              <span className="animation-card__description">{option.description}</span>
            </span>
          </label>)}
        </div>
        <button
          ref={nextArrowRef}
          type="button"
          className="animation-picker__arrow animation-picker__arrow--next"
          aria-label="Scroll animations right"
          title="Scroll right"
          disabled={disabled || !scrollBounds.canScrollRight}
          aria-hidden={!scrollBounds.canScrollRight}
          onClick={() => scrollByArrow(1)}
        >
          <Icon name="chevronRight" size={16} />
        </button>
      </div>
    </fieldset>
    <p className="animation-settings__motion">Off by default. Effects pause in hidden tabs and respect reduced motion.</p>
    <p className="animation-settings__reduced">Reduced motion is on: previews are still and background effects are hidden.</p>
    { effect && settings && <div className="animation-settings__controls">
            <h4 className="animation-settings__title">Default animation settings</h4>
            <p className="animation-settings__intro">Customize {effect.label.toLowerCase()}. Each style remembers its own settings.</p>
            <div className="animation-settings__preview" aria-label={`${effect.label} preview`}>
              <AnimationBackground preferences={value} preview />
              <span>Live preview</span>
            </div>
            <ParticleSettingsControls value={settings} controls={effect.controls} limits={effect.limits} particle={effect.particle} themeColor={themeColor} disabled={disabled} onChange={updateSettings}>
              {effect.switches.map(option => <SwitchSetting key={option.key} label={option.label} checked={Reflect.get(settings, option.key) === true} disabled={disabled}
                description={option.description} onChange={checked => updateSettings({ [option.key]: checked })} />)}
              {effect.ranges?.map(option => <RangeSetting key={option.key} label={option.label} value={Number(Reflect.get(settings, option.key))}
                min={option.min} max={option.max} step={option.step} unit={option.unit}
                disabled={disabled || !!(option.enabledBy && !Reflect.get(settings, option.enabledBy))}
                onChange={number => updateSettings({ [option.key]: number })} />)}
              {effect.hint && <p className="animation-settings__hint">{effect.hint}</p>}
            </ParticleSettingsControls>
          </div>}
      </section>
}
