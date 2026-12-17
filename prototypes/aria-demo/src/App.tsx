import { useEffect, useMemo, useState } from 'react'
import {
  ArrowUpIcon, ClockIcon, GitBranchIcon, ListOrderedIcon, PencilIcon, PlusIcon, SendHorizontalIcon, SquareIcon, TerminalIcon, Trash2Icon,
} from 'lucide-react'
import { Bubble, BubbleContent } from '@/components/ui/bubble'
import { Button } from '@/components/ui/button'
import { HoverCard, HoverCardTrigger } from '@/components/ui/hover-card'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from '@/components/ui/input-group'
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@/components/ui/item'
import { Message, MessageContent, MessageFooter } from '@/components/ui/message'
import {
  MessageScroller, MessageScrollerButton, MessageScrollerContent, MessageScrollerItem, MessageScrollerProvider, MessageScrollerViewport,
} from '@/components/ui/message-scroller'
import { Progress } from '@/components/ui/progress'
import {
  Questionnaire, QuestionnaireActions, QuestionnaireChoice, QuestionnaireChoices, QuestionnaireDescription, QuestionnaireInput,
  QuestionnaireItem, QuestionnaireSubmit, QuestionnaireTitle,
} from '@/components/ui/questionnaire'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { ItemView } from './items'
import type { Session, Turn } from './types'

const DATASETS = { this: { file: 'this-session.json', label: 'This chat' }, long: { file: 'long-session.json', label: 'Long' } } as const
const THEMES = { natt: { label: 'Natt', dark: true }, nova: { label: 'Nova', dark: false }, ledger: { label: 'Ledger', dark: false } } as const
type DatasetId = keyof typeof DATASETS
type ThemeId = keyof typeof THEMES

const params = new URLSearchParams(location.search)
const pick = <T extends string>(name: string, ok: readonly T[], dflt: T): T => {
  const v = params.get(name) as T | null
  return v && ok.includes(v) ? v : dflt
}

function applyTheme(t: ThemeId) {
  const root = document.documentElement
  root.dataset.theme = t
  root.classList.toggle('dark', THEMES[t].dark)
}

const fmtMs = (ms?: number) => {
  if (ms === undefined) return ''
  const s = Math.round(ms / 1000)
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`
}
const fmtTime = (iso?: string) => (iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '')

function TurnView({ turn }: { turn: Turn }) {
  const p = turn.prompt
  return (
    <>
      {p && (
        <MessageScrollerItem messageId={`${turn.id}-p`} scrollAnchor>
          <Message align="end">
            <MessageContent>
              <Bubble align="end" variant="muted">
                <BubbleContent className="whitespace-pre-wrap">{p.text}{p.cut ? `\n… ${p.cut.omitted} characters cut` : ''}</BubbleContent>
              </Bubble>
              {(p.mode || p.images || p.spoken) && (
                <MessageFooter>{[p.mode && `mode: ${p.mode}`, p.images && `${p.images} image(s)`, p.spoken && 'spoken'].filter(Boolean).join(' · ')}</MessageFooter>
              )}
            </MessageContent>
          </Message>
        </MessageScrollerItem>
      )}
      <MessageScrollerItem messageId={`${turn.id}-r`}>
        <Message>
          <MessageContent className="gap-3">
            {turn.items.map((it) => <ItemView key={it.key} item={it} />)}
          <MessageFooter className="flex-wrap gap-x-2 px-0">
            <span>Turn {turn.n}</span>
            {turn.startedAt && <span>· {fmtTime(turn.startedAt)}</span>}
            {turn.workedMs !== undefined && <span className="inline-flex items-center gap-1">· <ClockIcon className="size-3" />worked {fmtMs(turn.workedMs)}</span>}
            {turn.outcome && turn.outcome !== 'completed' && <span className="text-destructive">· {turn.outcome}</span>}
            {turn.live && <span style={{ color: 'var(--ring)' }}>· live</span>}
            {turn.backgroundRunning ? <span>· {turn.backgroundRunning} in background</span> : null}
          </MessageFooter>
          </MessageContent>
        </Message>
      </MessageScrollerItem>
    </>
  )
}

/** Context pattern: hover card with a progress bar. Claude's window is not in the facts, so it is assumed. */
function ContextMeter({ used, window }: { used: number; window?: number }) {
  const limit = window ?? 1_000_000
  const percent = Math.min(100, Math.round((used / limit) * 100))
  return (
    <HoverCardTrigger delay={10} closeDelay={100}>
      <Button variant="outline" size="sm">{percent}% context</Button>
      <HoverCard className="flex w-64 flex-col gap-3">
        <div className="flex items-center justify-between gap-3 text-sm">
          <span className="font-medium">Context</span>
          <span className="text-muted-foreground">{Math.round(used / 1000)}k / {Math.round(limit / 1000)}k{window ? '' : ' (assumed)'}</span>
        </div>
        <Progress value={percent} aria-label="Context used" />
      </HoverCard>
    </HoverCardTrigger>
  )
}

const QUESTION = [{
  name: 'next', required: true, prompt: 'Which renderer should the app try first?',
  description: 'Claude asks before it goes on (AskUserQuestion).',
  choices: [
    { value: 'aria', label: 'React Aria + AI Elements', description: 'Copy the aria patterns, fill them from the turn model.' },
    { value: 'plugin', label: 'Keep the plugin renderer', description: 'Borrow the shapes only.' },
    { value: 'uisdk', label: 'UI SDK', description: 'Behaviours without React.' },
  ],
}]

/** FAKE: the data has no open request, so a Claude question (Questionnaire) and a Codex approval (Confirmation). */
function FakeWaiting({ onDone }: { onDone: () => void }) {
  return (
    <div className="flex max-h-[45dvh] flex-col gap-3 overflow-y-auto rounded-xl border bg-card p-3">
      <div className="flex items-center gap-2"><span className="fake-tag">fake</span><span className="text-xs text-muted-foreground">Waiting cards, not from the data</span></div>
      <Questionnaire items={QUESTION} onSubmit={(e: React.FormEvent<HTMLFormElement>) => { e.preventDefault(); onDone() }}>
        {QUESTION.map((q) => (
          <QuestionnaireItem key={q.name} name={q.name} required={q.required}>
            <QuestionnaireTitle>{q.prompt}</QuestionnaireTitle>
            <QuestionnaireDescription>{q.description}</QuestionnaireDescription>
            <QuestionnaireChoices>
              {q.choices.map((c) => (
                <QuestionnaireChoice key={c.value} value={c.value}>
                  <span className="font-medium">{c.label}</span>
                  <span className="text-muted-foreground">{c.description}</span>
                </QuestionnaireChoice>
              ))}
              <QuestionnaireInput aria-label="Another answer" placeholder="Type another answer…" />
            </QuestionnaireChoices>
          </QuestionnaireItem>
        ))}
        <QuestionnaireActions><QuestionnaireSubmit /></QuestionnaireActions>
      </Questionnaire>
      <Item variant="outline" size="sm">
        <ItemMedia variant="icon"><TerminalIcon /></ItemMedia>
        <ItemContent>
          <ItemTitle>Run npm run build?</ItemTitle>
          <ItemDescription>Codex asks to run a command in ~/scratch/gjetr-aria-demo.</ItemDescription>
        </ItemContent>
        <ItemActions>
          <Button size="sm" variant="outline" onPress={onDone}>Deny</Button>
          <Button size="sm" onPress={onDone}>Approve</Button>
        </ItemActions>
      </Item>
    </div>
  )
}

/** FAKE: two prompts held in the host's queue. AI Elements' Queue is the agent's todo list, not ours;
 * the rows are Items with Edit / Send now / Discard. */
function FakeQueue({ rows, setRows }: { rows: string[]; setRows: (r: string[]) => void }) {
  if (!rows.length) return null
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2 text-xs text-muted-foreground"><ListOrderedIcon className="size-3.5" />{rows.length} queued, sent when the turn ends <span className="fake-tag">fake</span></div>
      <ItemGroup className="gap-1">
        {rows.map((r, i) => (
          <Item key={r} variant="muted" size="sm">
            <ItemContent><ItemDescription className="line-clamp-2 text-foreground">{r}</ItemDescription></ItemContent>
            <ItemActions>
              <Button size="icon-sm" variant="ghost" aria-label="Edit"><PencilIcon /></Button>
              <Button size="icon-sm" variant="ghost" aria-label="Send now" onPress={() => setRows(rows.filter((_, j) => j !== i))}><SendHorizontalIcon /></Button>
              <Button size="icon-sm" variant="ghost" aria-label="Discard" onPress={() => setRows(rows.filter((_, j) => j !== i))}><Trash2Icon /></Button>
            </ItemActions>
          </Item>
        ))}
      </ItemGroup>
    </div>
  )
}

export default function App() {
  const [dataset, setDataset] = useState<DatasetId>(pick<DatasetId>('data', ['this', 'long'], 'this'))
  const [theme, setTheme] = useState<ThemeId>(pick<ThemeId>('theme', ['natt', 'nova', 'ledger'], 'natt'))
  const [session, setSession] = useState<Session | null>(null)
  const [text, setText] = useState('')
  const [working, setWorking] = useState(true)
  const [waiting, setWaiting] = useState(params.get('waiting') !== '0')
  const [queue, setQueue] = useState(params.get('queue') === '0' ? [] : ['Then write the README with what did not map.', 'And take screenshots at 412 px.'])

  useEffect(() => applyTheme(theme), [theme])
  useEffect(() => {
    setSession(null)
    fetch(`${import.meta.env.BASE_URL}data/${DATASETS[dataset].file}`).then((r) => r.json()).then(setSession)
  }, [dataset])

  const f = session?.facts
  const turns = useMemo(() => session?.turns ?? [], [session])

  const send = (e: React.FormEvent) => {
    e.preventDefault()
    if (!text.trim()) return
    if (working) setQueue([...queue, text.trim()])
    setText('')
  }

  return (
    <div className="mx-auto flex h-dvh max-w-3xl flex-col">
      <header className="flex flex-col gap-2 border-b px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="min-w-0 flex-1 truncate text-base font-semibold">{f?.title ?? 'Loading…'}</h1>
          {f?.context && <ContextMeter used={f.context.used} window={f.context.window} />}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {f?.model && <span>{f.model.label ?? f.model.value}{f.effort?.value ? ` · ${f.effort.value}` : ''}</span>}
          {f?.mode?.value && <span>mode {f.mode.value}</span>}
          {f?.cwd && <span className="truncate">{f.cwd.replace(/^\/home\/[^/]+/, '~')}</span>}
          {f?.branch && <span className="inline-flex items-center gap-1"><GitBranchIcon className="size-3" />{f.branch}</span>}
          {session && <span>{session.turns.length} of {session.totalTurns} turns · {session.lines.toLocaleString()} lines</span>}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <ToggleGroup aria-label="Data" selectionMode="single" disallowEmptySelection variant="outline" size="sm" spacing={0}
            selectedKeys={[dataset]} onSelectionChange={(k) => { const v = [...k][0] as DatasetId; if (v) setDataset(v) }}>
            {(Object.keys(DATASETS) as DatasetId[]).map((d) => <ToggleGroupItem key={d} id={d}>{DATASETS[d].label}</ToggleGroupItem>)}
          </ToggleGroup>
          <ToggleGroup aria-label="Theme" selectionMode="single" disallowEmptySelection variant="outline" size="sm" spacing={0}
            selectedKeys={[theme]} onSelectionChange={(k) => { const v = [...k][0] as ThemeId; if (v) setTheme(v) }}>
            {(Object.keys(THEMES) as ThemeId[]).map((t) => <ToggleGroupItem key={t} id={t}>{THEMES[t].label}</ToggleGroupItem>)}
          </ToggleGroup>
        </div>
      </header>

      <MessageScrollerProvider autoScroll>
        <MessageScroller className="min-h-0 flex-1">
          <MessageScrollerViewport>
            <MessageScrollerContent className="gap-6 px-3 py-4">
              {!session && <p className="text-sm text-muted-foreground">Loading turns…</p>}
              {turns.map((t) => <TurnView key={t.id} turn={t} />)}
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton />
        </MessageScroller>
      </MessageScrollerProvider>

      <footer className="flex flex-col gap-2 border-t px-3 py-2">
        {waiting && <FakeWaiting onDone={() => setWaiting(false)} />}
        <FakeQueue rows={queue} setRows={setQueue} />
        <form onSubmit={send}>
          <InputGroup>
            <InputGroupTextarea value={text} onChange={(e) => setText(e.target.value)} placeholder={working ? 'Queue a prompt for when the turn ends…' : 'Message the agent…'} className="p-3" aria-label="Prompt" />
            <InputGroupAddon align="block-end">
              <InputGroupButton size="icon-sm" variant="outline" className="rounded-full" aria-label="Attach files"><PlusIcon /></InputGroupButton>
              {working && (
                <InputGroupButton size="icon-sm" variant="outline" className="ml-auto rounded-full" aria-label="Stop" onPress={() => setWorking(false)}><SquareIcon /></InputGroupButton>
              )}
              <InputGroupButton type="submit" size="icon-sm" variant="default" className={working ? 'rounded-full' : 'ml-auto rounded-full'} isDisabled={!text.trim()} aria-label={working ? 'Queue' : 'Send'}><ArrowUpIcon /></InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
        </form>
      </footer>
    </div>
  )
}
