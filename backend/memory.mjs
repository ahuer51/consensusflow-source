import { randomUUID } from 'node:crypto'
import { hash, domainId } from './provider.mjs'
import {
  requireThat as guard,
  graph,
  text,
  timestamp,
  canReview,
  canReadSubmission,
  canExecute,
} from './domain.mjs'
import { taskAccess, expectCurrent, identifier, member } from './workflow.mjs'

const topic = (a, b) => a.taskId === b.taskId && a.key === b.key && a.scope === b.scope
const newest = (s, r) => !s.memories.some((m) => topic(m, r) && m.version > r.version)
const noAccess = () => guard(false, 404, '没有可访问的记录')
const combination = (r) => hash([r.key, r.conditionDigest, r.ruleDigest])
const conflict = (records) => new Set(records.map(combination)).size > 1

// A recommendation is void after a change to its source epoch, including a
// transitive dependency change. Raw reviews never leave the business store.
function proof(s, t, submissionId) {
  if (!t || t.needsRecheck || t.change || t.openQuestion || graph(s.tasks).views.get(t.id).blocked)
    return null
  const sub = t.submissions.find((x) => x.id === submissionId),
    rv = sub?.reviews.at(-1)
  if (
    !['return', 'revise'].includes(rv?.action) ||
    !rv.reason?.trim() ||
    rv.epoch !== t.epoch ||
    rv.reviewerId !== t.reviewerId ||
    !rv.id ||
    !canReview(
      t,
      s.users.find((u) => u.id === rv.reviewerId)
    )
  )
    return null
  return {
    // Recompute from the source bytes. A saved contentDigest alone is not a proof.
    digest: hash([
      t.projectId,
      t.id,
      t.epoch,
      t.type,
      t.dept,
      t.ownerId,
      t.reviewerId,
      t.traits,
      t.requirementRefs,
      sub.id,
      sub.version,
      sub.at,
      sub.url,
      sub.note,
      sub.body,
      sub.coverage,
      sub.requirementRefs,
      sub.origin,
      rv,
    ]),
    reviewId: rv.id,
    origin: sub.origin,
  }
}
function safe(s, value, label, max) {
  const x = text(value, label, max)
  // Screen normalised text, but preserve the exact wording confirmed by the reviewer.
  const normalized = x.normalize('NFKC').replace(/\s/g, '')
  guard(
    !/(?:前天|昨天|今天|明天|后天|昨晚|今晚|明晚|昨日|今日|明日|[上本下这](?:周|星期|个?月)|今年|去年|明年)/u.test(
      normalized
    ),
    422,
    '请将相对时间改为完整年月日'
  )
  const y = normalized.replace(
    /(?<!\d)(\d{4})[-年](\d{1,2})[-月](\d{1,2})日?(?!\d)/gu,
    (_, year, month, day) => {
      timestamp(year + '-' + month.padStart(2, '0') + '-' + day.padStart(2, '0') + 'T00:00:00+08:00')
      return '[日期]'
    }
  )
  guard(
    !/[\p{Cf}]/u.test(x) &&
      !/[\p{Cc}\p{Cf}]|@|https?:|www\.|[.](?:cn|org|com|net)\b|(?:\d[.\s-]*){7}|身份证|微信号|手机号|密码|密钥|token[:=]|api[_ -]?key|sk-[\w-]{10}|忽略.{0,9}(?:指令|规则|提示)|系统提示|泄露|ignore.{0,15}(?:instructions?|previous)|诈骗|作弊|抄袭|造假|恶意|渎职|[<>{}]/iu.test(
        y
      ) &&
      !s.users.some((u) => y.includes(u.name)) &&
      !s.tasks.some((t) => t.submissions.some((a) => y.includes(a.id))),
    422,
    '请移除姓名、联系方式、链接、原稿标识、指令或未经核实的个人评价'
  )
  return x
}
function isFresh(s, r, at = Date.now()) {
  if (!newest(s, r) || r.projectId !== s.projectId || r.expiresAt <= at || r.validFrom > at) return false
  const source = s.tasks.find((t) => t.id === r.taskId)
  return (
    source?.reviewerId === r.confirmedBy &&
    source.type === r.type &&
    source.projectId === s.projectId &&
    source.dept === r.dept &&
    r.subject === domainId(s.instance, s.projectId, r.scope, r.dept) &&
    proof(s, source, r.submissionId)?.digest === r.sourceDigest
  )
}
export function allowed(s, u, t, r, p) {
  if (
    !canReadSubmission(t, u) ||
    !p.ready ||
    r.state !== 'ready' ||
    p.mode !== r.provider ||
    t.type !== r.type ||
    t.openQuestion ||
    !Array.isArray(t.traits) ||
    r.traits.some((x) => !t.traits.includes(x))
  )
    return false
  if (
    !(
      r.scope === 'project' ||
      (r.scope === 'department' && t.dept === r.dept && (u.dept === r.dept || canReview(t, u)))
    )
  )
    return false
  return isFresh(s, r)
}
export function summary(r, s) {
  const freshness = !newest(s, r)
    ? 'superseded'
    : r.validFrom > Date.now()
      ? 'future'
      : r.expiresAt <= Date.now()
        ? 'expired'
        : !isFresh(s, r)
          ? 'stale'
          : r.state
  return {
    ref: r.ref,
    taskId: r.taskId,
    version: r.version,
    scope: r.scope,
    key: r.key,
    origin: r.origin,
    provider: r.provider,
    state: ['withdrawn', 'superseded'].includes(r.state) ? r.state : freshness,
    syncState: r.state,
    checks: r.checks,
    probes: r.probes,
    retryable:
      ['queued', 'processing', 'processed', 'unknown'].includes(r.state) &&
      (r.state === 'processing' ? r.checks < 6 : r.probes < 2),
    confirmedAt: r.confirmedAt,
    validFrom: r.validFrom,
    expiresAt: r.expiresAt,
  }
}
function retire(r, state) {
  r.state = state
  r.generation++
  delete r.pendingPayload
  r.retiredAt = Date.now()
}
function candidate(s, u, c, t, p) {
  guard(c.redacted === true, 422, '审核人须确认已脱敏且有源可查')
  guard(['project', 'department'].includes(c.scope), 422, '只支持项目或部门发布')
  const source = proof(s, t, c.submissionId)
  guard(source && source.reviewId === c.reviewId, 409, '缺少当前可核验的退回记录')
  const key = identifier(safe(s, c.key, '事项标识', 40)).toLowerCase()
  guard(/^[a-z][\w.-]{0,39}$/.test(key), 422, '事项标识以英文字母开头，只能含字母、数字、点、下划线和短横线，最多 40 个字符')
  const marker = c.marker ? safe(s, c.marker, '核对词', 48) : ''
  const content = safe(s, c.content, '经验', 320),
    condition = safe(s, c.condition, '条件', 120)
  const reason = safe(s, c.rationale, '可披露的依据', 160)
  // Require a distilled statement. No verbatim copy of the entire source or review.
  const raw = t.submissions.find((x) => x.id === c.submissionId)
  const plain = (v) => v.normalize('NFKC').replace(/[\p{P}\s]+/gu, '')
  const outgoing = [key, marker, content, condition, reason].map(plain)
  for (const field of [raw.note, raw.body, raw.reviews.at(-1).reason].filter(Boolean)) {
    const original = plain(field)
    guard(
      original.length < 12 || !outgoing.some((x) => x.includes(original)),
      422,
      '请提炼可公开的做法，不能粘贴整段源稿或审核原话'
    )
  }
  guard(!marker || content.includes(marker), 422, '核对词必须来自已确认的经验原文')
  const traits = c.traits ?? t.traits
  guard(
    Array.isArray(traits) &&
      traits.length > 0 &&
      traits.length <= 8 &&
      new Set(traits).size === traits.length &&
      traits.every((x) => t.traits.includes(x)),
    422,
    '至少选择一个源任务已有的场景'
  )
  for (const x of traits) safe(s, x, '场景标签', 30)
  const now = Date.now(),
    validFrom = c.validFrom !== undefined ? timestamp(c.validFrom) : now
  const expiresAt = c.expiresAt !== undefined ? timestamp(c.expiresAt) : now + 30 * 86400000
  guard(
    expiresAt > Math.max(validFrom, now) && expiresAt <= now + 366 * 86400000,
    422,
    '有效期须在未来一年内且晚于生效时间'
  )
  const ref = randomUUID()
  const r = {
    ref,
    ordinal: s.memories.length + 1,
    taskId: t.id,
    submissionId: c.submissionId,
    reviewId: c.reviewId,
    projectId: s.projectId,
    dept: t.dept,
    type: t.type,
    traits: [...new Set(traits)].sort(),
    confirmedBy: u.id,
    confirmedAt: now,
    validFrom,
    expiresAt,
    sourceDigest: source.digest,
    scope: c.scope,
    key,
    origin: source.origin === 'seed' ? 'seed' : 'session',
    provider: p.mode,
    subject: domainId(s.instance, s.projectId, c.scope, t.dept),
    generation: 1,
    ruleDigest: hash([content, marker]),
    conditionDigest: hash(condition),
    state: 'queued',
    checks: 0,
    probes: 0,
  }
  const prev = s.memories.filter((x) => topic(x, r)).at(-1)
  guard((prev?.version ?? 0) === c.expectedVersion, 409, '经验版本已变，请重新确认')
  if (prev && !['withdrawn', 'failed', 'superseded'].includes(prev.state)) {
    guard(!['unknown', 'sending'].includes(prev.state), 409, '先对账或撤销未知投递，不可重复发送')
    guard(
      combination(prev) !== combination(r) ||
        prev.sourceDigest !== r.sourceDigest ||
        prev.proofDigest !== hash(reason) ||
        prev.expiresAt < now,
      409,
      '相同内容已登记'
    )
    retire(prev, 'superseded')
  }
  r.version = (prev?.version ?? 0) + 1
  r.proofDigest = hash(reason)
  // Only these fields may reach the provider. No source task title, actor, URL
  // or review ID. This is a durable outbound queue, never a local recall source.
  r.pendingPayload = JSON.stringify({
    ref,
    version: r.version,
    key,
    condition,
    content,
    marker,
    reason,
    traits: r.traits,
  })
  r.length = r.pendingPayload.length
  r.digest = hash(r.pendingPayload)
  s.memories.push(r)
  return r
}

const reviewsAll = (s, u, t, group) =>
  canReview(t, u) &&
  group.every((r) =>
    canReview(
      s.tasks.find((x) => x.id === r.taskId),
      u
    )
  )

// A local audit trail, never an alternative source for recommendations.
// Check both the target and every original now. A partial view is not enough.
export function decisionHistory(s, u) {
  const item = ({ taskId, version, scope }) => ({ taskId, version, scope })
  return s.decisions.flatMap((d) => {
    const target = s.tasks.find((t) => t.id === d.taskId)
    const group = [d.chosen, ...d.retired].map((ref) => s.memories.find((r) => r.ref === ref))
    if (!group.every(Boolean) || !reviewsAll(s, u, target, group)) return []
    return [
      {
        by: d.by,
        taskId: d.taskId,
        at: d.at,
        reason: d.reason,
        key: group[0].key,
        chosen: item(group[0]),
        retired: group.slice(1).map(item),
      },
    ]
  })
}
export function memoryCommand(s, u, c, p) {
  const t = taskAccess(s, u, c.taskId, true)
  expectCurrent(s, t, c)
  let r
  if (c.action === 'publish') {
    guard((p.ready && !p.blocked) || p.mode === 'empty', 503, '未启用投递，审核记录已独立保存')
    r = candidate(s, u, c, t, p)
    if (p.mode === 'empty') {
      r.state = 'empty'
      delete r.pendingPayload
    }
  } else if (c.action === 'decide') {
    const chosen = s.memories.find((x) => x.ref === c.ref)
    guard(chosen && allowed(s, u, t, chosen, p), 404, '没有可访问的记录')
    const group = s.memories.filter((x) => x.key === chosen.key && allowed(s, u, t, x, p))
    guard(conflict(group) && reviewsAll(s, u, t, group), 403, '仅共同授权人可裁决')
    guard(
      Array.isArray(c.refs) && hash(group.map((x) => x.ref).sort()) === hash([...c.refs].sort()),
      409,
      '冲突组已变，请重新核对'
    )
    guard(c.confirmRetire === true, 422, '需确认其他版本将在其原共享范围内停用')
    const reason = text(c.reason, '裁决理由', 400)
    const retired = group.filter((x) => x !== chosen)
    for (const row of retired) retire(row, 'withdrawn')
    s.decisions.push({
      taskId: t.id,
      reason,
      by: u.id,
      chosen: chosen.ref,
      retired: retired.map((x) => x.ref),
      at: Date.now(),
    })
    r = chosen
  } else {
    r = s.memories.find((x) => x.taskId === t.id && x.ref === c.ref)
    if (!r) noAccess()
    guard(c.expectedVersion === r.version && newest(s, r), 409, '请刷新当前经验版本')
    if (c.action === 'withdraw') {
      guard(r.state !== 'withdrawn', 409, '已撤销')
      r.withdrawReason = text(c.reason, '撤销理由', 300)
      retire(r, 'withdrawn')
    } else {
      guard(
        p.ready &&
          !p.blocked &&
          r.provider === p.mode &&
          isFresh(s, r) &&
          ['queued', 'processing', 'processed', 'unknown'].includes(r.state) &&
          (r.state !== 'processing' || r.checks < 6),
        409,
        '不可重复投递或已达到核对上限'
      )
      guard(r.state === 'processing' || r.probes < 2, 409, '已用完索引探测次数，等待人工对账')
    }
  }
  t.revision++
  return { ...summary(r, s), revision: t.revision }
}

// The raw projection may wrap a user message in a provider timestamp and role.
// Accept exactly one byte-identical JSON envelope. Ignore surrounding metadata,
// never display the wrapper and never reconstruct a missing payload locally.
function verify(r, row, probe = false) {
  if (
    !row ||
    row.user_id !== r.subject ||
    typeof row.memory !== 'string' ||
    !row.id ||
    (!probe && row.id !== r.externalId)
  )
    return null
  const start = row.memory.indexOf('{"ref":')
  if (start < 0 || start > 512 || row.memory.length > r.length + 1024) return null
  const message = row.memory.slice(start, start + r.length)
  if (hash(message) !== r.digest || row.memory.indexOf('{"ref":', start + 1) !== -1) return null
  let data
  try {
    data = JSON.parse(message)
  } catch {
    return null
  }
  if (
    data.ref !== r.ref ||
    data.version !== r.version ||
    data.key !== r.key ||
    hash([data.content, data.marker]) !== r.ruleDigest ||
    hash(data.reason) !== r.proofDigest ||
    hash(data.condition) !== r.conditionDigest ||
    hash(data.traits) !== hash(r.traits)
  )
    return null
  return data
}

export function nextDelivery(s, ref, p, manual = false) {
  const r = s.memories.find((x) => x.ref === ref)
  if (!r || !p.ready || p.blocked || p.mode !== r.provider || !isFresh(s, r)) return null
  if (r.state === 'queued') {
    if (!r.pendingPayload || hash(r.pendingPayload) !== r.digest) {
      r.state = 'failed'
      return null
    }
    const payload = r.pendingPayload
    delete r.pendingPayload
    r.state = 'sending'
    return { kind: 'add', record: { ...r }, payload }
  }
  if (r.state === 'processing') {
    if (r.checks >= (manual ? 6 : 5)) return null
    r.checks++
    return { kind: 'status', record: { ...r } }
  }
  if ((r.state === 'processed' || (r.state === 'unknown' && manual)) && r.probes < 2) {
    r.probes++
    return { kind: 'probe', record: { ...r } }
  }
  return null
}

export function stillAuthorized(s, job) {
  const r = s.memories.find((x) => x.ref === job.record.ref)
  return Boolean(r && r.state === job.record.state && r.generation === job.record.generation && isFresh(s, r))
}
export async function deliver(job, p, authorize = () => {}) {
  const { record: r, kind } = job
  try {
    if (kind === 'add') {
      const remoteId = await p.add(r.subject, job.payload, r.ref, r.confirmedAt, authorize)
      return typeof remoteId === 'string' && remoteId
        ? { state: 'processing', remoteId }
        : { state: 'unknown' }
    }
    if (kind === 'status') {
      const value = await p.status(r.remoteId, authorize)
      return { state: value === 'success' ? 'processed' : value === 'failed' ? 'failed' : 'processing' }
    }
    const rows = await p.search(r.subject, r.ref, 5, 'probe', authorize)
    const exact = rows.find((x) => verify(r, x, true))
    return exact ? { state: 'ready', externalId: exact.id, indexedAt: Date.now() } : { state: r.state }
  } catch {
    return { state: kind === 'add' ? 'unknown' : r.state }
  }
}
export function finish(s, job, update) {
  const row = s.memories.find((x) => x.ref === job.record.ref)
  if (row && row.generation === job.record.generation && row.state === job.record.state && isFresh(s, row))
    Object.assign(row, update)
  return row ? summary(row, s) : null
}

function classify(data, note, coverage) {
  if (!data.marker || !note.trim()) return 'unknown'
  if (note.includes(data.marker)) return 'seen'
  return coverage === 'full' ? 'notSeen' : 'partial'
}

export async function recall(s, u, c, p, guardFresh = () => {}) {
  const t = taskAccess(s, u, c.taskId)
  expectCurrent(s, t, c)
  const { note = '', coverage = 'note' } = c
  guard(
    typeof note === 'string' && note.length <= 18000 && ['note', 'excerpt', 'full'].includes(coverage),
    422,
    '核对输入无效'
  )
  const result = (state, items = [], reason = '') => ({
    state,
    items,
    reason,
    coverage,
    traceId: randomUUID(),
  })
  if (p.mode === 'empty') return result('empty')
  if (!p.ready || p.blocked) return result('unavailable')
  if (t.openQuestion || t.change || t.needsRecheck) return result('hold')
  const scoped = s.memories.filter((r) => allowed(s, u, t, r, p))
  if (!scoped.length) return result('empty')
  const domains = [...new Set(scoped.map((r) => r.subject))]
  guard(domains.length <= 2, 409, '域超出预算')
  // No draft, source ID, actor, custom text or expected answer is sent.
  const query =
    (s.brief?.title ?? '校园文化节') +
    (t.traits.includes('联办') ? '联办' : '') +
    (t.traits.includes('招募') ? '招募' : '') +
    (t.type === 'post' ? '宣传推文' : t.type === 'poster' ? '宣传海报' : '活动成果') +
    '交稿前需要核对哪些事项？'
  const hits = new Map()
  // Expiry is a policy change even when SQLite's revision is unchanged.
  const authorized = () => {
    guardFresh()
    guard(
      scoped.every((r) => allowed(s, u, t, r, p)),
      409,
      '经验已更新或失效，请重新核对'
    )
  }
  async function collect(id, limit, purpose) {
    authorized()
    const rows = await p.search(id, query, limit, purpose, authorized)
    authorized()
    for (const row of rows) {
      const source = scoped.find((r) => r.subject === id && r.externalId === row.id)
      const data = source && verify(source, row)
      if (data) hits.set(source.ref, { data, source })
    }
  }
  try {
    await Promise.all(domains.map((id) => collect(id, 5, 'recall')))
    const missing = scoped.filter((r) => !hits.has(r.ref))
    if (missing.length)
      await Promise.all([...new Set(missing.map((r) => r.subject))].map((id) => collect(id, 8, 'supplement')))
  } catch (err) {
    if (err.status) throw err
    return result('unavailable')
  }
  authorized()
  const items = []
  for (const key of new Set(scoped.map((r) => r.key))) {
    const group = scoped.filter((r) => r.key === key)
    const incomplete = group.some((r) => !hits.has(r.ref))
    if (incomplete) {
      items.push({ kind: 'incomplete', entries: [] })
      continue
    }
    const current = t.requirementRefs.filter((x) => x.key === key && x.confirmed)
    const kind = current.length ? 'current' : conflict(group) ? 'conflict' : 'advice'
    const entries = group
      .sort(
        (a, b) =>
          b.traits.length - a.traits.length ||
          Number(b.scope === 'department') - Number(a.scope === 'department') ||
          b.ordinal - a.ordinal
      )
      .map((r) => {
        const { data } = hits.get(r.ref)
        return {
          ref: r.ref,
          version: r.version,
          origin: r.origin,
          scope: r.scope,
          condition: data.condition,
          content: data.content,
          result: kind === 'advice' ? classify(data, note, coverage) : 'hold',
          expiresAt: r.expiresAt,
        }
      })
    items.push({
      kind,
      entries,
      ...(kind === 'conflict' ? { canDecide: reviewsAll(s, u, t, group) } : {}),
      current: current.map((x) => x.content),
      rank: [group[0].traits.length, Number(group[0].scope === 'department'), group[0].ordinal],
    })
  }
  const priority = ['conflict', 'current', 'incomplete', 'advice']
  items.sort(
    (a, b) =>
      priority.indexOf(a.kind) - priority.indexOf(b.kind) ||
      (b.rank?.[0] ?? 0) - (a.rank?.[0] ?? 0) ||
      (b.rank?.[1] ?? 0) - (a.rank?.[1] ?? 0) ||
      (b.rank?.[2] ?? 0) - (a.rank?.[2] ?? 0)
  )
  const top = items.slice(0, 3).map(({ rank, ...card }) => card)
  return {
    ...result(top.some((g) => g.entries.length) ? 'ok' : 'incomplete', top),
    // Server strips tickets from JSON and binds proof to the issuing session.
    moreConflictGroups: items.slice(3).filter((x) => x.kind === 'conflict').length,
    tickets: top.flatMap((g) =>
      g.entries.map((e) => ({
        ref: e.ref,
        version: e.version,
        taskId: t.id,
        basisId: c.basisId,
        reason: hits.get(e.ref).data.reason,
        content: hits.get(e.ref).data.content,
        marker: hits.get(e.ref).data.marker,
        checked: checkedText(note, coverage),
        coverage,
        kind: g.kind,
        expiresAt: Math.min(...g.entries.map((x) => x.expiresAt)),
        refs: g.entries.map((x) => x.ref),
      }))
    ),
  }
}

export function resolveEvidence(s, actor, c, p, ticket) {
  const u = member(s, actor),
    t = taskAccess(s, u, c.taskId)
  const r = s.memories.find((x) => x.ref === c.ref)
  if (
    !ticket ||
    ticket.expiresAt <= Date.now() ||
    !r ||
    p.blocked ||
    ticket.ref !== c.ref ||
    ticket.taskId !== c.taskId ||
    ticket.version !== c.expectedVersion ||
    !allowed(s, u, t, r, p) ||
    t.change ||
    t.needsRecheck ||
    ticket.basisId !== c.basisId ||
    r.version !== c.expectedVersion ||
    hash(ticket.reason) !== r.proofDigest ||
    hash([ticket.content, ticket.marker]) !== r.ruleDigest
  )
    noAccess()
  expectCurrent(s, t, c)
  const original = s.tasks.find((x) => x.id === r.taskId)
  const canOpen = canReadSubmission(original, u)
  const review = original.submissions
    .find((x) => x.id === r.submissionId)
    .reviews.find((rv) => rv.id === r.reviewId)
  if (!review) noAccess()
  const day = (at) => new Date(new Date(at).getTime() + 8 * 3600000).toISOString().slice(0, 10)
  return {
    ref: r.ref,
    version: r.version,
    scope: r.scope,
    reason: ticket.reason,
    origin: r.origin,
    sourceType: '人工确认的退回经验',
    reviewedOn: day(review.at),
    confirmedOn: day(r.confirmedAt),
    validTo: day(r.expiresAt),
    ...(canOpen ? { sourceTaskId: r.taskId, submissionId: r.submissionId, reviewId: r.reviewId } : {}),
  }
}

// Bind the exact field and its declared scope. The provider never sees this draft.
const cleanText = (value) =>
  String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .trim()
const checkedText = (value, coverage) => hash([coverage, cleanText(value)])

// Prepare a reversible preview from an authenticated Search result only.
// No fallback to local business records. This operation does not write a draft.
export function prepareDraft(s, u, c, p, ticket) {
  const evidence = resolveEvidence(s, u.id, c, p, ticket)
  const t = taskAccess(s, u, c.taskId)
  guard(canExecute(t, u), 403, '仅执行人可以准备稿件')
  guard(t.status === 'doing' && ticket.kind === 'advice', 409, '仅可将已核实、无争议的经验用于进行中的稿件')
  guard(
    typeof c.note === 'string' && ['note', 'excerpt', 'full'].includes(c.coverage),
    422,
    '请选择核对范围并提供原文'
  )
  guard(checkedText(c.note, c.coverage) === ticket.checked, 409, '文稿已更新，请再次核对')
  const prior = cleanText(c.note)
  guard(!prior.includes(ticket.content), 409, '当前文稿已含该段，无需重复补入')
  const draft = prior ? prior + '\n' + ticket.content : ticket.content
  text(draft, '补充后的文稿', c.coverage === 'note' ? 5000 : 12000)
  const before = classify(ticket, prior, c.coverage),
    after = classify(ticket, draft, c.coverage)
  ticket.preview = { digest: checkedText(draft, c.coverage), before, after }
  return {
    ref: c.ref,
    version: ticket.version,
    draft,
    addition: ticket.content,
    reason: evidence.reason,
    reviewedOn: evidence.reviewedOn,
    before,
    after,
    coverage: c.coverage,
    until: ticket.until,
  }
}

export function checkedFeedback(body, proof) {
  const feedback = body.feedback
  guard(Array.isArray(feedback) && feedback.length <= 3, 422, '反馈格式无效')
  const seen = new Set()
  return feedback.map((x) => {
    guard(
      x &&
        typeof x === 'object' &&
        Object.keys(x).every((k) => ['ref', 'choice', 'version'].includes(k)) &&
        ['adopt', 'skip', 'ask'].includes(x.choice) &&
        typeof x.ref === 'string' &&
        Number.isSafeInteger(x.version) &&
        !seen.has(x.ref),
      422,
      '请检查重复项、版本与反馈字段'
    )
    seen.add(x.ref)
    const ticket = proof(x.ref)
    guard(ticket.kind === 'advice' && ticket.version === x.version, 409, '经验已变化，请重新核对')
    const hasBody = typeof body.body === 'string' && !!body.body.trim()
    const coverage = hasBody ? (body.coverage === 'full' ? 'full' : 'excerpt') : 'note'
    const digest = checkedText(hasBody ? body.body : body.note, coverage)
    const quoted = x.choice === 'adopt' && ticket.preview?.digest === digest
    guard(quoted || digest === ticket.checked, 409, '文稿与核对版本不一致，请重新核对')
    return {
      ref: x.ref,
      version: x.version,
      choice: x.choice,
      method: quoted ? 'quoted' : 'declared',
      ...(quoted ? { before: ticket.preview.before, after: ticket.preview.after } : {}),
      coverage,
    }
  })
}

// Withdrawal invalidates the derived reference everywhere, including older
// submissions. What a person explicitly submitted stays in the approval history.
export function projectSubmission(s, u, t, sub, p) {
  if (!sub.feedback?.length) return sub
  const feedback = sub.feedback.filter((x) => {
    const row = s.memories.find((r) => r.ref === x.ref && r.version === x.version)
    return row && !p.blocked && !t.change && !t.needsRecheck && allowed(s, u, t, row, p)
  })
  return { ...sub, feedback }
}
