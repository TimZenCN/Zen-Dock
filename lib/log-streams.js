import { randomUUID } from 'node:crypto';

function writeFrame(res, event, id, data) {
  return res.write(`id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

// One ordered stream per item. The cursor combines the server's log generation
// and a per-item sequence number, so clearing an item can still restart its seq.
export function createLogStreams(logs) {
  const initialGeneration = randomUUID();
  const generations = new Map();
  const subscribers = new Map();
  const maxPending = Math.max(logs.maxLines + 3, 16);
  const generationOf = (id) => generations.get(id) ?? initialGeneration;

  function publish(id, event, cursor, data) {
    for (const conn of subscribers.get(id) ?? []) conn.offer(event, cursor, data);
  }

  function onLog(entry) {
    publish(entry.id, 'log', `${generationOf(entry.id)}:${entry.seq}`, entry);
  }

  function onClear({ id }) {
    const generation = randomUUID();
    generations.set(id, generation);
    publish(id, 'cleared', `${generation}:0`, { id });
  }

  logs.on('log', onLog);
  logs.on('cleared', onClear);

  function serve(req, res, id, params) {
    const generation = generationOf(id);
    const { lines, latest } = logs.replayWindow(id);
    const first = lines[0]?.seq ?? latest + 1;
    const rawLimit = params.get('limit');
    const limit = rawLimit != null && /^\d+$/.test(rawLimit)
      ? Math.min(Number(rawLimit), lines.length)
      : lines.length;
    const previous = /^([a-f0-9-]{36}):(\d+)$/.exec(req.headers['last-event-id'] || '');
    const previousSeq = Number(previous?.[2]);
    const canResume = previous?.[1] === generation && Number.isSafeInteger(previousSeq) && previousSeq <= latest;
    const pending = [];
    let blocked = false;
    let group = subscribers.get(id);
    if (!group) {
      group = new Set();
      subscribers.set(id, group);
    }
    const conn = { offer, close: () => res.end() };
    group.add(conn);

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    blocked = !res.write('retry: 2000\n\n');
    res.on('drain', () => {
      blocked = false;
      while (!blocked && pending.length) {
        blocked = !writeFrame(res, ...pending.shift());
      }
    });
    const ping = setInterval(() => {
      if (!blocked && !res.destroyed && !res.writableEnded) blocked = !res.write(': ping\n\n');
    }, 25000);
    res.once('close', () => {
      clearInterval(ping);
      group.delete(conn);
      if (!group.size) subscribers.delete(id);
    });

    function offer(event, cursor, data) {
      if (res.destroyed || res.writableEnded) return;
      if (!blocked) {
        blocked = !writeFrame(res, event, cursor, data);
      } else if (pending.length < maxPending) {
        pending.push([event, cursor, data]);
      } else {
        // On reconnect the client can resume from the last frame it consumed.
        res.destroy();
      }
    }

    // Replay and subscription start in one turn of the event loop.
    const after = canResume ? previousSeq : 0;
    if (previous && !canResume) offer('cleared', `${generation}:0`, { id });
    if (previous && after < first - 1) {
      offer('gap', `${generation}:${first - 1}`, { id, missed: first - after - 1 });
    }
    const replay = previous
      ? lines.filter((entry) => entry.seq > after)
      : lines.slice(lines.length - limit);
    for (const entry of replay) offer('log', `${generation}:${entry.seq}`, entry);
    // Send a cursor even when the history is empty or the CLI requested -n 0.
    offer('ready', `${generation}:${latest}`, { id });
  }

  function close() {
    logs.off('log', onLog);
    logs.off('cleared', onClear);
    for (const group of subscribers.values()) {
      for (const conn of group) conn.close();
    }
  }

  return { serve, close };
}
