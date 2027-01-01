import type { ReactNode } from 'react'

export interface PwIconProps {
  size?: number
  className?: string
}

function PwIcon({ size = 16, className, children }: PwIconProps & { children: ReactNode }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  )
}

export function MicIcon(props: PwIconProps) {
  return (
    <PwIcon {...props}>
      <rect x="6" y="1.8" width="4" height="6.6" rx="2" />
      <path d="M3.6 7.4a4.4 4.4 0 0 0 8.8 0" />
      <path d="M8 11.8v2.4" />
    </PwIcon>
  )
}

export function StopIcon(props: PwIconProps) {
  return (
    <PwIcon {...props}>
      <rect x="4.4" y="4.4" width="7.2" height="7.2" rx="1" />
    </PwIcon>
  )
}

export function PlayIcon(props: PwIconProps) {
  return (
    <PwIcon {...props}>
      <path d="M5.2 3.4v9.2L12.4 8Z" />
    </PwIcon>
  )
}

export function GearIcon(props: PwIconProps) {
  return (
    <PwIcon {...props}>
      <circle cx="8" cy="8" r="2.4" />
      <path d="M8 1.8v2.6M8 11.6v2.6M1.8 8h2.6M11.6 8h2.6M3.6 3.6l1.8 1.8M10.6 10.6l1.8 1.8M12.4 3.6l-1.8 1.8M5.4 10.6l-1.8 1.8" />
    </PwIcon>
  )
}

export function GlobeIcon(props: PwIconProps) {
  return (
    <PwIcon {...props}>
      <circle cx="8" cy="8" r="6" />
      <path d="M2.2 8h11.6" />
      <path d="M8 2a7.4 7.4 0 0 1 0 12M8 2a7.4 7.4 0 0 0 0 12" />
    </PwIcon>
  )
}

export function TerminalIcon(props: PwIconProps) {
  return (
    <PwIcon {...props}>
      <rect x="1.9" y="3" width="12.2" height="10" rx="1.6" />
      <path d="M4.6 6.2 7 8l-2.4 1.8" />
      <path d="M8.6 10.2h3" />
    </PwIcon>
  )
}

export function XIcon(props: PwIconProps) {
  return (
    <PwIcon {...props}>
      <path d="M4 4l8 8M12 4l-8 8" />
    </PwIcon>
  )
}

export function CheckIcon(props: PwIconProps) {
  return (
    <PwIcon {...props}>
      <path d="M3 8.6 6.4 12 13 4.4" />
    </PwIcon>
  )
}

export function AlertIcon(props: PwIconProps) {
  return (
    <PwIcon {...props}>
      <path d="M8 2.2 14 13H2Z" />
      <path d="M8 6.4v3.1" />
      <path d="M8 11.1v.1" />
    </PwIcon>
  )
}
