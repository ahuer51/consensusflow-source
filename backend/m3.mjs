import { randomUUID } from 'node:crypto'
import { requireThat as guard, text, canExecute } from './domain.mjs'
import { board, dispatch, fingerprint, member, reviewer, taskAccess } from './workflow.mjs'
import { previewChange } from './integration.mjs'

// Adapted from M3's impact-path analysis. One shortest path per task keeps
// the review bounded even when a project has many converging branches.
function impactPaths(tasks, root) {
  const children = new Map(tasks.map((task) => [task.id, []]))
  for (const task of tasks) for (const prior of task.preIds) children.get(prior).push(task.id)
  const paths = new Map([[root, [root]]])
  const queue = [root]
  for (let index = 0; index < queue.length; index++) {
    const id = queue[index]
    for (const child of children.get(id)) {
      if (paths.has(child)) continue
      paths.set(child, [...paths.get(id), child])
      queue.push(child)
    }
  }
  return paths
}

function analyze(s, u, command, followups) {
  const mandatory = previewChange(s, u, command)
  const byId = new Map(s.tasks.map((task) => [task.id, task]))
  const paths = impactPaths(s.tasks, command.taskId)
  const items = mandatory.map((item) => ({
    ...item, ownerId: byId.get(item.id).ownerId,
    path: (paths.get(item.id) ?? []).map((id) => byId.get(id).title),
    action: item.recheck ? '对照新要求复查原稿' : '根据新要求调整任务安排',
  }))
  const mandatoryIds = new Set(items.map((item) => item.id))
  for (const extra of followups) {
    const task = byId.get(extra.taskId)
    guard(task && !mandatoryIds.has(task.id), 422, '补充提醒需要选择一项未自动命中的任务')
    guard(!items.some((item) => item.id === task.id), 422, '补充任务重复')
    items.push({
      id: task.id, title: task.title, ownerId: task.ownerId, owner: member(s, task.ownerId).name,
      path: [], reason: '负责人补充提醒', action: extra.action, recheck: false, manual: true,
    })
  }
  return {
    items,
    basis: fingerprint(items.map((item) => {
      const task = byId.get(item.id)
      return [item.id, task.revision, task.epoch, task.ownerId, item.path, item.manual]
    })),
  }
}

export function saveChangeDraft(store, actor, fields) {
  return store.transaction((s) => {
    const u = member(s, actor)
    reviewer(u)
    const oldDraft = s.m3Draft
    guard((fields.draftRevision ?? 0) === (oldDraft?.revision ?? 0), 409, '已有更新的草稿，请刷新后继续')
    const t = taskAccess(s, u, fields.taskId, true)
    const old = t.requirementRefs.find((ref) => !ref.upstream && ref.id === fields.requirementId)
    guard(old, 422, '请选择本任务中的原始要求')
    const { basisId, revision } = board(s, u).tasks.find((row) => row.id === t.id)
    const command = {
      projectId: s.projectId, taskId: t.id, revision, basisId, action: 'recheck',
      eventId: oldDraft?.id ?? randomUUID(), schemaVersion: 1, graphVersion: s.graphVersion,
      epoch: t.epoch, sequence: s.changes.length + 1, requirementId: old.id,
      fromVersion: old.version, toVersion: old.version + 1,
      next: {
        content: text(fields.content,'新要求',500),
        source: text(fields.source,'决议出处',120), confirmed: true,
      },
      reason: text(fields.reason,'变更原因',300),
      outdatedText: fields.outdatedText ? text(fields.outdatedText,'旧表述',60) : '',
    }
    const entries = fields.followups ?? []
    guard(Array.isArray(entries) && entries.length <= 15, 422, '最多添加 15 项补充提醒')
    const followups = entries.map((row) => ({
      taskId: text(row?.taskId,'补充任务',80),
      action: text(row?.action,'建议行动',300),
    }))
    const impact = analyze(s,u,command,followups)
    s.m3Draft = {
      id: command.eventId, revision: (oldDraft?.revision ?? 0) + 1, command,
      before: old.content, fromTitle: t.title, followups, ...impact,
    }
    return s.m3Draft
  })
}

export function publishChangeDraft(store, actor, fields) {
  return store.transaction((s) => {
    const u = member(s, actor)
    reviewer(u)
    s.m3History ??= []
    const replay = s.m3History.find((c) => c.id === fields.id && c.revision === fields.revision)
    if (replay) return replay.id
    const draft = s.m3Draft
    guard(draft && draft.id === fields.id && draft.revision === fields.revision,409,'草稿已变化，请重新预览')
    const { basis } = analyze(s,u,draft.command,draft.followups)
    guard(basis === draft.basis, 409, '任务或影响范围已变化，请重新分析')
    dispatch(s,u,draft.command)
    const record = {
      id: draft.id, revision: draft.revision, publishedAt:new Date().toISOString(), publishedBy:actor,
      fromTitle:draft.fromTitle, before:draft.before, after:draft.command.next.content,
      source:draft.command.next.source, reason:draft.command.reason, items:draft.items, receipts:{},
      fromVersion:draft.command.fromVersion, toVersion:draft.command.toVersion,
    }
    s.m3History.push(record)
    s.audit.push({actor, action:'publishChange',taskId:draft.command.taskId,operationId:draft.id,at:record.publishedAt})
    delete s.m3Draft
    return record.id
  })
}

export function acknowledgeChange(store, actor, id) {
  return store.transaction((s) => {
    const u = member(s, actor)
    const record = s.m3History?.find((row) => row.id === id)
    const own = record?.items.filter((item) => item.ownerId === actor)
    guard(own?.length, 404, '没有需要你确认的这一变更')
    if (record.receipts[actor]) return true
    for (const item of own) {
      if (item.manual) continue
      const task = s.tasks.find((row) => row.id === item.id)
      guard(canExecute(task,u),409,'任务已经调整，请刷新后确认')
      if (!task.changes.some((c) => c.eventId === id && !c.ackedAt)) continue
      const { revision,basisId } = board(s,u).tasks.find((row) => row.id === item.id)
      dispatch(s,u,{ action:'ack',taskId:item.id,revision,basisId,eventId:id })
    }
    record.receipts[actor] = new Date().toISOString()
    s.audit.push({actor,action:'acknowledgeChange',operationId:id,at:record.receipts[actor]})
    return true
  })
}

export function changesView(s,u) {
  const admin = u.role === 'reviewer'
  const history = (s.m3History ?? []).slice(-100).reverse().flatMap((record) => {
    const items = admin ? record.items : record.items.filter((item) => item.ownerId === u.id)
    if (!items.length) return []
    const currentItems = items.map((item) => {
      const task = s.tasks.find((row) => row.id === item.id)
      const change = task?.changes.find((row) => row.eventId === record.id)
      return {
        ...item,
        seen: !!(record.receipts[item.ownerId] || change?.ackedAt),
        reviewPending: !!(item.recheck && (task?.needsRecheck || task?.status !== 'done')),
      }
    })
    const groups = [...new Set(currentItems.map((item) => item.ownerId))].map((ownerId) => ({
      id: ownerId, name: currentItems.find((item) => item.ownerId === ownerId).owner,
      seen: currentItems.filter((item) => item.ownerId === ownerId).every((item) => item.seen),
    }))
    const { receipts, ...details } = record
    return [{ ...details, items: currentItems, groups }]
  })
  return { draft: admin ? s.m3Draft ?? null : null, history }
}

export function discardChangeDraft(store, actor, fields) {
  return store.transaction((s) => {
    reviewer(member(s,actor))
    guard(s.m3Draft?.id === fields.id && s.m3Draft?.revision === fields.revision,409,'草稿已变化，请刷新')
    delete s.m3Draft
    return true
  })
}
