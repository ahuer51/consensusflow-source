// I05/I06 SPI. The host's installed DSH MemoraX provider owns authentication.
// This module never opens a credentials file or inspects the authentication handle.
import { existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash, randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { setTimeout as wait } from 'node:timers/promises'

export const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const domainId = (instance, project, scope, dept) =>
  'cfm2_' + hash([instance, project, scope, scope === 'department' ? dept : '*']).slice(0, 40)

export function inert(mode = 'empty') {
  return { mode, events: [], ready: false }
}

// A transparent rehearsal adapter. Never used as a fallback for a failed live call.
// The separate index persists across a local restart. Recall never reads the registry's text.
export function rehearsal(index = new Map()) {
  const events = []
  return {
    mode: 'rehearsal',
    ready: true,
    events,
    async add(subject, content) {
      const id = randomUUID()
      events.push({ kind: 'add' })
      index.set(id, { id, user_id: subject, memory: content })
      return id
    },
    async status(id) {
      events.push({ kind: 'status' })
      return index.has(id) ? 'success' : 'failed'
    },
    async search(subject, query, limit, purpose) {
      events.push({ kind: purpose, limit })
      return [...index.values()]
        .reverse()
        .filter((x) => x.user_id === subject)
        .sort((a, b) => Number(b.memory.includes(query)) - Number(a.memory.includes(query)))
        .slice(0, limit)
    },
  }
}

const safeId = (id) => typeof id === 'string' && /^[\w-]{1,160}$/.test(id)
const safeSubject = (id) => /^cfm2_[0-9a-f]{40}$/.test(id)
function location() {
  const roots = [
    process.env.APPDATA && join(process.env.APPDATA, 'npm', 'node_modules'),
    join(dirname(process.execPath), 'node_modules'),
    join(dirname(process.execPath), '..', 'lib', 'node_modules'),
  ]
  for (const root of roots.filter(Boolean)) {
    const lib = join(root, '@memorax', 'memorax-code', 'lib')
    const api = join(lib, 'memorax-code-backend', 'dist', 'provider', 'memorax')
    if (
      existsSync(join(lib, 'memorax-code-dsh-adapter', 'src', 'backend-client.mjs')) &&
      existsSync(join(api, 'adapter.js')) &&
      existsSync(join(api, 'http.js'))
    )
      return api
  }
}

export async function harness() {
  try {
    const api = location()
    if (!api) return inert('unavailable')
    const { callMemoAdd, callMemoSearch, memoraxConfigFromEnv } = await import(
      pathToFileURL(join(api, 'adapter.js'))
    )
    const { postMemoraxJson } = await import(pathToFileURL(join(api, 'http.js')))
    const handle = memoraxConfigFromEnv()
    if (!handle.ok) return inert('unavailable')
    const events = []
    let paused = false,
      backoff = 0,
      serial = Promise.resolve(),
      earliest = 0
    // Keep authentication inside the installed provider. Only method, body and
    // timeout are specialized for the provider's GET-only task-status route.
    function transport(event, method = 'POST') {
      return async (url, init) => {
        const u = new URL(url)
        if (
          u.origin !== 'https://platform.memoraxai.com' ||
          u.username ||
          u.password ||
          !/^\/v1\/memories\/(add|search|add\/status\/[\w-]+)$/.test(u.pathname) ||
          u.search
        )
          throw Error('endpoint')
        if (method === 'GET') {
          init.method = 'GET'
          delete init.body
        }
        init.redirect = 'error'
        init.signal = AbortSignal.any([init.signal, AbortSignal.timeout(event.kind === 'add' ? 10000 : 3000)])
        const response = await fetch(url, init)
        event.http = response.status
        if ([401, 403].includes(response.status)) paused = true
        if (response.status === 429) {
          const hint = response.headers.get('retry-after')
          const seconds = Number(hint) || (Date.parse(hint) - Date.now()) / 1000 || 90
          event.retryAfter = Math.max(90, Math.ceil(seconds))
          backoff = Date.now() + event.retryAfter * 1000
        }
        if (event.kind === 'add' && response.status !== 202) throw Error('receipt')
        return response
      }
    }
    // Serialize real calls after observing HTTP 429 on simultaneous scope searches.
    function invoke(kind, fn) {
      const requested = performance.now()
      const task = serial.then(async () => {
        const gap = earliest - performance.now()
        if (paused || Date.now() < backoff || Math.max(0, gap) + performance.now() - requested > 5500)
          throw Error('paused')
        if (gap > 0) await wait(gap)
        earliest = performance.now() + 1250
        return send(kind, fn)
      })
      serial = task.catch(() => {})
      return task
    }
    async function send(kind, fn) {
      const start = performance.now(),
        event = { kind, at: new Date().toISOString(), ok: false }
      events.push(event)
      if (events.length > 256) events.shift()
      try {
        const out = await fn(event)
        event.ok = true
        return out
      } catch (err) {
        event.error = err?.errorKind === 'timeout' || err?.name === 'TimeoutError' ? 'timeout' : 'provider'
        throw Error('provider')
      } finally {
        event.ms = Math.round((performance.now() - start) * 10) / 10
      }
    }
    return {
      mode: 'live',
      ready: true,
      events,
      get blocked() {
        return paused || Date.now() < backoff
      },
      async add(subject, content, ref, at, authorize = () => {}) {
        if (!safeSubject(subject) || !safeId(ref)) throw Error('domain')
        return invoke('add', async (e) => {
          authorize()
          const { body } = await callMemoAdd(
            handle.config,
            {
              user_id: subject,
              content_type: 'work',
              mode: 'default',
              async_mode: true,
              session_id: ref,
              messages: [{ role: 'user', content, timestamp: at }],
            },
            transport(e)
          )
          const id = body?.data?.task_id
          if (!safeId(id)) throw Error('receipt')
          e.receipt = hash(id).slice(0, 12)
          return id
        })
      },
      async status(id, authorize = () => {}) {
        if (!safeId(id)) throw Error('receipt')
        return invoke('status', async (e) => {
          authorize()
          const { body } = await postMemoraxJson(
            handle.config,
            '/v1/memories/add/status/' + id,
            {},
            transport(e, 'GET')
          )
          if (body.task_id && body.task_id !== id) throw Error('mismatch')
          const status = body.status ?? body.data?.status
          if (!['success', 'processing', 'failed', 'pending', 'queued'].includes(status))
            throw Error('unexpected')
          e.status = status
          return status
        })
      },
      async search(subject, query, limit = 5, purpose = 'recall', authorize = () => {}) {
        if (
          !safeSubject(subject) ||
          !['probe', 'recall', 'supplement'].includes(purpose) ||
          ![5, 8].includes(limit)
        )
          throw Error('domain')
        return invoke(purpose, async (e) => {
          authorize()
          const { body } = await callMemoSearch(
            handle.config,
            { user_id: subject, query, mode: 'fast', output_mode: 'raw', top_k: limit },
            transport(e)
          )
          const rows = body?.data?.data
          if (!Array.isArray(rows)) throw Error('shape')
          e.count = rows.length
          if (rows.some((r) => r?.user_id && r.user_id !== subject)) {
            paused = true
            throw Error('isolation')
          }
          return rows
            .filter((r) => typeof r?.id === 'string' && r.id && typeof r.memory === 'string')
            .slice(0, 2 * limit)
            .map(({ id, memory }) => ({ id, memory, user_id: subject }))
        })
      },
    }
  } catch {
    return inert('unavailable')
  }
}
