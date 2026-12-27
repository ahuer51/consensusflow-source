import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { seed } from '../seed/data.mjs'
import { requireThat as guard, canReview, canExecute } from './domain.mjs'
import { member, dispatch, fingerprint, identifier, taskAccess, reviewer } from './workflow.mjs'
import { nextDelivery, deliver, finish, memoryCommand, summary, stillAuthorized } from './memory.mjs'
import { rehearsal, inert } from './provider.mjs'

const memoryOps = ['publish', 'withdraw', 'retry', 'decide']
const inputEvents = ['assign', 'recheck']
// Replaying an idempotent operation may return its original receipt only while
// the caller retains its role. A replay must not require the *old* task version.
function replayAccess(s, u, c) {
  if (c.action === 'assign' || c.action === 'consume') return reviewer(u)
  if (memoryOps.includes(c.action) || ['recheck', 'clarify'].includes(c.action))
    return taskAccess(s, u, c.taskId, true)
  const t = s.tasks.find((t) => t.id === c.taskId)
  const ownerAction = ['confirm', 'start', 'submit', 'draft', 'discardDraft', 'question', 'ack'].includes(
    c.action
  )
  guard(ownerAction ? canExecute(t, u) : canReview(t, u), 403, '当前身份不可读取该回执')
}
function applyCommand(s, u, c, provider) {
  const result = memoryOps.includes(c.action) ? memoryCommand(s, u, c, provider) : dispatch(s, u, c)
  s.audit.push({
    actor: u.id,
    action: c.action,
    taskId: c.taskId,
    operationId: c.operationId,
    at: new Date().toISOString(),
  })
  return result
}

// Each file is one festival. All business mutations including outbox insertion
// and idempotency receipts share BEGIN IMMEDIATE. Never await inside a transaction.
export function openStore(path = ':memory:', options = {}) {
  const db = new DatabaseSync(path)
  db.exec(`PRAGMA busy_timeout=4000;
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS board(id INTEGER PRIMARY KEY CHECK(id=1),body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS receipts(actor TEXT,op TEXT,digest TEXT,response TEXT,PRIMARY KEY(actor,op));
    CREATE TABLE IF NOT EXISTS inbox(id TEXT PRIMARY KEY,digest TEXT,response TEXT);
    CREATE TABLE IF NOT EXISTS rehearsal_index(id TEXT PRIMARY KEY,body TEXT NOT NULL);`)
  const initial = options.initial ? structuredClone(options.initial) : seed()
  initial.instance ??= randomUUID()
  initial.serial ??= 0
  db.prepare('INSERT OR IGNORE INTO board VALUES (1,?)').run(JSON.stringify(initial))
  const read = () => JSON.parse(db.prepare('SELECT body FROM board WHERE id=1').get().body)
  const provider =
    options.provider ??
    (options.mode === 'rehearsal'
      ? rehearsal({
          set(id, row) {
            db.prepare('INSERT INTO rehearsal_index VALUES (?,?)').run(id, JSON.stringify(row))
          },
          has(id) {
            return !!db.prepare('SELECT 1 FROM rehearsal_index WHERE id=?').get(id)
          },
          values() {
            return db
              .prepare('SELECT body FROM rehearsal_index ORDER BY rowid')
              .all()
              .map((x) => JSON.parse(x.body))
          },
        })
      : inert(options.mode ?? 'empty'))
  let closed = false
  const active = new Map(),
    timers = new Map()
  const auto = options.auto !== false
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const state = read(),
        before = JSON.stringify(state),
        result = fn(state)
      if (result?.then) throw Error('asynchronous transaction')
      if (JSON.stringify(state) !== before) {
        state.serial++
        db.prepare('UPDATE board SET body=? WHERE id=1').run(JSON.stringify(state))
      }
      db.exec('COMMIT')
      return result
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  function schedule(ref, delay = 0) {
    if (!auto || closed || timers.has(ref) || !provider.ready) return
    const span = Math.min(2_000_000_000, delay)
    const handle = setTimeout(() => {
      timers.delete(ref)
      if (delay > span) return schedule(ref, delay - span)
      void drain(ref).catch(() => {})
    }, span)
    handle.unref()
    timers.set(ref, handle)
  }
  function drain(ref, manual = false) {
    if (active.has(ref)) return active.get(ref)
    const execute = async () => {
      let last
      // Rehearsal can finish immediately. Live Add and each poll commit separately.
      for (let round = 0; round < 3 && !closed; round++) {
        const job = transaction((s) => nextDelivery(s, ref, provider, manual))
        if (!job) break
        const update = await deliver(job, provider, () => {
          if (closed || !stillAuthorized(read(), job)) throw Error('revoked')
        })
        if (closed) break
        last = transaction((s) => finish(s, job, update))
        if (
          !last ||
          ['superseded', 'withdrawn', 'expired', 'stale', 'unknown', 'ready', 'failed'].includes(last.state)
        )
          break
        if ((provider.mode === 'live' || job.kind === 'status') && last.state === 'processing') {
          if (last.checks < 5) schedule(ref, [1000, 2000, 4000, 8000, 15000][last.checks])
          break
        }
        if (job.kind === 'probe' && last.state === 'processed') {
          schedule(ref, 2500)
          break
        }
      }
      return last
    }
    const job = execute().finally(() => active.delete(ref))
    active.set(ref, job)
    return job
  }
  function command(actor, c, gate = null) {
    guard(
      c && typeof c === 'object' && typeof c.operationId === 'string' && /^[-\w]{8,100}$/.test(c.operationId),
      422,
      '需要唯一 operationId'
    )
    guard(typeof c.action === 'string' && c.action.length <= 32, 422, '操作无效')
    const digest = fingerprint(c)
    let run = false
    const result = transaction((s) => {
      const u = member(s, actor)
      guard(c.projectId === s.projectId, 403, '没有项目权限')
      const dup = db
        .prepare('SELECT digest,response FROM receipts WHERE actor=? AND op=?')
        .get(actor, c.operationId)
      if (dup) {
        replayAccess(s, u, c)
        guard(dup.digest === digest, 409, '操作号已用于另一内容')
        return JSON.parse(dup.response)
      }
      const verified = gate?.(s, u, c)
      if (c.action === 'submit' && c.feedback != null) {
        guard(Array.isArray(verified), 422, '需通过当前会话核对引用')
        c = { ...c, feedback: verified }
      }
      let output
      if (inputEvents.includes(c.action)) {
        guard(u.role === 'reviewer', 403, '仅联调授权人可操作')
        const event = identifier(c.eventId)
        const { operationId, ...rest } = c
        const signature = fingerprint([actor, rest])
        const existing = db.prepare('SELECT digest,response FROM inbox WHERE id=?').get(event)
        if (existing) {
          replayAccess(s, u, c)
          guard(existing.digest === signature, 409, '同一事件号内容不一致')
          output = JSON.parse(existing.response)
        } else {
          output = applyCommand(s, u, c, provider)
          db.prepare('INSERT INTO inbox VALUES(?,?,?)').run(event, signature, JSON.stringify(output))
        }
      } else {
        output = applyCommand(s, u, c, provider)
        run = ['publish', 'retry'].includes(c.action)
      }
      db.prepare('INSERT INTO receipts VALUES(?,?,?,?)').run(
        actor,
        c.operationId,
        digest,
        JSON.stringify(output)
      )
      return output
    })
    if (run && auto) {
      if (c.action === 'retry') void drain(result.ref, true).catch(() => {})
      else {
        const at = read().memories.find((r) => r.ref === result.ref)?.validFrom ?? 0
        schedule(result.ref, Math.max(0, at - Date.now()))
      }
    }
    return result
  }
  function registry(actor) {
    const s = read(),
      u = member(s, actor)
    guard(u.role === 'reviewer', 403, '仅审核人可访问')
    return s.memories
      .filter((r) => s.tasks.some((t) => t.id === r.taskId && canReview(t, u)))
      .map((x) => summary(x, s))
  }
  function recover() {
    const rows = transaction((s) => {
      for (const r of s.memories) {
        if (r.provider === provider.mode && r.state === 'sending') r.state = 'unknown'
      }
      return s.memories.filter(
        (x) => x.provider === provider.mode && ['queued', 'processing', 'processed'].includes(x.state)
      )
    })
    for (const x of rows) {
      const delay = Math.max(0, x.validFrom - Date.now())
      schedule(x.ref, delay)
    }
  }
  if (auto && provider.ready) recover()
  return {
    read,
    command,
    provider,
    drain,
    transaction,
    registry,
    recover,
    close() {
      if (!closed) {
        closed = true
        for (const timer of timers.values()) clearTimeout(timer)
        db.close()
      }
    },
  }
}
