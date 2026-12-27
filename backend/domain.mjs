import { randomUUID } from 'node:crypto'
import { hash } from './provider.mjs'

export function requireThat(ok, status = 409, message = '当前状态不允许此操作，请刷新任务') {
  if (!ok) throw Object.assign(new Error(message), { status })
}

export function text(value, label, max = 2000) {
  requireThat(
    typeof value === 'string' &&
      value.trim() &&
      value.length <= max &&
      !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value),
    422,
    `${label}不能为空，且最多 ${max} 字`
  )
  return value.trim()
}

// The timestamp must describe a real local calendar date, before UTC conversion.
// Date.parse alone rolls invalid days (e.g. 29 Feb 2027) into the next month.
export function timestamp(value) {
  const parts =
    typeof value === 'string' &&
    /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(
      value
    )
  requireThat(parts && Number.isFinite(Date.parse(value)), 422, '请填写带时区的完整时间')
  const d = new Date(Date.UTC(+parts[1], +parts[2] - 1, +parts[3]))
  requireThat(d.toISOString().slice(0, 10) === value.slice(0, 10), 422, '日期不存在')
  return Date.parse(value)
}

export const canReview = (t, u) =>
  !!(t && u && !u.disabled && u.role === 'reviewer' && t.reviewerId === u.id && t.ownerId !== u.id)
export const canExecute = (t, u) =>
  !!(t && u && !u.disabled && u.role === 'member' && t.ownerId === u.id && u.dept === t.dept)
export const canReadSubmission = (t, u) => canExecute(t, u) || canReview(t, u)
export const draftCounter = (t) => t.draftVersion ?? t.privateDraft?.version ?? 0
export const normalizeAnchor = (s) =>
  s
    .normalize('NFKC')
    .replace(/\s+/gu, '')
    .replace(
      /(\d{4})[-\/.年](\d{1,2})[-\/.月](\d{1,2})日?/gu,
      (_, year, month, day) => year + '年' + Number(month) + '月' + Number(day) + '日'
    )
    .replace(/(?<!\d)(\d{1,2})月(\d{1,2})日/gu, (_, month, day) => Number(month) + '月' + Number(day) + '日')

export function outdatedAnchors(t, submission) {
  const input = normalizeAnchor([submission.note, submission.body].join(' '))
  return [...new Set(t.requirementRefs.flatMap((r) => r.obsolete ?? []))].filter((anchor) =>
    input.includes(normalizeAnchor(anchor))
  )
}

function link(input) {
  const value = text(input, '成果链接', 2048)
  let url
  try {
    url = new URL(value)
  } catch {
    /* 统一为下面的业务错误 */
  }
  requireThat(
    url?.protocol === 'https:' &&
      /^https:\/\/[^/]/i.test(value) &&
      !/[\s\\]/u.test(value) &&
      !url.username &&
      !url.password &&
      !/(?:token|password|signature|secret|api[_-]?key|access[_-]?key|auth|credential)=/i.test(url.hash) &&
      ![...url.searchParams.keys()].some((k) =>
        /token|password|signature|secret|api[_-]?key|access[_-]?key|credential|^auth$|^sig$/i.test(k)
      ),
    422,
    '请使用不含账号或访问凭据的 HTTPS 分享链接'
  )
  return value
}

function actor(state, user) {
  const current = state.users.find((u) => u.id === user?.id && !u.disabled)
  requireThat(current, 403, '没有项目访问权限')
  return current
}

// 从前置往后继计算有效完成；只在请求内保存投影，不持久化第二份阻塞状态。
export function graph(tasks) {
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const children = new Map(tasks.map((t) => [t.id, []]))
  const inDegree = new Map(tasks.map((t) => [t.id, t.preIds.length]))
  for (const t of tasks) {
    for (const id of t.preIds) {
      requireThat(byId.has(id) && t.id !== id, 422, '前置任务无效或指向任务自身')
      children.get(id).push(t)
    }
  }
  const queue = tasks.filter((t) => !t.preIds.length)
  const views = new Map()
  for (const t of queue) {
    const waiting = t.preIds
      .filter((id) => !views.get(id).effectiveDone)
      .map((id) => {
        const { title, ownerId } = byId.get(id)
        return { id, title, ownerId }
      })
    const blocked = waiting.length > 0
    const effectiveDone =
      t.status === 'done' &&
      !!t.finalId &&
      t.finalId === t.submissions.at(-1)?.id &&
      !t.openQuestion &&
      !t.needsRecheck &&
      !t.change &&
      !blocked
    views.set(t.id, { waiting, blocked, effectiveDone })
    for (const child of children.get(t.id)) {
      inDegree.set(child.id, inDegree.get(child.id) - 1)
      if (!inDegree.get(child.id)) queue.push(child)
    }
  }
  requireThat(views.size === tasks.length, 422, '该关系会形成循环依赖')
  return { views, children }
}

// Approval pins the complete requirement vector, not just the visible card's revision.
export function basis(
  state,
  t,
  projection = graph(state.tasks),
  byId = new Map(state.tasks.map((x) => [x.id, x]))
) {
  const parents = [...t.preIds].sort().map((id) => {
    const p = byId.get(id)
    return [id, p.epoch, p.finalId ?? null, projection.views.get(id).effectiveDone]
  })
  return hash([
    t.projectId,
    t.id,
    t.epoch,
    t.ownerId,
    t.reviewerId,
    t.requirementRefs,
    t.requirements,
    parents,
    state.aclVersion,
  ])
}

export function view(state, user) {
  const me = actor(state, user)
  const projection = graph(state.tasks),
    { views, children } = projection
  const byId = new Map(state.tasks.map((t) => [t.id, t]))
  return state.tasks.map((t) => {
    const item = {
      ...t,
      ...views.get(t.id),
      basisId: basis(state, t, projection, byId),
      successors: children.get(t.id).map((x) => x.id),
      pendingAckIds: t.changes.filter((c) => !c.ackedAt).map((c) => c.eventId),
    }
    delete item.privateNotes
    delete item.privateDraft
    delete item.draftVersion
    if (canExecute(t, me)) {
      item.draftVersion = draftCounter(t)
      if (t.privateDraft?.ownerId === me.id)
        item.myDraft = { ...t.privateDraft, stale: t.privateDraft.basisId !== item.basisId }
    }
    if (!canReadSubmission(t, me)) {
      delete item.question
      delete item.clarifications
      item.submissions = []
      delete item.finalId
      delete item.reopenReason
      delete item.edgeLog
    } else if (t.submissions.length) {
      item.outdatedAnchors = outdatedAnchors(t, t.submissions.at(-1))
    }
    return item
  })
}

function importTask(state, c) {
  const t = c.task
  requireThat(c.revision === 0, 409, '导入新任务的期望版本必须为 0')
  requireThat(t && typeof t === 'object' && !Array.isArray(t), 422, '缺少任务定义')
  const id = text(t.id, '任务编号', 80)
  requireThat(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(id) && (!c.taskId || c.taskId === id), 422, '任务编号无效')
  requireThat(!state.tasks.some((x) => x.id === id), 409, '任务编号已存在')
  const owner = state.users.find((u) => u.id === t.ownerId && u.role === 'member' && !u.disabled)
  const reviewer = state.users.find(
    (u) => u.id === (t.reviewerId ?? 'lead') && u.role === 'reviewer' && !u.disabled
  )
  requireThat(
    owner && reviewer && owner.dept === t.dept && (t.projectId ?? state.projectId) === state.projectId,
    422,
    '请核对项目、部门、执行人及审核人'
  )
  const preIds = t.preIds ?? []
  requireThat(Array.isArray(preIds) && new Set(preIds).size === preIds.length, 422, '前置任务列表无效')
  requireThat(
    Array.isArray(t.requirements) && t.requirements.length && t.requirements.length <= 50,
    422,
    '请提供交付要求'
  )
  const dueAt = text(t.dueAt, '截止时间', 50)
  timestamp(dueAt)
  const traits = t.traits ?? []
  requireThat(Array.isArray(traits) && traits.length <= 8, 422, '场景标签最多 8 项')
  const cleanTraits = traits.map((x) => text(x, '场景', 30))
  requireThat(new Set(cleanTraits).size === cleanTraits.length, 422, '场景标签重复')
  const task = {
    id,
    title: text(t.title, '标题', 120),
    type: text(t.type, '类型', 40),
    ownerId: owner.id,
    dept: owner.dept,
    reviewerId: reviewer.id,
    dueAt,
    requirements: t.requirements.map((x) => text(x, '要求', 500)),
    preIds: [...preIds],
    status: 'assigned',
    revision: 1,
    epoch: 1,
    changes: [],
    change: '',
    needsRecheck: false,
    submissions: [],
  }
  task.projectId = state.projectId
  task.traits = cleanTraits
  task.requirementRefs = task.requirements.map((content, i) => ({
    id: id + '-req-' + (i + 1),
    key: 'requirement.' + (i + 1),
    version: 1,
    content,
    confirmed: true,
    source: '任务指派 · ' + id,
  }))
  graph([...state.tasks, task])
  state.tasks.push(task)
  return task
}

// 持久化所有受影响成果的复查义务。上游恢复只能解除阻塞，不得自动重签下游。
function invalidate(root, children, reason, at, eventId = randomUUID()) {
  const affected = new Set([root])
  for (const t of affected) {
    t.epoch = (t.epoch ?? 1) + 1
    if (t !== root) t.revision++
    if (t.status === 'reviewing' || t.status === 'done') t.needsRecheck = true
    if (reason) {
      t.change = t === root ? reason : `前置「${root.title}」变更：${reason}`
      ;(t.changes ??= []).push({ eventId, sourceTaskId: root.id, reason: t.change, epoch: t.epoch, at })
    }
    for (const child of children.get(t.id)) affected.add(child)
  }
}

const memberActions = ['confirm', 'start', 'submit', 'ack']
const reviewerActions = [
  'approve',
  'return',
  'reaffirm',
  'revise',
  'addEdge',
  'removeEdge',
  'change',
  'reopen',
]

// 调用方在同一事务中重读 state、处理幂等键并持久化；域内不做网络或数据库 I/O。
export function apply(state, user, c) {
  const me = actor(state, user)
  requireThat(c && typeof c === 'object' && Number.isSafeInteger(c.revision), 422, '请提供任务版本')
  requireThat(!c.projectId || c.projectId === state.projectId, 403, '没有项目访问权限')
  const { action } = c
  const denied = '没有此操作的权限'
  if (action === 'import') {
    requireThat(me.role === 'reviewer', 403, denied)
    const task = importTask(state, c)
    return { taskId: task.id, status: task.status, revision: task.revision }
  }
  requireThat(memberActions.includes(action) || reviewerActions.includes(action), 422, '未知任务操作')
  const t = state.tasks.find((item) => item.id === c.taskId)
  requireThat(t, 404, '任务不存在')
  const isReviewer = canReview(t, me)
  requireThat(memberActions.includes(action) ? canExecute(t, me) : isReviewer, 403, denied)
  requireThat(t.revision === c.revision, 409, '任务已更新，请刷新后重试')
  const { views, children } = graph(state.tasks)
  const basisId = basis(state, t, { views })
  requireThat(c.basisId === basisId, 409, '交付依据已更新，请重新核对')
  requireThat(!t.openQuestion || action === 'ack', 409, '要求待澄清，暂不能推进')
  const checkReady = () => {
    requireThat(!views.get(t.id).blocked, 409, '请等待前置任务有效完成')
    requireThat(!t.change, 409, '请先由执行人确认最新变更')
  }
  const at = new Date().toISOString()
  switch (action) {
    case 'confirm':
      requireThat(t.status === 'assigned')
      requireThat(!t.change, 409, '请先知悉变更')
      t.acceptedAt = at
      t.status = 'ready'
      break
    case 'start':
      requireThat(t.status === 'ready')
      checkReady()
      t.startedAt = at
      t.status = 'doing'
      break
    case 'submit': {
      requireThat(t.status === 'doing' && !t.needsRecheck)
      checkReady()
      const submission = {
        id: randomUUID(),
        url: link(c.url),
        note: text(c.note, '成果说明', 5000),
        at,
        epoch: t.epoch,
        version: t.submissions.length + 1,
        reviews: [],
        basisId,
        origin: 'session',
        body: c.body ? text(c.body, '成果正文', 12000) : '',
        coverage: c.body && c.coverage === 'full' ? 'full' : c.body ? 'excerpt' : 'note',
        requirementRefs: structuredClone(t.requirementRefs),
        feedback: structuredClone(c.feedback ?? []),
      }
      submission.contentDigest = hash([submission.url, submission.note, submission.body, submission.coverage])
      t.submissions.push(submission)
      if (t.privateDraft) t.draftVersion = draftCounter(t) + 1
      delete t.privateDraft
      t.status = 'reviewing'
      break
    }
    case 'approve':
    case 'return':
    case 'reaffirm':
    case 'revise': {
      const recheck = action === 'reaffirm' || action === 'revise'
      requireThat(
        recheck
          ? t.needsRecheck && ['reviewing', 'done'].includes(t.status)
          : !t.needsRecheck && t.status === 'reviewing'
      )
      const last = t.submissions.at(-1)
      requireThat(
        last && c.submissionId === last.id && c.submissionVersion === last.version,
        409,
        '请核对最新成果版本'
      )
      if (action === 'approve' || action === 'reaffirm') {
        checkReady()
        requireThat(!outdatedAnchors(t, last).length, 409, '稿件仍包含失效的日期或旧要求，请退回修订')
      }
      const reason = action === 'approve' && !c.reason ? '' : text(c.reason, '审核意见')
      if (action === 'approve')
        requireThat(
          last.requalifiedBasis
            ? last.requalifiedBasis === basisId
            : !last.basisId || last.basisId === basisId,
          409,
          '该稿依据已变化，请先复查'
        )
      if (action === 'reaffirm') {
        last.requalifiedBasis = basisId
        last.verifiedEpoch = t.epoch
      }
      last.reviews.push({
        id: randomUUID(),
        action,
        reason,
        at,
        reviewerId: me.id,
        epoch: t.epoch,
        basisId,
        submissionVersion: last.version,
        requirements: structuredClone(t.requirementRefs),
      })
      t.needsRecheck = false
      if (action === 'approve') {
        t.finalId = last.id
        t.status = 'done'
      } else if (action !== 'reaffirm') {
        t.status = 'doing'
        delete t.finalId
      }
      break
    }
    case 'reopen': {
      requireThat(t.status === 'done' && !t.needsRecheck, 409, '仅可重开有效定版')
      requireThat(
        t.finalId === c.submissionId && t.submissions.at(-1)?.version === c.submissionVersion,
        409,
        '重开前请核对最终稿号'
      )
      const reason = text(c.reason, '重开原因', 500)
      invalidate(t, children, '上游重新制作', at, c.eventId)
      t.status = 'doing'
      t.needsRecheck = false
      t.reopenReason = reason
      delete t.finalId
      break
    }
    case 'change':
      invalidate(t, children, text(c.reason, '变更说明', 500), at, c.eventId)
      break
    case 'ack':
      requireThat(t.change, 409, '当前没有待确认的变更')
      {
        const target = t.changes.find((x) => x.eventId === c.eventId && !x.ackedAt)
        requireThat(target, 409, '变更事件不存在或已经确认')
        target.ackedAt = at
        target.ackedBy = me.id
        t.change = t.changes.filter((x) => !x.ackedAt).at(-1)?.reason ?? ''
      }
      break
    case 'addEdge':
    case 'removeEdge': {
      requireThat(c.preId !== t.id && state.tasks.some((x) => x.id === c.preId), 422, '无效前置任务')
      const add = action === 'addEdge'
      if (!add) text(c.reason, '解除前置的依据', 300)
      if (t.preIds.includes(c.preId) === add) return { taskId: t.id, revision: t.revision, status: t.status }
      const preIds = add ? [...t.preIds, c.preId] : t.preIds.filter((id) => id !== c.preId)
      if (add) graph(state.tasks.map((x) => (x === t ? { ...t, preIds } : x)))
      t.preIds = preIds
      ;(t.edgeLog ??= []).push({ action, preId: c.preId, by: me.id, at, reason: add ? '' : c.reason.trim() })
      // 只修改了指向根的入边，后继集合没有改变。
      invalidate(t, children, null, at)
      state.graphVersion++
      break
    }
  }
  t.revision++
  return { taskId: t.id, revision: t.revision, status: t.status, basisId: basis(state, t) }
}
