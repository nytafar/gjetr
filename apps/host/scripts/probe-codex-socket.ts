// Probe: connects to a managed Codex App Server's unix socket and prints what `initialize` and
// `thread/start` answer. For checking a Codex version by hand; not part of any test.
//   node apps/host/scripts/probe-codex-socket.ts <sock> <cwd>
import { connectAppServer } from '@gjetr-live/codex';
import { systemClock } from '../src/clock.ts';
import { unixSocketChannel } from '../src/session/codexSocket.ts';

const [sock, cwd] = process.argv.slice(2);
if (!sock || !cwd) throw new Error('usage: probe-codex-socket <sock> <cwd>');
const as = await connectAppServer(() => unixSocketChannel(sock), { client: { name: 'gjetr-live', title: 'Gjetr', version: '0.1.0' }, clock: systemClock, unhandled: 'leave' });
as.on('*', (p, m) => console.log('note', m, JSON.stringify(p).slice(0, 200)));
const r = await as.request<{ thread: { id: string } }>('thread/start', { cwd });
console.log('thread', r.thread.id, Object.keys(r));
as.close();
