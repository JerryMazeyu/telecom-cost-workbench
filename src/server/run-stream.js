import { InputError } from './config.js';

export function streamRun(req, res, store) {
  const id = req.params.id;
  const status = store.runStatus(id);
  if (!status) throw new InputError('评估记录不存在。', 404);
  const after = Number(req.get('Last-Event-ID') || req.query.after || 0);
  if (!Number.isSafeInteger(after) || after < 0) throw new InputError('无效的执行记录位置。');
  res.set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  res.write('retry: 1200\n\n');

  function send(event) {
    if (res.destroyed || res.writableEnded) return;
    if (res.writableLength > 1024 * 1024) return res.destroy();
    const cursor = event.seq ? `id: ${event.seq}\n` : '';
    res.write(cursor + 'data: ' + JSON.stringify(event) + '\n\n');
    if (event.type === 'finish') res.end();
  }

  // SQLite replay and subscription are synchronous, so a live event cannot fall between them.
  const replay = store.eventsAfter(id, after);
  const lastFinish = status === 'running' ? null : replay.findLast((event) => event.type === 'finish');
  for (const event of replay) {
    if (event.type !== 'finish' || event === lastFinish) send(event);
  }
  if (res.writableEnded || res.destroyed) return;
  if (status !== 'running') return send({ type: 'finish', status });
  const unsubscribe = store.subscribe(id, send);
  const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 15000);
  res.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
}
