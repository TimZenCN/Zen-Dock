// lib/logs.js —— 每项一个环形缓冲 + 事件广播 + 落盘
// 子进程输出是 Buffer，可能被多字节字符切断，所以按字节找 \n 再解码。
// Windows 上 cmd / bat 输出常是 GBK，UTF-8 严格解码失败就回退 GBK。
//
// 落盘的理由：内存缓冲在 hub 重启后就没了，而"服务崩了要翻日志"恰恰是
// 重启前后那一段。所以同一份内容既进内存（给 SSE 用）也进文件（给人用）。

import { EventEmitter } from 'node:events';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

const utf8Strict = new TextDecoder('utf-8', { fatal: true });
const gbk = new TextDecoder('gbk');

export function decodeBuffer(buf) {
  try {
    return utf8Strict.decode(buf);
  } catch {
    return gbk.decode(buf);
  }
}

const MAX_PENDING = 64 * 1024;

// 单文件上限。超过就轮转成 .log.1（覆盖旧的），只留一代。
// 留一代足够定位"上次崩在哪"，再多就是占空间。
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;

// 落盘失败后重试的退避上限。磁盘满 / 文件被占用不该让日志永久失效，
// 也不能每秒重试把事件循环拖垮，所以指数退避到一个固定上限。
const RETRY_BASE_MS = 100;
const RETRY_MAX_MS = 5 * 1000;

// 失败期间待写队列至少允许这么大；maxBytes 更大时按两倍上限放宽。
// 无论哪种配置都不会无限攒内存，超出后丢最旧的部分（日志只保最近的）。
const MIN_PENDING_BYTES = 64 * 1024;

/** 本地时间 YYYY-MM-DD HH:mm:ss.SSS，给人看的 */
function stamp(ts) {
  const d = new Date(ts);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return (
    `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ` +
    `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`
  );
}

/** id 来自配置文件，理论上安全，但不该让 `../` 之类的东西落到日志目录外 */
function safeName(id) {
  return String(id).replace(/[^\w.-]/g, '_').slice(0, 80) || 'item';
}

/**
 * 一个 item 的日志文件。
 *
 * 用「攒一批 + 异步刷一次」而不是每条 appendFileSync：
 * 构建脚本一次能吐几千行，逐条同步写会把事件循环卡住。
 * 攒一帧的代价是进程被 taskkill /F 时最多丢最后几毫秒的日志 —— 可以接受。
 */
class LogFile {
  constructor(dir, id, maxBytes) {
    this.path = path.join(dir, `${safeName(id)}.log`);
    this.rotated = `${this.path}.1`;
    this.maxBytes = maxBytes;
    this.pending = []; // Buffer[]，攒一帧再写
    this.pendingBytes = 0;
    this.clearPending = false;
    this.maxPendingBytes = Math.max(maxBytes * 2, MIN_PENDING_BYTES);
    this.timer = null;
    this.bytes = -1; // -1 = 还没 stat 过
    this.broken = null; // 当前错误原因；写成功后清空，不永久失效
    this.failures = 0;
    this.retryAt = 0;
    this.dir = dir;
  }

  write(line) {
    this._enqueue(Buffer.from(line));
    this._schedule();
  }

  _enqueue(buf) {
    if (!buf.length) return;
    this.pending.push(buf);
    this.pendingBytes += buf.length;
    this._trim();
  }

  /** 只保最近的日志：失败期间写不出去时，待写队列也必须是有界的 */
  _trim() {
    let drop = this.pendingBytes - this.maxPendingBytes;
    while (drop > 0 && this.pending.length) {
      const head = this.pending[0];
      if (head.length <= drop) {
        this.pending.shift();
        this.pendingBytes -= head.length;
        drop -= head.length;
        continue;
      }
      // 从中间切时避开 UTF-8 续字节，否则恢复后文件开头会出现乱码
      let cut = drop;
      while (cut < head.length && (head[cut] & 0xc0) === 0x80) cut++;
      this.pending[0] = Buffer.from(head.subarray(cut));
      this.pendingBytes -= cut;
      drop = 0;
    }
  }

  _schedule() {
    if (this.timer) return;
    const wait = Math.max(0, this.retryAt - Date.now());
    // unref：退避期间不影响进程正常退出；close() 会再强制刷一次
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, wait);
    this.timer.unref?.();
  }

  flush() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.pendingBytes && !this.clearPending) return;

    // 一次 concat 转成 Buffer，正常情况只 syscall 一次
    let buf = Buffer.concat(this.pending, this.pendingBytes);
    this.pending = [];
    this.pendingBytes = 0;
    let off = 0;

    try {
      if (this.clearPending) {
        mkdirSync(this.dir, { recursive: true });
        writeFileSync(this.path, '');
        rmSync(this.rotated, { force: true });
        this.bytes = 0;
        this.clearPending = false;
      }
      if (this.bytes < 0) {
        mkdirSync(this.dir, { recursive: true });
        this.bytes = existsSync(this.path) ? statSync(this.path).size : 0;
      }

      // 一批数据本身就超过上限时（构建脚本一口气吐几千行），按上限分段写，
      // 写满就轮转。只留一代，所以数据量超过两倍上限时最旧的部分会被丢掉 ——
      // 日志不是数据库，保最近的够定位问题就行。
      while (off < buf.length) {
        if (this.bytes >= this.maxBytes) this._rotate();
        const room = this.maxBytes - this.bytes;
        let take = Math.min(room, buf.length - off);
        if (take < buf.length - off) {
          // 切在 room 字节处，但要避开 UTF-8 续字节（0b10xxxxxx），
          // 否则中文会被劈成两半，文件里出现乱码
          let cut = take;
          while (cut > 0 && (buf[off + cut] & 0xc0) === 0x80) cut--;
          if (cut === 0) {
            this._rotate();
            continue;
          }
          take = cut;
        }
        appendFileSync(this.path, buf.subarray(off, off + take));
        off += take;
        this.bytes += take;
      }
      this._ok();
    } catch (e) {
      // 磁盘满、权限不足、文件被占用之类。未写完的（包括当前失败的那一段）
      // 放回队列，退避后重试；日志写不了不能影响服务本身。
      this.bytes = -1;
      this._requeue(buf.subarray(off));
      this._fail(e);
      this._schedule();
    }
  }

  _requeue(buf) {
    if (!buf.length) return;
    this.pending.unshift(buf);
    this.pendingBytes += buf.length;
    this._trim();
  }

  _rotate() {
    // 轮转失败（比如 .1 被别的程序占着）时不能把 bytes 清零装没事，
    // 否则下一次又能往超限文件里写一整轮，上限就形同虚设。
    try {
      rmSync(this.rotated, { force: true });
      renameSync(this.path, this.rotated);
      this.bytes = 0;
    } catch (e) {
      // 原文件被外部删掉了，等同于已经轮转成功
      if (e.code === 'ENOENT' && !existsSync(this.path)) {
        this.bytes = 0;
        return;
      }
      throw e;
    }
  }

  _backoff() {
    const n = Math.min(this.failures - 1, 6);
    return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** n);
  }

  _fail(e) {
    const why = `${e.code || e.name}: ${e.message}`;
    const changed = this.broken !== why;
    this.broken = why;
    this.failures++;
    this.retryAt = Date.now() + this._backoff();
    // 同一个故障只上报一次；恢复时再用同一事件带 why=null 通知 UI 清掉提示
    if (changed) this.emitError(why);
  }

  _ok() {
    const wasBroken = this.broken !== null;
    this.broken = null;
    this.failures = 0;
    this.retryAt = 0;
    if (wasBroken) this.emitError(null);
  }

  emitError(why) {
    if (this.onError) this.onError(why);
  }

  /** 清空 = 内存和文件一起清，符合"清空日志"的直觉 */
  clear() {
    this.pending = [];
    this.pendingBytes = 0;
    this.clearPending = true;
    this.flush();
  }

  /** 进程正常退出前把没刷的刷掉 */
  close() {
    this.flush();
  }
}

export class LogStore extends EventEmitter {
  /**
   * @param {object} opt
   * @param {number} [opt.maxLines=500]  内存里每项保留几行（给 SSE 回放用）
   * @param {string|null} [opt.dir=null] 落盘目录，null = 只进内存
   * @param {number} [opt.maxBytes]      单文件上限，超过轮转
   */
  constructor({ maxLines = 500, dir = null, maxBytes = DEFAULT_MAX_BYTES } = {}) {
    super();
    if (!Number.isInteger(maxBytes) || maxBytes < 4) throw new RangeError('maxBytes 至少为 4');
    this.maxLines = maxLines;
    this.dir = dir;
    this.maxBytes = maxBytes;
    this.buffers = new Map(); // id -> entry[]
    this.pending = new Map(); // "id:stream" -> Buffer
    this.seq = new Map(); // id -> number
    this.files = new Map(); // id -> LogFile
  }

  lines(id) {
    return this.buffers.get(id) || [];
  }

  replayWindow(id) {
    return { lines: this.lines(id), latest: this.seq.get(id) ?? 0 };
  }

  /** 某个 item 的日志文件路径，没开落盘时返回 null */
  fileOf(id) {
    if (!this.dir) return null;
    return this._file(id).path;
  }

  _file(id) {
    let f = this.files.get(id);
    if (!f) {
      f = new LogFile(this.dir, id, this.maxBytes);
      f.onError = (why) => {
        // why 是错误原因；恢复时 why=null，UI 可据此清掉提示
        this.emit('file-error', { id, why });
      };
      this.files.set(id, f);
    }
    return f;
  }

  append(id, stream, text) {
    const list = this.buffers.get(id) || [];
    const seq = (this.seq.get(id) || 0) + 1;
    this.seq.set(id, seq);
    const entry = { id, seq, ts: Date.now(), stream, text };
    list.push(entry);
    if (list.length > this.maxLines) list.splice(0, list.length - this.maxLines);
    this.buffers.set(id, list);

    if (this.dir) {
      // sys / out / err 三个来源在文件里也要能区分，否则分不清哪句是 hub 自己写的
      this._file(id).write(`${stamp(entry.ts)} [${stream}] ${text}\n`);
    }

    this.emit('log', entry);
    return entry;
  }

  // 把一块原始输出按行拆开写进缓冲
  write(id, stream, chunk) {
    const key = `${id}:${stream}`;
    const prev = this.pending.get(key) || Buffer.alloc(0);
    const buf = prev.length ? Buffer.concat([prev, chunk]) : chunk;

    const cuts = [];
    let start = 0;
    for (let i = 0; i < buf.length; i++) {
      if (buf[i] === 0x0a) {
        cuts.push(buf.subarray(start, i));
        start = i + 1;
      }
    }
    let rest = buf.subarray(start);

    // 长时间没有换行的输出（比如进度条）别无限堆积
    if (rest.length > MAX_PENDING) {
      cuts.push(rest);
      rest = Buffer.alloc(0);
    }
    this.pending.set(key, rest);

    for (const piece of cuts) {
      this.append(id, stream, decodeBuffer(piece).replace(/\r$/, ''));
    }
  }

  // 进程退出时把残留的半行吐出来
  flush(id) {
    for (const stream of ['out', 'err']) {
      const key = `${id}:${stream}`;
      const rest = this.pending.get(key);
      if (rest && rest.length) {
        this.append(id, stream, decodeBuffer(rest).replace(/\r$/, ''));
      }
      this.pending.delete(key);
    }
  }

  clear(id) {
    this.buffers.delete(id);
    this.seq.delete(id);
    this.pending.delete(`${id}:out`);
    this.pending.delete(`${id}:err`);
    const f = this.files.get(id);
    if (f) f.clear();
    this.emit('cleared', { id });
  }

  /** 进程退出前调用：把攒着的写完 */
  close() {
    for (const f of this.files.values()) f.close();
  }

  since(id, sinceSeq = 0) {
    return this.lines(id).filter((e) => e.seq > sinceSeq);
  }
}
