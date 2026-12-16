import { useSyncExternalStore } from 'react'

export type PluginIconStyle = 'original' | 'claude'

const STORAGE_KEY = 'dsh-connect-doubao:icon-style'
const listeners = new Set<() => void>()

function readStyle(): PluginIconStyle {
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY) === 'claude' ? 'claude' : 'original'
  } catch {
    return 'original'
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Change the cross-slot icon skin and notify every mounted icon. */
export function setPluginIconStyle(style: PluginIconStyle): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, style)
  } catch {
    // Storage can be unavailable in private mode; in-memory listeners still work.
  }
  for (const listener of [...listeners]) listener()
}

/** Live skin value for settings, sidebar and header icons. */
export function usePluginIconStyle(): PluginIconStyle {
  return useSyncExternalStore(subscribe, readStyle, () => 'original' as PluginIconStyle)
}

export interface PluginIconProps {
  size?: number
  className?: string
  style?: React.CSSProperties
  active?: boolean
}

/** Doubao mark with a branded original form and a currentColor minimal form. */
export function PluginIcon({ size = 16, className, style, active = true }: PluginIconProps) {
  const skin = usePluginIconStyle()
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 32 32',
    className,
    style: { display: 'block', opacity: active ? 1 : 0.75, ...style },
    'aria-hidden': true,
  } as const
  if (skin === 'claude') {
    return (
      <svg {...common} fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
        <path d="M16 4c6 0 11 4 11 9 0 2-1 3.4-2.5 4.5C25 23 21 27 16 28c-5-1-9-5-8.5-10.5C6 16.4 5 15 5 13c0-5 5-9 11-9Z" />
        <path d="M12 14c1.4-2 3-3 4-3s2.6 1 4 3" />
        <path d="M16 24c-2-1.6-3-3.5-3-5.5M16 24c2-1.6 3-3.5 3-5.5" />
      </svg>
    )
  }
  return (
    <svg {...common} fill="none">
      <defs>
        <linearGradient id="dsm-doubao-icon-gradient" x1="3" y1="3" x2="29" y2="29" gradientUnits="userSpaceOnUse">
          <stop stopColor="#6C5CE7" />
          <stop offset="0.55" stopColor="#3A7BFF" />
          <stop offset="1" stopColor="#22D3EE" />
        </linearGradient>
      </defs>
      <circle cx="16" cy="16" r="13" fill="url(#dsm-doubao-icon-gradient)" />
      <path d="M11 19c0-4.4 3.2-8 7.6-8 2.4 0 4.4 1.5 5.4 3.7-1.2-1-2.7-1.6-4.4-1.6-3.7 0-6.4 2.9-6.4 6.5 0 .5 0 .9.1 1.3A7.7 7.7 0 0 1 11 19Z" fill="#fff" />
      <circle cx="12.4" cy="12.5" r="2" fill="#fff" opacity="0.9" />
    </svg>
  )
}

export default PluginIcon
