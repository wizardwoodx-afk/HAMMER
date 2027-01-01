import type { AgentTool } from '../../agent/tools/types'
import { calcTool } from './math/calc'
import { statsTool } from './math/stats'
import { solveTool } from './math/solve'
import { unitsTool } from './math/units'
import { regexTestTool } from './data/regexTest'
import { geoDistanceTool } from './data/geoDistance'
import { markdownTableTool } from './text/markdownTable'
import { ganttTool } from './planning/gantt'

export const utilityTools: AgentTool[] = [
  calcTool,
  statsTool,
  solveTool,
  unitsTool,
  regexTestTool,
  geoDistanceTool,
  markdownTableTool,
  ganttTool
]

export {
  calcTool,
  statsTool,
  solveTool,
  unitsTool,
  regexTestTool,
  geoDistanceTool,
  markdownTableTool,
  ganttTool
}
