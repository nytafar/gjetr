// One turn's items drawn with the AI Elements (aria) patterns. Each `t` maps to a pattern where one
// fits; where none does, the field is shown plainly (see README, "Mapping gaps").
import {
  BotIcon, BrainIcon, CircleCheckIcon, CircleDotIcon, CircleIcon, FileDiffIcon, FileIcon, FilePenIcon, FilePlusIcon,
  FileXIcon, GlobeIcon, ImageIcon, InfoIcon, ListChecksIcon, ListTodoIcon, MessageCircleQuestionIcon, NotebookPenIcon,
  PlugIcon, ScissorsIcon, SearchIcon, SquareTerminalIcon, TerminalIcon, TriangleAlertIcon, WrenchIcon, type LucideIcon,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Bubble, BubbleContent } from '@/components/ui/bubble'
import { CodeBlock, CodeBlockContent, CodeBlockHeader, CodeBlockTitle } from '@/components/ui/code-block'
import { Marker, MarkerContent, MarkerIcon } from '@/components/ui/marker'
import {
  Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceDescription, TraceIcon, TraceLine, TraceTitle,
} from '@/components/ui/trace'
import { mdHtml } from './md'
import type { Item, ToolCall, ToolKind, ToolStatus } from './types'

export function Md({ md, className }: { md: string; className?: string }) {
  return <div className={`md ${className ?? ''}`} dangerouslySetInnerHTML={{ __html: mdHtml(md) }} />
}

const KIND_ICON: Record<ToolKind, LucideIcon> = {
  read: FileIcon, search: SearchIcon, edit: FilePenIcon, write: FilePlusIcon, command: TerminalIcon, web: GlobeIcon,
  agent: BotIcon, todo: ListTodoIcon, question: MessageCircleQuestionIcon, mcp: PlugIcon, other: WrenchIcon,
}
const KIND_WORDS: Record<ToolKind, [string, string]> = {
  read: ['Read', 'file'], search: ['Searched', 'time'], edit: ['Edited', 'file'], write: ['Wrote', 'file'],
  command: ['Ran', 'command'], web: ['Fetched', 'page'], agent: ['Ran', 'agent'], todo: ['Updated', 'todo list'],
  question: ['Asked', 'question'], mcp: ['Called', 'MCP tool'], other: ['Used', 'tool'],
}
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : w.endsWith('s') ? 'es' : 's'}`
const secs = (ms?: number) => (ms === undefined ? '' : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`)
const cutNote = (c?: { omitted: number }) => (c ? `… ${c.omitted.toLocaleString()} characters cut by the host` : '')

/** Trace has running / error / pending; our seven statuses fold into those, the rest shows in the title. */
function traceStatus(s: ToolStatus): 'running' | 'error' | 'pending' | undefined {
  if (s === 'running') return 'running'
  if (s === 'error' || s === 'lost') return 'error'
  if (s === 'pending') return 'pending'
  return undefined
}
const STATUS_WORD: Partial<Record<ToolStatus, string>> = { declined: 'Denied', lost: 'Lost', unknown: 'Unknown', pending: 'Waiting', error: 'Failed' }

function CallLine({ call }: { call: ToolCall }) {
  const Icon = KIND_ICON[call.kind] ?? WrenchIcon
  const word = STATUS_WORD[call.status]
  const meta = [call.name, call.exitCode !== undefined && call.exitCode !== 0 ? `exit ${call.exitCode}` : '', secs(call.durationMs)].filter(Boolean).join(' · ')
  const line = (
    <TraceLine status={traceStatus(call.status)}>
      <TraceIcon><Icon /></TraceIcon>
      <TraceTitle>{word ? `${word}: ` : ''}{call.title || call.name}</TraceTitle>
      <TraceDescription>{meta}</TraceDescription>
    </TraceLine>
  )
  if (call.subagent) return <SubagentCall call={call} />
  const body = call.output ?? call.raw
  if (!body) return line
  return (
    <TraceCollapsible>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <CodeBlock size="sm">
          <CodeBlockContent wrap className="max-h-64">{body}{call.outputCut ? `\n${cutNote(call.outputCut)}` : ''}</CodeBlockContent>
        </CodeBlock>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
}

/** Subagent pattern: a collapsible line whose content is the run's latest step and its report. */
function SubagentCall({ call }: { call: ToolCall }) {
  const s = call.subagent!
  return (
    <TraceCollapsible>
      <TraceCollapsibleTrigger>
        <TraceLine status={s.running ? 'running' : traceStatus(call.status)}>
          <TraceIcon><BotIcon /></TraceIcon>
          <TraceTitle>{s.running ? 'Running' : 'Ran'} {s.label}: {call.title}</TraceTitle>
          <TraceDescription>{plural(s.calls, 'call')}{call.durationMs ? ` · ${secs(call.durationMs)}` : ''}</TraceDescription>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="flex flex-col gap-3">
        {s.latest && (
          <Trace>
            <TraceLine status={s.running ? 'running' : undefined}>
              <TraceIcon><CircleDotIcon /></TraceIcon>
              <TraceTitle>{s.latest}</TraceTitle>
            </TraceLine>
          </Trace>
        )}
        {s.reportMd && <Md md={s.reportMd} className="text-sm" />}
        {s.reportCut && <p className="text-xs text-muted-foreground">{cutNote(s.reportCut)}</p>}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
}

/** Our `tools` group (a run of calls folded per turn) has no pattern of its own: a Trace collapsible
 * summarising the counts, holding one Tool line per call. */
function ToolsGroup({ item }: { item: Extract<Item, { t: 'tools' }> }) {
  const parts = (Object.entries(item.counts) as [ToolKind, number][]).map(([k, n]) => {
    const [verb, noun] = KIND_WORDS[k]
    return `${verb} ${plural(n, noun)}`
  })
  const summary = parts.join(', ') || plural(item.calls.length, 'call')
  const running = item.state === 'running'
  const single = item.calls.length === 1 && !item.more
  if (single) return <Trace><CallLine call={item.calls[0]} /></Trace>
  return (
    <Trace>
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine status={running ? 'running' : item.failed ? 'error' : undefined}>
            <TraceIcon>{item.state === 'waiting' ? <TriangleAlertIcon /> : <WrenchIcon />}</TraceIcon>
            <TraceTitle>{summary}</TraceTitle>
            <TraceDescription>{[item.failed ? `${item.failed} failed` : '', item.state === 'waiting' ? 'waiting for you' : '', secs(item.durationMs)].filter(Boolean).join(' · ')}</TraceDescription>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <Trace>
            {item.calls.map((c) => <CallLine key={c.id} call={c} />)}
            {item.more ? <TraceLine status="pending"><TraceTitle>{item.more} more calls not sent</TraceTitle></TraceLine> : null}
          </Trace>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  )
}

const OP_ICON = { created: FilePlusIcon, edited: FilePenIcon, deleted: FileXIcon }

export function ItemView({ item }: { item: Item }) {
  switch (item.t) {
    case 'text':
      return item.phase === 'commentary'
        ? <Md md={item.md} className="text-muted-foreground" />
        : <><Md md={item.md} />{item.cut && <p className="text-xs text-muted-foreground">{cutNote(item.cut)}</p>}</>
    case 'thinking': // Reasoning pattern
      return (
        <Trace>
          {item.md ? (
            <TraceCollapsible>
              <TraceCollapsibleTrigger>
                <TraceLine><TraceIcon><BrainIcon /></TraceIcon><TraceTitle>Thought{item.seconds ? ` for ${Math.round(item.seconds)} s` : ''}</TraceTitle></TraceLine>
              </TraceCollapsibleTrigger>
              <TraceCollapsibleContent><Md md={item.md} className="text-sm text-muted-foreground" /></TraceCollapsibleContent>
            </TraceCollapsible>
          ) : (
            <TraceLine><TraceIcon><BrainIcon /></TraceIcon><TraceTitle>Thought{item.seconds ? ` for ${Math.round(item.seconds)} s` : ''}</TraceTitle><TraceDescription>hidden</TraceDescription></TraceLine>
          )}
        </Trace>
      )
    case 'tools':
      return <ToolsGroup item={item} />
    case 'change': { // a Tool line; File Tree would fit a turn's set of changes, not one
      const Icon = OP_ICON[item.op]
      return (
        <Trace>
          <TraceLine status={traceStatus(item.status)}>
            <TraceIcon><Icon /></TraceIcon>
            <TraceTitle>{item.op[0].toUpperCase() + item.op.slice(1)} {item.path}</TraceTitle>
            <TraceDescription>
              {item.added !== undefined && <span style={{ color: 'var(--ok)' }}>+{item.added} </span>}
              {item.removed !== undefined && <span className="text-destructive">−{item.removed}</span>}
            </TraceDescription>
          </TraceLine>
        </Trace>
      )
    }
    case 'sources': // Sources pattern
      return (
        <Trace>
          <TraceCollapsible>
            <TraceCollapsibleTrigger>
              <TraceLine><TraceIcon><GlobeIcon /></TraceIcon><TraceTitle>Used {plural(item.links.length, 'source')}{item.query ? ` for “${item.query}”` : ''}</TraceTitle></TraceLine>
            </TraceCollapsibleTrigger>
            <TraceCollapsibleContent>
              <ul className="flex flex-col gap-1 text-sm">
                {item.links.map((l) => <li key={l.url}><a className="underline" style={{ color: 'var(--link)' }} href={l.url} target="_blank" rel="noreferrer">{l.title ?? l.url}</a></li>)}
              </ul>
            </TraceCollapsibleContent>
          </TraceCollapsible>
        </Trace>
      )
    case 'steer': // no pattern: a message sent into a running turn; drawn as a small end-aligned bubble
      return (
        <div className="flex flex-col items-end gap-1 self-end">
          <span className="text-xs text-muted-foreground">Steered{item.spoken ? ' by voice' : ''}</span>
          <Bubble align="end" variant="muted"><BubbleContent>{item.text}</BubbleContent></Bubble>
        </div>
      )
    case 'notice': // Marker
      return (
        <Marker>
          <MarkerIcon>{item.tone === 'warn' ? <TriangleAlertIcon /> : <InfoIcon />}</MarkerIcon>
          <MarkerContent>{item.text}</MarkerContent>
        </Marker>
      )
    case 'compaction': // Marker, with the summary behind a collapsible
      return (
        <div className="flex flex-col gap-2">
          <Marker>
            <MarkerIcon><ScissorsIcon /></MarkerIcon>
            <MarkerContent>
              Context compacted{item.trigger ? ` (${item.trigger})` : ''}
              {item.preTokens ? ` · ${Math.round(item.preTokens / 1000)}k → ${item.postTokens ? Math.round(item.postTokens / 1000) + 'k' : '?'} tokens` : ''}
            </MarkerContent>
          </Marker>
          {item.md && (
            <Trace>
              <TraceCollapsible>
                <TraceCollapsibleTrigger><TraceLine><TraceIcon><NotebookPenIcon /></TraceIcon><TraceTitle>Summary</TraceTitle></TraceLine></TraceCollapsibleTrigger>
                <TraceCollapsibleContent><Md md={item.md} className="text-sm text-muted-foreground" /></TraceCollapsibleContent>
              </TraceCollapsible>
            </Trace>
          )}
        </div>
      )
    case 'shell': // Terminal pattern: the command as the block's title
      return (
        <CodeBlock size="sm">
          <CodeBlockHeader><CodeBlockTitle><SquareTerminalIcon />{item.command}</CodeBlockTitle></CodeBlockHeader>
          <CodeBlockContent wrap className="max-h-64">{item.stdout ?? ''}{item.stderr ? `\n${item.stderr}` : ''}{item.cut ? `\n${cutNote(item.cut)}` : ''}</CodeBlockContent>
        </CodeBlock>
      )
    case 'todo': { // Queue pattern
      const left = item.items.filter((i) => i.status !== 'completed')
      const done = item.items.filter((i) => i.status === 'completed')
      return (
        <Trace>
          {item.explanation && <TraceLine><TraceTitle>{item.explanation}</TraceTitle></TraceLine>}
          <TraceCollapsible defaultExpanded>
            <TraceCollapsibleTrigger><TraceLine><TraceIcon><ListTodoIcon /></TraceIcon><TraceTitle>{left.length} to do</TraceTitle></TraceLine></TraceCollapsibleTrigger>
            <TraceCollapsibleContent>
              <Trace>
                {left.map((i, n) => (
                  <TraceLine key={n} status={i.status === 'in_progress' ? 'running' : undefined}>
                    <TraceIcon>{i.status === 'in_progress' ? <CircleDotIcon /> : <CircleIcon />}</TraceIcon><TraceTitle>{i.text}</TraceTitle>
                  </TraceLine>
                ))}
              </Trace>
            </TraceCollapsibleContent>
          </TraceCollapsible>
          {done.length > 0 && (
            <TraceCollapsible>
              <TraceCollapsibleTrigger><TraceLine><TraceIcon><ListChecksIcon /></TraceIcon><TraceTitle>{done.length} completed</TraceTitle></TraceLine></TraceCollapsibleTrigger>
              <TraceCollapsibleContent>
                <Trace>{done.map((i, n) => <TraceLine key={n}><TraceIcon><CircleCheckIcon /></TraceIcon><TraceTitle>{i.text}</TraceTitle></TraceLine>)}</Trace>
              </TraceCollapsibleContent>
            </TraceCollapsible>
          )}
        </Trace>
      )
    }
    case 'asked': // no pattern for an answered Questionnaire: shown plainly
      return (
        <div className="flex flex-col gap-2 rounded-lg border p-3 text-sm">
          <div className="flex items-center gap-2 text-muted-foreground"><MessageCircleQuestionIcon className="size-4" />{item.dismissed ? 'Question dismissed' : 'Answered'}</div>
          {item.questions.map((q, i) => (
            <div key={i} className="flex flex-col gap-1">
              <div className="font-medium">{q.header ? `${q.header}: ` : ''}{q.question}</div>
              <div className="flex flex-wrap gap-1">
                {q.options.map((o) => <Badge key={o} variant={q.chosen.includes(o) ? 'default' : 'outline'}>{o}</Badge>)}
                {q.other && <Badge variant="secondary">Other: {q.other}</Badge>}
              </div>
            </div>
          ))}
        </div>
      )
    case 'plan': // Plan pattern is a list of steps; ours is a Markdown plan with an outcome
      return (
        <Trace>
          <TraceCollapsible defaultExpanded={item.outcome === 'pending'}>
            <TraceCollapsibleTrigger>
              <TraceLine status={item.outcome === 'rejected' ? 'error' : item.outcome === 'pending' ? 'pending' : undefined}>
                <TraceIcon><NotebookPenIcon /></TraceIcon><TraceTitle>Plan {item.outcome}</TraceTitle>
              </TraceLine>
            </TraceCollapsibleTrigger>
            <TraceCollapsibleContent><Md md={item.md} className="text-sm" />{item.feedback && <p className="mt-2 text-sm text-muted-foreground">Feedback: {item.feedback}</p>}</TraceCollapsibleContent>
          </TraceCollapsible>
        </Trace>
      )
    case 'diff':
      return (
        <CodeBlock size="sm">
          <CodeBlockHeader><CodeBlockTitle><FileDiffIcon />{item.files.length === 1 ? item.files[0] : plural(item.files.length, 'file')}</CodeBlockTitle></CodeBlockHeader>
          <CodeBlockContent className="max-h-80">{item.unified}</CodeBlockContent>
        </CodeBlock>
      )
    case 'image':
      return <div className="flex items-center gap-2 text-sm text-muted-foreground"><ImageIcon className="size-4" />Image ({item.mediaType}); bytes not in this demo</div>
  }
}
