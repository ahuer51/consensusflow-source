import { randomUUID } from 'node:crypto'
import {
  apply,
  basis,
  graph,
  view,
  requireThat as guard,
  text,
  canExecute,
  canReview,
  canReadSubmission,
  draftCounter,
  normalizeAnchor,
} from './domain.mjs'
import { hash } from './provider.mjs'

export function member(s, id) {
  const u = s.users.find((x) => x.id === id && !x.disabled)
  guard(u, 403, '当前身份无项目权限')
  return u
}
export function reviewer(user) {
  guard(user.role === 'reviewer', 403, '仅授权审核人可操作')
}
export function taskAccess(s, user, id, write = false) {
  const t = s.tasks.find((t) => t.id === id)
  guard(write ? canReview(t, user) : canReadSubmission(t, user), 404, '没有可访问的记录')
  return t
}
export function expectCurrent(s, t, c) {
  guard(t.revision === c.revision && basis(s, t) === c.basisId, 409, '任务版本或依据已变化，请重新打开')
}
export function identifier(value) {
  guard(typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(value), 422, '标识格式不正确')
  return value
}
function unique(values, label) {
  guard(new Set(values).size === values.length, 422, label + '重复')
}
function requirement(x) {
  guard(
    x && Number.isSafeInteger(x.version) && x.version > 0 && typeof x.confirmed === 'boolean',
    422,
    '要求须含版本、确认状态与出处'
  )
  return {
    id: identifier(x.id),
    key: identifier(x.key),
    version: x.version,
    content: text(x.content, '要求', 500),
    source: text(x.source, '出处', 120),
    confirmed: x.confirmed,
  }
}

// I01. Import the whole batch inside the caller's write transaction. Resolve
// prerequisites in either order. Aggregate parents never enter the status graph.
function assigned(s, u, c) {
  reviewer(u)
  guard(
    c.revision === 0 && c.assignmentVersion === 1 && c.schemaVersion === 1,
    409,
    '首版下发需 assignmentVersion=1、revision=0'
  )
  guard(Array.isArray(c.tasks) && c.tasks.length > 0 && c.tasks.length <= 100, 422, '下发 1 至 100 个叶任务')
  const parents = c.parents ?? []
  guard(Array.isArray(parents) && parents.length <= 50, 422, '父项无效')
  const ids = [...s.tasks, ...s.parents, ...parents, ...c.tasks].map((x) => identifier(x?.id))
  unique(ids, '任务编号')
  for (const p of parents) {
    guard(p.projectId == null || p.projectId === s.projectId, 422, '父项不属于当前项目')
    guard(Array.isArray(p.requirementRefs), 422, '父项缺要求列表')
    s.parents.push({
      id: p.id,
      title: text(p.title, '父项', 120),
      requirementRefs: p.requirementRefs.map(requirement),
    })
  }
  if (c.brief) {
    s.brief = {
      title: text(c.brief.title, '活动名称', 60),
      notice: text(c.brief.notice, '活动通知', 3000),
    }
  }
  const todo = [...c.tasks],
    result = []
  while (todo.length) {
    const i = todo.findIndex(
      (t) => Array.isArray(t.preIds) && t.preIds.every((id) => s.tasks.some((x) => x.id === id))
    )
    guard(i >= 0, 422, '前置缺失、指向父项或存在环')
    const [t] = todo.splice(i, 1)
    const parent = t.parentId ? s.parents.find((p) => p.id === t.parentId) : null
    guard(!t.parentId || parent, 422, '父项引用不存在')
    guard(Array.isArray(t.requirementRefs) && t.reviewerId && t.ownerId, 422, '缺执行人、审核人或要求列表')
    guard(t.traits == null || Array.isArray(t.traits), 422, '场景必须为列表')
    const refs = [...structuredClone(parent?.requirementRefs ?? []), ...t.requirementRefs.map(requirement)]
    unique(
      refs.map((x) => x.id),
      '要求引用'
    )
    const task = { ...t, requirements: refs.map((x) => x.content) }
    apply(s, u, { action: 'import', task, taskId: t.id, revision: 0 })
    const row = s.tasks.at(-1)
    row.parentId = parent?.id
    row.requirementRefs = refs
    row.openQuestion = refs.some((x) => !x.confirmed)
    row.assignmentId = c.eventId
    result.push({
      id: row.id,
      revision: row.revision,
      clarify: refs.filter((x) => !x.confirmed).map((x) => x.id),
    })
  }
  rebuildInheritance(s)
  s.graphVersion++
  return { tasks: result, graphVersion: s.graphVersion }
}

export function statistics(tasks) {
  const count = (f) => tasks.filter(f).length
  const effective = count((t) => t.effectiveDone)
  return {
    total: tasks.length,
    todo: count((t) => ['assigned', 'ready'].includes(t.status)),
    doing: count((t) => t.status === 'doing'),
    reviewing: count((t) => t.status === 'reviewing'),
    done: count((t) => t.status === 'done'),
    effective,
    blocked: count((t) => t.blocked),
    recheck: count((t) => t.needsRecheck),
    completion: tasks.length ? effective / tasks.length : null,
  }
}
export function board(s, u) {
  const tasks = view(s, u).map((t) => ({
    ...t,
    actionable: canReadSubmission(t, u),
    mine:
      (canExecute(t, u) && (t.status !== 'done' || !!t.change)) ||
      (canReview(t, u) && (t.status === 'reviewing' || t.needsRecheck || t.openQuestion)),
  }))
  return {
    me: u,
    brief: s.brief ?? null,
    users: s.users.filter((x) => !x.disabled),
    projectId: s.projectId,
    tasks,
    stats: statistics(tasks),
    graphVersion: s.graphVersion,
    aclVersion: s.aclVersion,
    sequence: s.sequence,
    parents: s.parents.map(({ id, title }) => ({ id, title })),
  }
}

// I03. Never pass submission bodies, reviews or memory records to the graph.
export function dependencyView(s, u, version = null) {
  reviewer(u)
  guard(version === null || version === s.graphVersion, 409, '依赖图已更新')
  return {
    graphVersion: s.graphVersion,
    tasks: view(s, u).map((t) => ({
      id: t.id,
      preIds: t.preIds,
      ownerId: t.ownerId,
      revision: t.revision,
      epoch: t.epoch,
      status: t.status,
      requirementRefs: t.requirementRefs.map(({ id, version }) => ({ id, version })),
      effectiveDone: t.effectiveDone,
    })),
  }
}

function emit(s, t, type, detail = {}) {
  const row = {
    eventId: randomUUID(),
    projectId: s.projectId,
    schemaVersion: 1,
    sequence: ++s.sequence,
    taskId: t.id,
    revision: t.revision,
    epoch: t.epoch,
    at: new Date().toISOString(),
    type,
    ...detail,
  }
  s.events.push(row)
  return row
}

// Keep only current propagated decisions reachable through the live graph.
// History and acknowledgements remain immutable when the last path disappears.
function rebuildInheritance(s) {
  const tasks = new Map(s.tasks.map((t) => [t.id, t]))
  const inherited = new Map()
  for (const id of graph(s.tasks).views.keys()) {
    const t = tasks.get(id)
    const local = t.requirementRefs.filter((r) => !r.upstream)
    const upstream = new Map()
    for (const pre of t.preIds) for (const [key, ref] of inherited.get(pre)) upstream.set(key, ref)
    t.requirementRefs = [...local, ...[...upstream.values()].sort((a, b) => a.id.localeCompare(b.id))]
    t.requirements = t.requirementRefs.map((r) => r.content)
    for (const r of local.filter((x) => x.changedByEvent)) {
      const key = 'upstream.' + hash([t.id, r.id]).slice(0, 36)
      upstream.set(key, {
        ...r,
        id: key,
        source: t.title + ' · ' + r.source,
        upstream: { taskId: t.id, requirementId: r.id },
      })
    }
    inherited.set(id, upstream)
  }
}

function change(s, u, c, t) {
  guard(
    c.schemaVersion === 1 && c.graphVersion === s.graphVersion && c.epoch === t.epoch,
    409,
    '依赖图或目标版本已变，请重取'
  )
  guard(c.sequence === s.changes.length + 1, 409, '变更顺序不连续')
  const old = t.requirementRefs.find((x) => x.id === c.requirementId)
  guard(
    old && !old.upstream && old.confirmed && c.fromVersion === old.version && c.toVersion === old.version + 1,
    409,
    '决议缺版或要求未确认'
  )
  guard(
    c.next &&
      (!c.next.id || c.next.id === old.id) &&
      (!c.next.key || c.next.key === old.key) &&
      (c.next.version === undefined || c.next.version === c.toVersion),
    409,
    '新旧要求引用不匹配'
  )
  const next = requirement({ ...c.next, id: old.id, key: old.key, version: c.toVersion })
  guard(next.confirmed && next.content !== old.content, 422, '请提供不同的已确认要求')
  guard(
    !/(?:周|星期)[一二三四五六日天]/.test(next.content) ||
      /\d{4}[-年/]\d{1,2}[-月/]\d{1,2}/.test(next.content.replace(/\s/g, '')),
    422,
    '请明确变更的完整年月日'
  )
  for (const m of next.content.replace(/\s+/g, '').matchAll(/(\d{4})[-年/](\d{1,2})[-月/](\d{1,2})/g)) {
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))
    guard(
      d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3],
      422,
      '要求中的日期不存在'
    )
  }
  const outdatedText = c.outdatedText ? text(c.outdatedText, '原文锚点', 60) : null
  if (outdatedText)
    guard(!normalizeAnchor(next.content).includes(normalizeAnchor(outdatedText)), 422, '新要求仍有旧锚点')
  next.changedByEvent = c.eventId
  next.obsolete = [
    ...new Set(
      [...(old.obsolete ?? []), outdatedText].filter(
        (x) => x && !normalizeAnchor(next.content).includes(normalizeAnchor(x))
      )
    ),
  ]
  const before = new Map(s.tasks.map((x) => [x.id, x.epoch]))
  const reason = text(c.reason, '变更理由', 300)
  apply(s, u, { ...c, action: 'change', reason })
  const pos = t.requirementRefs.indexOf(old)
  t.requirementRefs[pos] = next
  t.requirements[pos] = next.content
  const affected = []
  for (const row of s.tasks.filter((x) => before.get(x.id) !== x.epoch)) {
    const diff = row.changes.at(-1)
    Object.assign(diff, { before: old, after: next, outdatedText })
    affected.push({ taskId: row.id, epoch: row.epoch, needsRecheck: row.needsRecheck })
  }
  rebuildInheritance(s)
  const receipt = { eventId: c.eventId, sequence: c.sequence, graphVersion: s.graphVersion, affected }
  s.changes.push(receipt)
  return receipt
}

export function dispatch(s, u, c) {
  guard(c.schemaVersion === undefined || c.schemaVersion === 1, 422, '只支持 schemaVersion=1')
  const previous = new Map(s.tasks.map((t) => [t.id, { rev: t.revision, epoch: t.epoch, effective: false }]))
  const snapshot = graph(s.tasks)
  for (const [id, p] of previous) p.effective = snapshot.views.get(id).effectiveDone
  let result
  if (c.action === 'assign') result = assigned(s, u, c)
  else if (c.action === 'consume') {
    reviewer(u)
    guard(['m1', 'm3', 'm4'].includes(c.consumer), 422, '消费方无效')
    const e = s.events.find((x) => x.eventId === c.ref)
    guard(e, 404, '没有可访问的事件')
    const old = s.consumed.find((x) => x.consumer === c.consumer && x.eventId === c.ref)
    if (old) return old
    const cursor = Math.max(
      0,
      ...s.consumed.filter((x) => x.consumer === c.consumer && x.taskId === e.taskId).map((x) => x.sequence)
    )
    const receipt = {
      consumer: c.consumer,
      eventId: c.ref,
      taskId: e.taskId,
      sequence: e.sequence,
      stale: e.sequence <= cursor,
    }
    s.consumed.push(receipt)
    return receipt
  } else {
    guard(!['change', 'import'].includes(c.action), 422, '使用 assign 或 recheck 契约')
    const t = s.tasks.find((x) => x.id === c.taskId)
    guard(t, 404, '任务不存在')
    if (['draft', 'discardDraft', 'question'].includes(c.action)) {
      guard(canExecute(t, u), 403, '仅执行人可写入')
      expectCurrent(s, t, c)
      guard(['assigned', 'ready', 'doing'].includes(t.status), 409, '当前状态无法编辑个人草稿')
      if (c.action === 'question') {
        guard(t.status === 'assigned' && !t.openQuestion, 409, '仅可在接收前提出新问题')
        const ref = t.requirementRefs.find((x) => x.id === c.requirementId)
        guard(ref && !ref.upstream, 422, '请选本任务要求。继承的决议须由来源任务处理')
        t.question = text(c.question, '疑问', 500)
        t.requirementRefs = t.requirementRefs.map((x) => (x.id === ref.id ? { ...x, confirmed: false } : x))
        t.openQuestion = true
        t.epoch++
        t.revision++
        emit(s, t, 'ClarificationRequested', { requirementId: ref.id })
        return { taskId: t.id, revision: t.revision }
      }
      guard(draftCounter(t) === c.draftVersion, 409, '另一窗口已修改个人草稿')
      t.draftVersion = draftCounter(t) + 1
      if (c.action === 'draft') {
        const note = c.note ? text(c.note, '草稿说明', 5000) : ''
        const body = c.body ? text(c.body, '草稿正文', 12000) : ''
        guard(note || body, 422, '先写一点草稿内容')
        t.privateDraft = {
          version: t.draftVersion,
          ownerId: u.id,
          at: new Date().toISOString(),
          note,
          body,
          coverage: c.coverage === 'full' ? 'full' : 'excerpt',
          basisId: c.basisId,
        }
      } else delete t.privateDraft
      return { taskId: t.id, draftVersion: t.draftVersion }
    } else if (c.action === 'recheck') {
      taskAccess(s, u, t.id, true)
      expectCurrent(s, t, c)
      result = change(s, u, c, t)
    } else if (c.action === 'clarify') {
      taskAccess(s, u, t.id, true)
      expectCurrent(s, t, c)
      guard(t.openQuestion && t.status === 'assigned', 409, '没有待澄清要求')
      const i = t.requirementRefs.findIndex((x) => x.id === c.requirementId && !x.confirmed)
      guard(i >= 0, 409, '未找到待澄清要求')
      const old = t.requirementRefs[i]
      const next = requirement({
        ...old,
        source: c.source,
        content: c.content,
        confirmed: true,
        version: old.version + 1,
      })
      ;(t.clarifications ??= []).push({
        original: old,
        question: t.question ?? '待确认',
        response: next,
        by: u.id,
        at: new Date().toISOString(),
      })
      t.requirementRefs[i] = next
      t.requirements[i] = next.content
      t.openQuestion = t.requirementRefs.some((x) => !x.confirmed)
      if (!t.openQuestion) delete t.question
      t.epoch++
      t.revision++
      result = { taskId: t.id, openQuestion: t.openQuestion, revision: t.revision }
    } else {
      if (['addEdge', 'removeEdge'].includes(c.action))
        guard(s.graphVersion === c.graphVersion, 409, '依赖图已变')
      if (c.action === 'reopen') c = { ...c, eventId: randomUUID() }
      if (c.action === 'submit')
        guard(draftCounter(t) === (c.draftVersion ?? 0), 409, '个人草稿已更新，请核对新版本')
      result = apply(s, u, c)
      if (['addEdge', 'removeEdge'].includes(c.action)) rebuildInheritance(s)
    }
  }
  for (const t of s.tasks) {
    const prev = previous.get(t.id)
    if (prev?.rev === t.revision) continue
    const direct = t.id === c.taskId
    if (prev?.effective && t.epoch !== prev.epoch) emit(s, t, 'CompletionInvalidated')
    const type = !prev
      ? 'Assigned'
      : !direct
        ? 'DependencyChanged'
        : ({
            submit: 'Submitted',
            approve: 'Reviewed',
            return: 'Reviewed',
            ack: 'ChangeAcknowledged',
            recheck: 'RecheckRequested',
            reaffirm: 'RecheckResolved',
            revise: 'RecheckResolved',
            reopen: 'Reopened',
            clarify: 'Clarified',
            start: 'Started',
            confirm: 'Accepted',
          }[c.action] ?? 'DependencyChanged')
    const detail = { result: direct ? c.action : type }
    if (['ChangeAcknowledged', 'RecheckRequested'].includes(type)) detail.changeId = c.eventId
    if (type === 'RecheckResolved')
      detail.changeIds = t.changes
        .filter((x) => !x.resolvedAt)
        .map((x) => {
          x.resolvedAt = new Date().toISOString()
          x.resolution = c.action
          return x.eventId
        })
    if (type === 'Submitted') detail.artifactRef = t.submissions.at(-1).id
    emit(s, t, type, detail)
    if (direct && (c.action === 'approve' || (c.action === 'reaffirm' && t.status === 'done')))
      emit(s, t, 'Completed', { artifactRef: t.finalId })
  }
  return result
}

export function fingerprint(value) {
  const stable = (x) =>
    Array.isArray(x)
      ? x.map(stable)
      : x && typeof x === 'object'
        ? Object.fromEntries(
            Object.keys(x)
              .sort()
              .map((k) => [k, stable(x[k])])
          )
        : x
  return hash(stable(value))
}
