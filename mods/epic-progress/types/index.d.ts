export type TeamCount = { project: string; done: number; total: number }
export type EpicRow = {
  key: string
  name: string
  done: number
  total: number
  pointsDone: number
  pointsTotal: number
  teams: TeamCount[]
  input: string
}
export type Risk = { risk: string; owner: string; ask: string }
export type Program = {
  status: 'On track' | 'At risk' | 'Off track'
  why: string
  highlights: string[]
  risks: Risk[]
  changed: string[]
  decisions: string
  dataQuality: string[]
}
export type LastUsage = { calls: number; inTok: number; outTok: number; at: number }
export type Snapshot = { rows: EpicRow[]; refreshedAt: number; error: string | null; lastUsage: LastUsage | null; program: Program | null; programStale: boolean; programBusy: boolean }

declare module 'claude-code' {
  interface PluginState {
    'epic-progress': { snapshot: Snapshot | null }
  }
}
