import { makeIcon } from './core'

/**
 * SelfImpulse — agent-domain glyphs.
 *
 * The icon vocabulary specific to the run console: model thinking,
 * tool calls, branches, traces, telemetry. Authored on the same grid
 * and engine as `core.tsx` so weight and stroke language never drift.
 */

export const BrainIcon = makeIcon('Brain', {
  d: [
    'M9.5 2A2.5 2.5 0 0 1 12 4.5v15a2.5 2.5 0 0 1-4.96.44 2.5 2.5 0 0 1-2.96-3.08A3 3 0 0 1 3 14a3 3 0 0 1 .34-1.4A2.5 2.5 0 0 1 4.5 8.5 2.5 2.5 0 0 1 7 6a2.5 2.5 0 0 1 2.5-4Z',
    'M14.5 2A2.5 2.5 0 0 0 12 4.5v15a2.5 2.5 0 0 0 4.96.44 2.5 2.5 0 0 0 2.96-3.08A3 3 0 0 0 21 14a3 3 0 0 0-.34-1.4A2.5 2.5 0 0 0 19.5 8.5 2.5 2.5 0 0 0 17 6a2.5 2.5 0 0 0-2.5-4Z'
  ]
})
export const BotIcon = makeIcon('Bot', {
  d: [
    'M12 8V4',
    'M8.5 4h7',
    'M4 12h16v8H4z',
    'M2 12h2',
    'M20 12h2',
    'M9 16h.01',
    'M15 16h.01',
    'M9 19h6'
  ],
  weight: 1.75
})
export const CpuIcon = makeIcon('Cpu', {
  d: [
    'M4 4h16v16H4z',
    'M9 9h6v6H9z',
    'M9 1v3',
    'M15 1v3',
    'M9 20v3',
    'M15 20v3',
    'M1 9h3',
    'M1 15h3',
    'M20 9h3',
    'M20 15h3'
  ],
  weight: 1.5
})
export const CircuitIcon = makeIcon('Circuit', {
  d: [
    'M2 12h4',
    'M18 12h4',
    'M12 2v4',
    'M12 18v4',
    'M7.5 7.5 9 9',
    'M15 9l1.5-1.5',
    'M9 15l-1.5 1.5',
    'M16.5 16.5 15 15'
  ],
  circles: [{ cx: 12, cy: 12, r: 3 }]
})
export const GitBranchIcon = makeIcon('GitBranch', {
  d: ['M6 3v12', 'M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z', 'M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z', 'M18 9a9 9 0 0 1-9 9'],
  weight: 1.75
})
export const GitCommitIcon = makeIcon('GitCommit', {
  d: ['M12 3v6', 'M12 15v6'],
  circles: [{ cx: 12, cy: 12, r: 3 }]
})
export const GitMergeIcon = makeIcon('GitMerge', {
  d: ['M6 3v12', 'M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z', 'M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z', 'M18 9a9 9 0 0 1-9 9'],
  weight: 1.75
})
export const GitPullRequestIcon = makeIcon('GitPullRequest', {
  d: ['M18 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z', 'M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z', 'M6 3v12', 'M18 9v6']
})
export const WorkflowIcon = makeIcon('Workflow', {
  d: ['M3 3h5v5H3z', 'M16 3h5v5h-5z', 'M16 16h5v5h-5z', 'M8 5.5h8', 'M18 8v8']
})
export const NetworkIcon = makeIcon('Network', {
  d: ['M12 16v-4', 'M8 6.5 6 8', 'm16 6.5 2 1.5', 'M12 2v4'],
  circles: [
    { cx: 12, cy: 18, r: 3 },
    { cx: 5, cy: 10, r: 2.5 },
    { cx: 19, cy: 10, r: 2.5 },
    { cx: 12, cy: 4, r: 2 }
  ],
  weight: 1.5
})
export const ShareIcon = makeIcon('Share', {
  d: ['M18 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z', 'M6 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z', 'M18 22a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z', 'm8.6 13.5 6.8 4', 'm15.4 6.5-6.8 4']
})
export const ActivityIcon = makeIcon('Activity', {
  d: ['M22 12h-4l-3 8L9 4l-3 8H2']
})
export const PulseIcon = makeIcon('Pulse', {
  d: ['M2 12h3l2-7 3 14 3-9 2 4h2', 'M19 12h3']
})
export const GaugeIcon = makeIcon('Gauge', {
  d: ['m12 14 4-4', 'M3.34 19a10 10 0 1 1 17.32 0']
})
export const TargetIcon = makeIcon('Target', {
  d: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z', 'M12 18a6 6 0 1 0 0-12 6 6 0 0 0 0 12Z'],
  circles: [{ cx: 12, cy: 12, r: 2 }]
})
export const CrosshairIcon = makeIcon('Crosshair', {
  d: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z', 'M22 12h-4', 'M6 12H2', 'M12 6V2', 'M12 22v-4']
})
export const TrophyIcon = makeIcon('Trophy', {
  d: [
    'M6 9H4.5a2.5 2.5 0 0 1 0-5H6',
    'M18 9h1.5a2.5 2.5 0 0 0 0-5H18',
    'M4 22h16',
    'M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22',
    'M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22',
    'M18 2H6v7a6 6 0 0 0 12 0V2Z'
  ]
})
export const CrownIcon = makeIcon('Crown', {
  d: ['m2 4 3 12h14l3-12-6 7-4-7-4 7-6-7Z']
})
export const MedalIcon = makeIcon('Medal', {
  d: ['M7.2 11.3 5 4h14l-2.2 7.3'],
  circles: [{ cx: 12, cy: 16, r: 6 }]
})
export const RocketIcon = makeIcon('Rocket', {
  d: [
    'M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09Z',
    'm12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2Z',
    'M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0',
    'M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5'
  ]
})
export const FlameIcon = makeIcon('Flame', {
  d: [
    'M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5Z'
  ]
})
export const BinaryIcon = makeIcon('Binary', {
  d: ['M6 3v5', 'M6 11v3a3 3 0 0 0 3 3h9', 'M10 6H4', 'M17 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z', 'M17 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z']
})
export const BracesIcon = makeIcon('Braces', {
  d: ['M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5c0 1.1.9 2 2 2h1', 'M16 21h1a2 2 0 0 0 2-2v-5c0-1.1.9-2 2-2a2 2 0 0 1-2-2V5a2 2 0 0 0-2-2h-1']
})
export const BracketsIcon = makeIcon('Brackets', {
  d: ['M7 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h2', 'M17 4h2a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-2']
})
export const WebhookIcon = makeIcon('Webhook', {
  d: [
    'M18 16.98h-5.99c-1.66 0-3.01-1.34-3.01-3s1.34-3 3-3',
    'm13 11h1a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-1',
    'm20.97 9c.02.33.03.66.03 1a10 10 0 0 1-1.19 4.75',
    'M5.26 6.5A10 10 0 0 1 20.97 9',
    'M7 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z',
    'M18 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z',
    'M7 19h11'
  ],
  weight: 1.5
})
export const PlugIcon = makeIcon('Plug', {
  d: ['M12 22v-5', 'M9 8V2', 'M15 8V2', 'M6 8h12v4a6 6 0 0 1-12 0V8Z']
})
export const PlugConnectedIcon = makeIcon('PlugConnected', {
  d: ['m9 7 1-4 1 4v10l-1 4-1-4V7Z', 'M22 12H12', 'm15 4 3 3-3 3', 'M18 18l3-3-3-3']
})
export const CableIcon = makeIcon('Cable', {
  d: ['M17 3v4', 'M19 5h-4', 'M11 21l2-2a3 3 0 0 0 0-4l-1-1', 'm13 13-1-1a3 3 0 0 0-4 0l-2 2', 'm17 17 4-4', 'M3 21l4-4']
})
export const RadioIcon = makeIcon('Radio', {
  d: ['M4.9 19.1C1 15.2 1 8.8 4.9 4.9', 'M19.1 4.9C23 8.8 23 15.2 19.1 19.1', 'M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5', 'M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5'],
  weight: 1.5
})
export const ScanIcon = makeIcon('Scan', {
  d: ['M3 7V5a2 2 0 0 1 2-2h2', 'M17 3h2a2 2 0 0 1 2 2v2', 'M21 17v2a2 2 0 0 1-2 2h-2', 'M7 21H5a2 2 0 0 1-2-2v-2', 'M7 12h10']
})
export const ScanSearchIcon = makeIcon('ScanSearch', {
  d: ['M3 7V5a2 2 0 0 1 2-2h2', 'M17 3h2a2 2 0 0 1 2 2v2', 'M21 17v2a2 2 0 0 1-2 2h-2', 'M7 21H5a2 2 0 0 1-2-2v-2'],
  circles: [{ cx: 11, cy: 11, r: 3 }]
})
export const RadarIcon = makeIcon('Radar', {
  d: ['M19.07 4.93A10 10 0 0 0 6.99 3.34', 'M4 6h.01', 'M2.29 9.5a10 10 0 1 1 12.2 12.2', 'm15 9-3.5 5.5', 'm12 15-1 1'],
  weight: 1.5
})
export const SatelliteIcon = makeIcon('Satellite', {
  d: ['m13 7 4 4', 'm3 21 4-4', 'm11 5 2 2', 'm17.5 11-2.5 2.5-3-3L14.5 8 17.5 11Z', 'm17 4 3 3', 'm21 4-3 3', 'M7.5 10.5 10 13l-3 3-2.5-2.5 3-3Z']
})
export const AntennaIcon = makeIcon('Antenna', {
  d: ['M12 12v10', 'M4.8 10.6a10 10 0 0 1 14.4 0', 'M8 13.8a6 6 0 0 1 8 0'],
  circles: [{ cx: 12, cy: 9, r: 1.5 }]
})
export const CrossedHairIcon = makeIcon('CrossedHair', {
  d: ['M12 3v3', 'M12 18v3', 'M3 12h3', 'M18 12h3', 'm5 5 2 2', 'm17 17 2 2', 'm19 5-2 2', 'm7 17-2 2']
})
export const BoxesIcon = makeIcon('Boxes', {
  d: [
    'M7 16.5 2 14v-5l5-2.5L12 9v5z',
    'M12 9 7 6.5v-5L12 -1l5 2.5v5z',
    'M17 16.5 12 14v-5l5-2.5L22 9v5z'
  ],
  weight: 1.5
})
export const PackageIcon = makeIcon('Package', {
  d: [
    'm7.5 4.27 9 5.15',
    'M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z',
    'm3.3 7 8.7 5 8.7-5',
    'M12 22V12'
  ]
})
export const BlocksIcon = makeIcon('Blocks', {
  d: ['M3 3h8v8H3z', 'M13 3h8v8h-8z', 'M3 13h8v8H3z', 'M13 13h3v3h-3z', 'M18 13h3v3h-3z', 'M13 18h3v3h-3z', 'M18 18h3v3h-3z']
})
export const MatrixIcon = makeIcon('Matrix', {
  d: ['M3 3h18v18H3z', 'M3 9h18', 'M3 15h18', 'M9 3v18', 'M15 3v18']
})
export const WaffleIcon = makeIcon('Waffle', {
  d: [
    'M4 4h3v3H4z',
    'M10.5 4h3v3h-3z',
    'M17 4h3v3h-3z',
    'M4 10.5h3v3H4z',
    'M10.5 10.5h3v3h-3z',
    'M17 10.5h3v3h-3z',
    'M4 17h3v3H4z',
    'M10.5 17h3v3h-3z',
    'M17 17h3v3h-3z'
  ],
  weight: 1.5
})
export const GridHeatIcon = makeIcon('GridHeat', {
  d: ['M4 4h5v5H4z', 'M15 4h5v5h-5z', 'M4 15h5v5H4z'],
  fill: ['M15 15h5v5h-5z'],
  weight: 1.5
})
export const TrendUpIcon = makeIcon('TrendUp', {
  d: ['m22 7-8.5 8.5-5-5L2 17', 'M16 7h6v6']
})
export const TrendDownIcon = makeIcon('TrendDown', {
  d: ['m22 17-8.5-8.5-5 5L2 7', 'M16 17h6v-6']
})
export const TrendFlatIcon = makeIcon('TrendFlat', { d: ['M2 12h6l3-3 4 6 3-3h4'] })
export const BarChartIcon = makeIcon('BarChart', { d: ['M12 20V10', 'M18 20V4', 'M6 20v-4'] })
export const LineChartIcon = makeIcon('LineChart', { d: ['M3 3v18h18', 'm19 9-5 5-4-4-3 3'] })
export const AreaChartIcon = makeIcon('AreaChart', {
  d: ['M3 3v18h18', 'm19 9-5 5-4-4-3 3', 'M3 15l4-4 4 4 5-5 5 5']
})
export const PieChartIcon = makeIcon('PieChart', {
  d: ['M21.21 15.89A10 10 0 1 1 8 2.83', 'M22 12A10 10 0 0 0 12 2v10z']
})
export const CandlestickIcon = makeIcon('Candlestick', {
  d: ['M6 2v4', 'M6 18v4', 'M4 6h4v12H4z', 'M17 5v3', 'M17 16v3', 'M15 8h4v8h-4z']
})
export const ScatterIcon = makeIcon('Scatter', {
  d: ['M3 3v18h18'],
  fill: ['M8 15a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8Z', 'M12 11a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8Z', 'M16.5 7.5a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8Z', 'M18.5 13.5a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8Z', 'M11 6a1.4 1.4 0 1 0 0 2.8A1.4 1.4 0 0 0 11 6Z']
})
export const SunIcon = makeIcon('Sun', {
  d: [
    'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z',
    'M12 1v2',
    'M12 21v2',
    'M4.2 4.2l1.4 1.4',
    'M18.4 18.4l1.4 1.4',
    'M1 12h2',
    'M21 12h2',
    'M4.2 19.8l1.4-1.4',
    'M18.4 5.6l1.4-1.4'
  ],
  weight: 2
})
export const MoonIcon = makeIcon('Moon', { d: ['M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z'] })
export const ContrastIcon = makeIcon('Contrast', {
  d: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z', 'M12 2a10 10 0 0 1 0 20 10 10 0 0 0 0-20Z', 'M12 2v20'],
  weight: 1.5
})
export const PaletteIcon = makeIcon('Palette', {
  d: [
    'M12 22a10 10 0 1 1 10-10c0 1.66-1.34 3-3 3h-2.2a2 2 0 0 0-1.4 3.4l.4.4a2 2 0 0 1-1.4 3.4 10 10 0 0 1-2.4-.2Z'
  ],
  weight: 1.5
})
export const DropletIcon = makeIcon('Droplet', {
  d: ['M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5S13 5 12 2c-1 3-2 5.9-4 7.5S5 13 5 15a7 7 0 0 0 7 7Z']
})
export const SwatchBookIcon = makeIcon('SwatchBook', {
  d: ['M11 3a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h9a1 1 0 0 0 1-1V4a1 1 0 0 0-1-1z', 'M11 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h4', 'M11 8h8', 'M11 12h8', 'M11 16h5'],
  weight: 1.5
})
export const TypeIcon = makeIcon('Type', { d: ['M4 7V4h16v3', 'M9 20h6', 'M12 4v16'] })
export const AlignLeftIcon = makeIcon('AlignLeft', { d: ['M3 4h18', 'M3 9h12', 'M3 14h15', 'M3 19h9'] })
export const AlignCenterIcon = makeIcon('AlignCenter', { d: ['M3 4h18', 'M6 9h12', 'M4.5 14h15', 'M7.5 19h9'] })
export const AlignRightIcon = makeIcon('AlignRight', { d: ['M3 4h18', 'M9 9h12', 'M6 14h15', 'M12 19h9'] })
export const QuoteIcon = makeIcon('Quote', {
  d: ['M3 21c3.5-1 5-3.5 5-7V6H3v8h5', 'M16 21c3.5-1 5-3.5 5-7V6h-5v8h5'],
  weight: 1.5
})
export const HashIcon = makeIcon('Hash', { d: ['M4 9h16', 'M4 15h16', 'M10 3 8 21', 'M16 3l-2 18'] })
export const AtSignIcon = makeIcon('AtSign', {
  d: ['M16 12a4 4 0 1 0-8 0 4 4 0 0 0 8 0Z', 'm16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8']
})
export const KeyIcon = makeIcon('Key', {
  d: ['m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4', 'm21 2-9.6 9.6', 'M15.5 7.5a5.5 5.5 0 1 0-7 7 5.5 5.5 0 0 0 7-7Z']
})
export const FingerprintIcon = makeIcon('Fingerprint', {
  d: [
    'M2 12C2 6.5 6.5 2 12 2a10 10 0 0 1 8 4',
    'M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 12 0c0 3-.5 6-1.5 8.5',
    'M12 12a6 6 0 0 0-6 6c0 1 .2 2 .5 3',
    'M12 18c.2 2 .5 3.5.5 3.5',
    'M8 12a8 8 0 0 1 8-8'
  ],
  weight: 1.5
})
