import { createServer } from 'node:http'
import { readFileSync, mkdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'
import { spawn } from 'node:child_process'
import { previewChange, handoff } from './backend/integration.mjs'
import { saveChangeDraft, publishChangeDraft, acknowledgeChange, changesView, discardChangeDraft } from './backend/m3.mjs'
import { saveMedia } from './backend/media.mjs'
import { projectCatalog, digest, token as deviceToken, validToken } from './backend/projects.mjs'
import { openStore } from './backend/store.mjs'
import { requireThat as guard } from './backend/domain.mjs'
import { member, reviewer, board, dependencyView, taskAccess, fingerprint } from './backend/workflow.mjs'
import { harness, inert } from './backend/provider.mjs'
import {
  recall,
  resolveEvidence,
  checkedFeedback,
  prepareDraft,
  projectSubmission,
  decisionHistory,
} from './backend/memory.mjs'

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
  ['/icons.js', ['icons.js', 'text/javascript']],
  ['/campus-cover.webp', ['campus-cover.webp', 'image/webp']],
  ['/logo.svg', ['logo.svg', 'image/svg+xml']],
])
for (const art of ['task', 'change', 'handoff']) {
  const filename = 'editorial-' + art + '.webp'
  assets.set('/' + filename, [filename, 'image/webp'])
}
for (const art of ['poster', 'venue', 'welcome']) {
  const filename = 'media-' + art + '.webp'
  assets.set('/' + filename, [filename, 'image/webp'])
}
for (const file of ['board', 'detail', 'workspace', 'media', 'media-data', 'decisions']) assets.set('/' + file + '.js', [file + '.js', 'text/javascript'])
const bad = (code, msg) => guard(false, code, msg)
async function parse(req) {
  guard(req.headers['content-type']?.split(';')[0].trim() === 'application/json', 415, '仅接收 JSON')
  const parts = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    guard(size <= 131072, 413, '请求过长')
    parts.push(chunk)
  }
  let value
  try {
    value = JSON.parse(Buffer.concat(parts))
  } catch {}
  guard(value && typeof value === 'object' && !Array.isArray(value), 400, '需要 JSON 对象')
  return value
}

export function app(options = {}) {
  const sampleStore = openStore(options.path, options)
  const catalog = projectCatalog(options.projectsDir, options)
  const publicOrigin = options.origin ? new URL(options.origin) : null
  const adminHash = options.adminKey ? digest(options.adminKey) : null
  const sessions = new Map(),
    ttl = 4 * 3600_000
  const server = createServer(async (req, res) => {
    const started = performance.now()
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'; img-src 'self' data:"
    )
    const json = (data, status = 200) => {
      res.setHeader('Server-Timing', 'app;dur=' + (performance.now() - started).toFixed(2))
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(data))
    }
    try {
      const host = publicOrigin?.host ?? '127.0.0.1:' + req.socket.localPort
      const origin = publicOrigin?.origin ?? 'http://' + host
      guard(
        req.headers.host === host &&
          (!req.headers.origin || req.headers.origin === origin) &&
          (!req.headers['sec-fetch-site'] || ['same-origin', 'none'].includes(req.headers['sec-fetch-site'])),
        403,
        '仅限本机同源访问'
      )
      const url = new URL(req.url, origin),
        route = url.pathname,
        get = req.method === 'GET'
      if (get && assets.has(route)) {
        const [name, mime] = assets.get(route)
        const data = readFileSync(new URL('./frontend/' + name, import.meta.url))
        res.writeHead(200, { 'Content-Type': mime === 'image/webp' ? mime : mime + '; charset=utf-8' })
        return res.end(data)
      }
      guard(get || req.method === 'POST', 405, '请核对请求方法')
      const c = get ? {} : await parse(req)
      const cookie = 'cfm2_' + req.socket.localPort
      const token = req.headers.cookie
        ?.split(/; */)
        .find((x) => x.startsWith(cookie + '='))
        ?.split('=')[1]
      const rawDevice = req.headers.cookie?.split(/; */).find((x) => x.startsWith('cf_browser='))?.slice(11)
      const setCookie = (key, value, maxAge) => {
        res.appendHeader('Set-Cookie', key + '=' + value + '; HttpOnly; SameSite=Lax; Path=/; Max-Age=' + maxAge + (publicOrigin ? '; Secure' : ''))
      }
      let device = validToken(rawDevice) ? digest(rawDevice) : null
      if (!device) {
        const secret = deviceToken()
        setCookie('cf_browser', secret, 31536000)
        device = digest(secret)
      }
      let session = sessions.get(token)
      if (session?.until <= Date.now() || session?.device !== device) session = null
      const open = (projectId, actor) => {
        const id = randomUUID(), stamp = randomUUID()
        for (const [key, v] of sessions) if (v.until < Date.now()) sessions.delete(key)
        guard(sessions.size < 256 || sessions.has(token), 429, '当前会话已满')
        if (token) sessions.delete(token)
        sessions.set(id, { projectId, actor, stamp, device, until: Date.now() + ttl, tickets: new Map(), flights: new Map(), latest: new Map() })
        setCookie(cookie, id, 14400)
        return json({ ok: true, stamp, projectId })
      }
      if (get && route === '/api/bootstrap') {
        return json({
          initialRole: options.lockedRole || 'press',
          locked: !!options.lockedRole,
          active: !!session,
          publicAccess: !!publicOrigin,
          projects: options.lockedRole ? [] : catalog.list(device),
        })
      }
      if (!get && route === '/api/login') {
        guard(!publicOrigin, 403, '请使用项目邀请链接加入')
        guard(!options.lockedRole || options.lockedRole === c.userId, 403, '当前会话已固定角色')
        return open('festival', member(sampleStore.read(), c.userId).id)
      }
      if (!get && route === '/api/projects/create') {
        guard(!options.lockedRole, 403, '当前会话已固定角色')
        guard(!publicOrigin || (adminHash && typeof c.adminKey === 'string' && digest(c.adminKey) === adminHash), 403, '创建项目需要正确的管理员密钥')
        const id = catalog.create(device, c)
        return open(id, catalog.actor(id, device))
      }
      if (!get && route === '/api/projects/open') {
        guard(!options.lockedRole, 403, '当前会话已固定角色')
        return open(c.projectId, catalog.actor(c.projectId, device))
      }
      if (!get && route === '/api/projects/join') {
        guard(!options.lockedRole, 403, '当前会话已固定角色')
        catalog.joinProject(c.projectId, device, c.invitation)
        return open(c.projectId, catalog.actor(c.projectId, device))
      }
      guard(session, 401, '会话已结束')
      const { actor, stamp, projectId } = session
      const store = projectId === 'festival' ? sampleStore : catalog.get(projectId)
      const { provider } = store
      const s = store.read()
      const u = member(s, actor)
      if (!get) guard(req.headers['x-cf-session'] === stamp, 409, '窗口身份已变化，请刷新')
      if (!get && route === '/api/projects/invite') {
        guard(projectId !== 'festival', 422, '请先创建自己的项目')
        return json(catalog.invite(projectId, actor, c), 201)
      }
      const fresh = () => {
        guard(
          sessions.get(token) === session && session.until > Date.now() && store.read().serial === s.serial,
          409,
          '状态或权限已更新，请重新核对'
        )
      }
      if (!get && route === '/api/decisions/draft') return json(saveChangeDraft(store, actor, c))
      if (!get && route === '/api/decisions/discard') return json({ ok: discardChangeDraft(store, actor, c) })
      if (!get && route === '/api/decisions/publish') return json({ id: publishChangeDraft(store, actor, c) })
      if (!get && route === '/api/decisions/ack') return json({ ok: acknowledgeChange(store, actor, c.id) })
      if (!get && route === '/api/media/save') return json(saveMedia(store, actor, c), 201)
      if (get && route === '/api/revision') return json({ stamp, serial: s.serial, acl: s.aclVersion })
      if (get && route === '/api/state') {
        const state = board(s, u)
        for (const t of state.tasks)
          t.submissions = t.submissions.map((sub) => projectSubmission(s, u, t, sub, provider))
        return json({
          ...state,
          media: s.media ?? [],
          m3: changesView(s, u),
          projects: options.lockedRole ? [] : catalog.list(device),
          publicAccess: !!publicOrigin,
          stamp,
          mode: provider.mode,
          locked: !!options.lockedRole,
          serial: s.serial,
          nextSequence: s.changes.length + 1,
        })
      }
      if (!get && route === '/api/preview-change') {
        guard(c.projectId === s.projectId && c.action === 'recheck', 422, '变更参数无效')
        return json({ affected: previewChange(s, u, c) })
      }
      if (get && route === '/api/handoff') {
        return json(handoff(s, board(s, u), (task, sub) => projectSubmission(s, u, task, sub, provider)))
      }
      if (get && route === '/api/registry')
        return json({ records: store.registry(actor), decisions: decisionHistory(s, u) })
      if (get && route === '/api/graph') {
        const v = url.searchParams.get('version')
        return json(dependencyView(s, u, v === null ? null : Number(v)))
      }
      if (get && route === '/api/events') {
        reviewer(u)
        const cursor = Number(url.searchParams.get('after') ?? 0)
        guard(Number.isSafeInteger(cursor) && cursor >= 0, 422, '游标无效')
        return json({ events: s.events.filter((x) => x.sequence > cursor).slice(0, 100) })
      }
      if (!get && route === '/api/artifact') {
        const t = taskAccess(s, u, c.taskId)
        const item = t.submissions.find((x) => x.id === c.submissionId && x.version === c.expectedVersion)
        guard(item, 404, '没有可访问的记录')
        return json({
          item: projectSubmission(s, u, t, item, provider),
          effective: board(s, u).tasks.find((x) => x.id === t.id).effectiveDone && item.id === t.finalId,
        })
      }
      if (!get && route === '/api/command') {
        guard(
          !['actor', 'actorId', 'userId', 'user_id', 'subject', 'role', 'aclVersion', 'namespace'].some((k) =>
            Object.hasOwn(c, k)
          ),
          403,
          '不可代填身份或检索域'
        )
        const verify = (state, current, body) => {
          const proof = (ref) => {
            const ticket = session.tickets.get(body.taskId + ':' + ref)
            guard(
              ticket && ticket.until > Date.now() && ticket.serial === state.serial,
              409,
              '依据已变化，请重新核对'
            )
            resolveEvidence(state, actor, { ...body, ref, expectedVersion: ticket.version }, provider, ticket)
            return ticket
          }
          if (body.action === 'decide') guard(proof(body.ref).kind === 'conflict', 409, '请先查看完整冲突组')
          if (body.action === 'submit' && body.feedback != null) return checkedFeedback(body, proof)
        }
        const result = store.command(actor, c, verify)
        return json({ ok: true, result })
      }
      if (!get && route === '/api/check') {
        const keys = ['taskId', 'note', 'coverage', 'revision', 'basisId', 'projectId', 'empty']
        guard(
          Object.keys(c).every((k) => keys.includes(k)) &&
            (!Object.hasOwn(c, 'empty') || typeof c.empty === 'boolean') &&
            c.projectId === s.projectId,
          422,
          '核对范围由服务端确定'
        )
        taskAccess(s, u, c.taskId)
        const key = fingerprint([c, s.serial])
        // A new draft invalidates the previous approval for this task immediately.
        // Keep the comparison branch read-only. Duplicate checks can share one flight.
        if (!c.empty) {
          for (const [id, value] of session.tickets) if (value.taskId === c.taskId) session.tickets.delete(id)
          session.latest.set(c.taskId, key)
        }
        if (!session.flights.has(key)) {
          guard(session.flights.size < 4, 429, '正在核对，请稍后重试')
          const flight = recall(s, u, c, c.empty === true ? inert('empty') : provider, fresh).finally(() =>
            session.flights.delete(key)
          )
          session.flights.set(key, flight)
        }
        const { tickets = [], ...data } = await session.flights.get(key)
        fresh()
        guard(c.empty || session.latest.get(c.taskId) === key, 409, '已有更新的核对，请使用最新结果')
        const now = Date.now()
        guard(
          tickets.every((x) => x.expiresAt > now),
          409,
          '经验已到期，请重新核对'
        )
        for (const [id, ticket] of session.tickets)
          if (ticket.serial !== s.serial || ticket.until <= now) session.tickets.delete(id)
        if (tickets.length) {
          data.validUntil = Math.min(now + 600000, ...tickets.map((t) => t.expiresAt))
          data.serial = s.serial
        }
        for (const ticket of tickets)
          session.tickets.set(ticket.taskId + ':' + ticket.ref, {
            ...ticket,
            until: Math.min(ticket.expiresAt, now + 600000),
            serial: s.serial,
          })
        return json(data)
      }
      if (!get && (route === '/api/evidence' || route === '/api/prepare')) {
        const ticket = session.tickets.get(c.taskId + ':' + c.ref)
        guard(
          ticket && ticket.until > Date.now() && ticket.serial === s.serial && c.projectId === s.projectId,
          404,
          '没有可访问的记录'
        )
        if (route === '/api/prepare') {
          guard(
            Object.keys(c).every((k) =>
              [
                'taskId',
                'projectId',
                'revision',
                'basisId',
                'ref',
                'expectedVersion',
                'note',
                'coverage',
              ].includes(k)
            ),
            422,
            '补充段由历史依据生成'
          )
          return json(prepareDraft(s, u, c, provider, ticket))
        }
        return json(resolveEvidence(s, actor, c, provider, ticket))
      }
      bad(404, '没有此接口')
    } catch (err) {
      if (res.headersSent) return res.end()
      if (Number.isInteger(err.status) && err.status >= 400 && err.status < 600)
        return json({ error: err.message }, err.status)
      return json({ error: '服务暂时无法处理，请稍后重试' }, 500)
    }
  })
  server.on('close', () => {
    sessions.clear()
    sampleStore.close()
    catalog.close()
  })
  server.requestTimeout = 15000
  server.headersTimeout = 10000
  return { server, store: sampleStore }
}

export async function start(args = process.argv.slice(2)) {
  const param = (name, def) =>
    args.find((x) => x.startsWith('--' + name + '='))?.slice(name.length + 3) ?? def
  let mode = param('mode', 'auto'),
    provider
  if (!['auto', 'live', 'empty', 'rehearsal', 'unavailable'].includes(mode)) throw Error('不支持的运行模式')
  if (['auto', 'live'].includes(mode)) {
    const existing = await harness()
    if (existing.ready) {
      provider = existing
      mode = 'live'
    } else if (mode === 'live') {
      provider = existing
      mode = 'unavailable'
    } else mode = 'rehearsal'
  }
  const dir = join(dirname(fileURLToPath(import.meta.url)), '.runtime')
  mkdirSync(dir, { recursive: true })
  const path = args.includes('--fresh') ? ':memory:' : resolve(param('db', join(dir, mode + '.sqlite')))
  const lockedRole = param('actor', null)
  if (lockedRole && !['press', 'lead', 'newbie', 'org', 'other'].includes(lockedRole)) throw Error('角色无效')
  const origin = param('origin', '')
  if (origin) {
    const target = new URL(origin)
    if (target.protocol !== 'https:' || target.origin !== origin) throw Error('对外地址必须是 HTTPS origin')
  }
  const projectsDir = args.includes('--fresh') ? null : resolve(param('projects-dir', join(dir, 'projects')))
  const { server } = app({ path, mode, provider, lockedRole, projectsDir, origin, adminKey: process.env.CF_ADMIN_KEY })
  const port = Number(param('port', '4616'))
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('端口无效')
  server.on('error', (err) => {
    console.error(
      err.code === 'EADDRINUSE' ? '该端口已被占用，请追加 --port=0 自动分配本机端口。' : '无法启动本机服务'
    )
    process.exitCode = 1
  })
  server.listen(port, '127.0.0.1', () => {
    const url = 'http://127.0.0.1:' + server.address().port + '/'
    console.log('共识流  |  ' + url + '  |  ' + mode)
    console.log('项目工作区 · 按 Ctrl+C 停止。' + (path === ':memory:' ? ' 关闭后清空本次操作。' : ''))
    if (args.includes('--open') && process.platform === 'win32') {
      spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], {
        stdio: 'ignore',
        windowsHide: true,
      }).unref()
    }
  })
  return server
}
if (import.meta.main)
  start().catch(() => {
    console.error('启动失败，请核对 Node.js 24、参数及目录写权限。')
    process.exitCode = 1
  })

