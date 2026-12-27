import { dispatch, reviewer } from './workflow.mjs'

export function previewChange(state, user, command) {
  reviewer(user)
  const result = dispatch(structuredClone(state), user, command)
  return result.affected.map((entry) => {
    const task = state.tasks.find((item) => item.id === entry.taskId)
    return {
      id: entry.taskId,
      title: task.title,
      reason: task.id === command.taskId ? '直接修改了本任务要求' : '引用了发生变更的前置要求',
      owner: state.users.find((member) => member.id === task.ownerId)?.name,
      recheck: entry.needsRecheck,
    }
  })
}

export function handoff(state, graph, projectSubmission) {
  const tasks = graph.tasks
  const decisions = new Map()
  for (const task of tasks) {
    for (const ref of task.requirementRefs ?? []) {
      if (ref.version <= 1 || !ref.confirmed) continue
      const key = ref.upstream ? ref.upstream.taskId + ':' + ref.upstream.requirementId : task.id + ':' + ref.id
      const existing = decisions.get(key)
      if (!existing || !ref.upstream) decisions.set(key, ref)
    }
  }
  return {
    title: state.brief?.title ?? '校园文化节',
    decisions: [...decisions.values()],
    deliverables: tasks.flatMap((task) => {
      if (!task.effectiveDone || !task.actionable) return []
      const final = task.submissions.find((sub) => sub.id === task.finalId)
      if (!final) return []
      const visible = projectSubmission(task, final)
      return [{ id: task.id, title: task.title, version: visible.version, url: visible.url, note: visible.note }]
    }),
    pending: tasks.filter((task) => !task.effectiveDone).map((task) => ({
      id: task.id,
      title: task.title,
      reason: task.needsRecheck ? '待复查' : task.blocked ? '等待前置任务' : task.status === 'reviewing' ? '待审核' : '待完成',
    })),
  }
}
