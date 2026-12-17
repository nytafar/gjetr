// A copy of the wire turn model's shapes (gjetr-live packages/conversation/src/model.ts), loose where
// the demo does not care. The data in public/data/*.json is that model, written by scripts/export-turns.ts.
export type ToolKind = 'read' | 'search' | 'edit' | 'write' | 'command' | 'web' | 'agent' | 'todo' | 'question' | 'mcp' | 'other'
export type ToolStatus = 'pending' | 'running' | 'done' | 'error' | 'declined' | 'unknown' | 'lost'
export type Cut = { omitted: number }
export interface ToolCall {
  id: string; kind: ToolKind; name: string; title: string; status: ToolStatus
  exitCode?: number; durationMs?: number; output?: string; outputCut?: Cut; raw?: string; continues?: string
  subagent?: { label: string; running: boolean; calls: number; latest?: string; reportMd?: string; reportCut?: Cut }
}
export type Item =
  | { key: string; t: 'text'; md: string; cut?: Cut; phase?: 'commentary' | 'final' }
  | { key: string; t: 'thinking'; md: string | null; seconds?: number }
  | { key: string; t: 'tools'; state: 'running' | 'waiting' | 'settled'; counts: Partial<Record<ToolKind, number>>; failed: number; durationMs?: number; calls: ToolCall[]; more?: number }
  | { key: string; t: 'change'; path: string; op: 'created' | 'edited' | 'deleted'; added?: number; removed?: number; status: ToolStatus }
  | { key: string; t: 'sources'; query?: string; links: { url: string; title?: string }[] }
  | { key: string; t: 'steer'; text: string; cut?: Cut; spoken?: boolean }
  | { key: string; t: 'notice'; text: string; tone: 'info' | 'warn' | 'recap'; at: string }
  | { key: string; t: 'compaction'; md: string | null; trigger?: 'auto' | 'manual'; preTokens?: number; postTokens?: number }
  | { key: string; t: 'shell'; command: string; stdout: string | null; stderr: string; cut?: Cut }
  | { key: string; t: 'todo'; explanation?: string; items: { text: string; status: 'pending' | 'in_progress' | 'completed' }[] }
  | { key: string; t: 'asked'; dismissed: boolean; questions: { header?: string; question: string; options: string[]; chosen: string[]; other?: string }[] }
  | { key: string; t: 'plan'; md: string; cut?: Cut; outcome: 'approved' | 'rejected' | 'pending'; feedback?: string }
  | { key: string; t: 'diff'; unified: string; cut?: Cut; files: string[] }
  | { key: string; t: 'image'; mediaType: string; ref: string }
export interface Turn {
  id: string; n: number
  prompt: { text: string; cut?: Cut; spoken?: boolean; mode?: string; images?: number } | null
  items: Item[]; live: boolean; outcome?: 'completed' | 'aborted' | 'failed'
  startedAt?: string; endedAt?: string; workedMs?: number; waitedMs?: number; backgroundRunning?: number
}
export interface Facts {
  title?: string; cwd?: string; branch?: string; version?: string
  model?: { value?: string; label?: string }; effort?: { value?: string }; mode?: { value?: string }
  context?: { used: number; window?: number }
}
export interface Session { source: string; lines: number; totalTurns: number; earlier: number; facts: Facts; pending: unknown; inAgent: unknown[]; turns: Turn[] }
