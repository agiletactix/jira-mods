export type Item = { key: string; summary: string; days: number; unsure: boolean; aged: boolean; waiting: boolean }
export type Column = { name: string; limit: number | null; count: number; over: boolean; items: Item[]; more: number }
export type WaitingItem = { key: string; summary: string; status: string; days: number; unsure: boolean }
export type BoardView = {
  name: string
  error: string | null
  total: number
  truncated: boolean
  columns: Column[]
  waiting: WaitingItem[]
}
export type Snapshot = {
  boards: BoardView[]
  refreshedAt: number
  error: string | null
  waitingLabel: string
  agingDays: number
}

declare module 'claude-code' {
  interface PluginState {
    'wip-board': { snapshot: Snapshot | null }
  }
}
