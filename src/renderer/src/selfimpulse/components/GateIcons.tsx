import type { SVGProps } from 'react'

type Props = SVGProps<SVGSVGElement> & { size?: number }

/**
 * Stroke weight scales with the rendered size. A 1.55 stroke in a 24-unit box
 * is a clean 1.16px at 18px, but at 12px it collapses to 0.78px and the icon
 * greys out against the panel. Small icons therefore get a proportionally
 * heavier line, so every size in the set reads at the same optical weight.
 */
function strokeFor(size: number): number {
  if (size >= 18) return 1.55
  if (size >= 15) return 1.7
  if (size >= 12) return 1.9
  return 2.1
}

function base({ size = 18, ...props }: Props) { return { width:size, height:size, viewBox:'0 0 24 24', fill:'none', stroke:'currentColor', strokeWidth:strokeFor(size), strokeLinecap:'round' as const, strokeLinejoin:'round' as const, 'aria-hidden':true, ...props } }
export function GateMark(props: Props) { return <svg {...base(props)}><path d="M5 5h3.6v14H5zM15.4 5H19v14h-3.6z"/><path d="M8.6 10.8h6.8v2.4H8.6z"/><rect x="10.4" y="10.4" width="3.2" height="3.2" fill="currentColor" stroke="none"/></svg> }
export function ThinkIcon(props: Props) { return <svg {...base(props)}><circle cx="12" cy="12" r="7.5" strokeDasharray="34 14"/><circle cx="12" cy="12" r="2.25"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2"/></svg> }
export function WorkIcon(props: Props) { return <svg {...base(props)}><rect x="3.5" y="4.5" width="17" height="15" rx="3"/><path d="M3.5 9.5h17M9.5 9.5v10"/></svg> }
export function SearchIcon(props: Props) { return <svg {...base(props)}><path d="M4 11a7 7 0 1 0 14 0 7 7 0 0 0-14 0ZM16 16l4 4M8 11h6"/></svg> }
export function FileIcon(props: Props) { return <svg {...base(props)}><path d="M6 3h8l4 4v14H6zM14 3v5h5M9 13h6M9 17h5"/></svg> }
export function FolderIcon(props: Props) { return <svg {...base(props)}><path d="M3 7h7l2 2h9v10H3zM3 7V5h7l2 2"/></svg> }
export function ClockIcon(props: Props) { return <svg {...base(props)}><circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/></svg> }
export function ShieldIcon(props: Props) { return <svg {...base(props)}><path d="M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6zM8 12l3 3 5-6"/></svg> }
export function SlidersIcon(props: Props) { return <svg {...base(props)}><path d="M4 7h5M13 7h7M4 17h9M17 17h3"/><circle cx="11" cy="7" r="2"/><circle cx="15" cy="17" r="2"/></svg> }
export function PlusIcon(props: Props) { return <svg {...base(props)}><path d="M12 5v14M5 12h14"/></svg> }
export function ArrowIcon(props: Props) { return <svg {...base(props)}><path d="M5 12h14M13 6l6 6-6 6"/></svg> }
export function UpIcon(props: Props) { return <svg {...base(props)}><path d="M12 19V5M6 11l6-6 6 6"/></svg> }
export function StopIcon(props: Props) { return <svg {...base(props)}><rect x="7" y="7" width="10" height="10" rx="1" fill="currentColor" stroke="none"/></svg> }
export function AttachmentIcon(props: Props) { return <svg {...base(props)}><path d="M8 13l6-6a3 3 0 0 1 4 4l-8 8a5 5 0 0 1-7-7l8-8"/></svg> }
export function ChevronIcon(props: Props) { return <svg {...base(props)}><path d="M7 10l5 5 5-5"/></svg> }
export function CloseIcon(props: Props) { return <svg {...base(props)}><path d="M6 6l12 12M18 6L6 18"/></svg> }
export function CheckIcon(props: Props) { return <svg {...base(props)}><path d="M5 12l4 4L19 6"/></svg> }
export function MenuIcon(props: Props) { return <svg {...base(props)}><path d="M4 7h16M4 12h16M4 17h16"/></svg> }
export function PanelIcon(props: Props) { return <svg {...base(props)}><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M9 5v14"/></svg> }
export function HelpIcon(props: Props) { return <svg {...base(props)}><circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3 2.5c-.5.3-.5 1-.5 1.5M12 17h.01"/></svg> }
export function ExternalLinkIcon(props: Props) { return <svg {...base(props)}><path d="M14 4h6v6M20 4l-9 9M10 5H5v14h14v-5"/></svg> }
export function PlayIcon(props: Props) { return <svg {...base(props)} className={`si-optical-play ${props.className ?? ''}`.trim()}><path d="M8 5l11 7-11 7z"/></svg> }
export function BrainIcon(props: Props) { return <svg {...base(props)}><path d="M12 3.25 14.4 9.6 20.75 12l-6.35 2.4L12 20.75 9.6 14.4 3.25 12 9.6 9.6 12 3.25Z"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/></svg> }
export function CommandIcon(props: Props) { return <svg {...base(props)}><path d="M9 7V5a2 2 0 1 0-2 2h10a2 2 0 1 0-2-2v14a2 2 0 1 0 2-2H7a2 2 0 1 0 2 2V7Z"/></svg> }
export function TerminalIcon(props: Props) { return <svg {...base(props)}><rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3M13 15h4"/></svg> }
export function BrowserIcon(props: Props) { return <svg {...base(props)}><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M7 6.5h.01M10 6.5h.01"/></svg> }
export function ComputerIcon(props: Props) { return <svg {...base(props)}><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg> }
export function PluginIcon(props: Props) { return <svg {...base(props)}><path d="M9 3v5M15 3v5M7 8h10v4a5 5 0 0 1-10 0V8ZM12 17v4"/></svg> }
export function TodoIcon(props: Props) { return <svg {...base(props)}><path d="m3 6 2 2 4-4M11 6h10M3 12h4M11 12h10M3 18h4M11 18h10"/></svg> }
export function ThoughtIcon(props: Props) { return <svg {...base(props)}><path d="M5 7h14M5 12h10M5 17h6"/><path d="m16 15 2 2 4-5"/></svg> }
export function HelperIcon(props: Props) { return <svg {...base(props)}><rect x="8" y="8" width="11" height="11" rx="1"/><path d="M16 8V5H5v11h3"/></svg> }
export function BranchIcon(props: Props) { return <svg {...base(props)}><circle cx="6" cy="5" r="2"/><circle cx="18" cy="6" r="2"/><circle cx="6" cy="19" r="2"/><path d="M6 7v10M8 11h4a6 6 0 0 0 6-3"/></svg> }
export function AppearanceIcon(props: Props) { return <svg {...base(props)}><path d="M12 3a9 9 0 1 0 0 18h1.5a2.5 2.5 0 0 0 0-5H12a1.5 1.5 0 0 1 0-3h3a6 6 0 0 0 0-10h-3Z"/><path d="M7 8h.01M7 12h.01M7 16h.01"/></svg> }
export function MoonIcon(props: Props) { return <svg {...base(props)}><path d="M20 15.5A8.5 8.5 0 0 1 8.5 4 8.5 8.5 0 1 0 20 15.5Z"/></svg> }
export function KeyIcon(props: Props) { return <svg {...base(props)}><circle cx="8" cy="15" r="4"/><path d="m11 12 8-8M15 8l3 3M17 6l2 2"/></svg> }
export function RefreshIcon(props: Props) { return <svg {...base(props)}><path d="M20 7v5h-5M4 17v-5h5"/><path d="M18.5 9A7 7 0 0 0 6 6.5L4 9M17.5 15 20 17M5.5 15A7 7 0 0 0 18 17.5l2-2.5"/></svg> }
export function PinIcon(props: Props) { return <svg {...base(props)}><path d="M9 3.5h6M12 3.5v7.2M12 10.7 7.4 15v2h9.2v-2L12 10.7ZM12 17v3.5"/></svg> }
export function TagIcon(props: Props) { return <svg {...base(props)}><path d="M4 5.8A1.8 1.8 0 0 1 5.8 4h5.4a2 2 0 0 1 1.4.6l7 7a1.8 1.8 0 0 1 0 2.6l-5.6 5.6a1.8 1.8 0 0 1-2.6 0l-7-7A2 2 0 0 1 4 11.2Z"/><circle cx="8.4" cy="8.4" r="1.2"/></svg> }
export function ExportIcon(props: Props) { return <svg {...base(props)}><path d="M12 15V4M8.5 7.5 12 4l3.5 3.5"/><path d="M5 13v5.2A1.8 1.8 0 0 0 6.8 20h10.4a1.8 1.8 0 0 0 1.8-1.8V13"/></svg> }
