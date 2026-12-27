import { decisionSource, decisionReview } from './decisions.js'
import { mediaForm, findMedia } from './media.js'
import { planForm, projectMenu, createProjectForm, inviteForm, workflowEditor, welcome } from './workspace.js'
import { icon as i } from './icons.js'
import { h, role, avatar, short, status, states, modeName, shell, contents, badge } from './board.js'
import {
  btn,
  input,
  area,
  select,
  detail,
  memoryHTML,
  publishForm,
  changeForm,
  assignForm,
} from './detail.js'

const $ = (q) => document.querySelector(q)
const sheet = $('#sheet'),
  popup = $('#popup')
const makeUI = () => ({
  page: 'home',
  view: 'list',
  dept: '',
  q: '',
  filter: '',
  records: [],
  decisions: [],
})
const bus = 'BroadcastChannel' in window ? new BroadcastChannel('consensusflow') : null
let s,
  ui = makeUI(),
  openId,
  source,
  actionTarget,
  selected,
  epoch = 0,
  checkSeq = 0,
  busy = false,
  timer,
  noticeHandle
let lastOp = null
let planDraft = null
let changeDraft = null
let changeTaskId = null
let entry = { publicAccess: false, projects: [] }
let workflowSteps = []
let expiryTimer,
  pendingQuote = null,
  evidenceSerial = null
function forgetCheck() {
  clearTimeout(expiryTimer)
  pendingQuote = null
  selected = null
  evidenceSerial = null
}
function retireCheck(reason) {
  checkSeq++
  forgetCheck()
  if (popup.querySelector('[data-sensitive]') || popup.querySelector('[data-do="decide"]')) dismiss()
  document.querySelectorAll('.feedbackState').forEach((el) => el.remove())
  const target = $('#memory')
  if (target) target.textContent = reason
}
function expireAt(deadline) {
  clearTimeout(expiryTimer)
  if (!deadline) return
  expiryTimer = setTimeout(
    () => retireCheck('引用已到期，请重新核对当前经验。'),
    Math.max(0, deadline - Date.now())
  )
}
const tOf = (id) => s.tasks.find((x) => x.id === id)
const current = () => tOf(openId)
const base = (t) => ({ taskId: t.id, revision: t.revision, basisId: t.basisId, projectId: s.projectId })
const uid = () => crypto.randomUUID()
const getValues = (form) => Object.fromEntries(new FormData(form))

async function api(path, body) {
  const r = await fetch('/api/' + path, {
    headers: { 'Content-Type': 'application/json', 'X-CF-Session': s?.stamp || '' },
    method: body ? 'POST' : 'GET',
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(18000),
  })
  const data = await r.json()
  if (!r.ok) throw Object.assign(new Error(data.error || '请求未完成'), { status: r.status })
  return data
}
function message(txt, error = false) {
  const el = $('#toast')
  ;(popup.open ? popup : sheet.open ? sheet : document.body).append(el)
  el.textContent = txt
  el.className = error ? 'show error' : 'show'
  clearTimeout(noticeHandle)
  noticeHandle = setTimeout(() => {
    el.className = ''
  }, 4200)
}
function clearDetails() {
  epoch++
  checkSeq++
  source = null
  actionTarget = null
  forgetCheck()
  openId = null
  clearTimeout(timer)
  document.body.append($('#toast'))
  popup.close()
  sheet.close()
  sheet.replaceChildren()
  popup.replaceChildren()
}
function erase() {
  clearDetails()
  s = null
  ui = makeUI()
  planDraft = null
  changeDraft = null
  changeTaskId = null
  lastOp = null
  busy = false
  $('#shell').innerHTML = '<div class="loading">正在切换会话…</div>'
}
async function switchProject(path, data) {
  const result = await api(path, data)
  localStorage.setItem('cf-current-project', result.projectId)
  erase()
  bus?.postMessage('role')
  await refresh()
}
function collectSteps() {
  const data = getValues($('#workflow-editor'))
  return workflowSteps.map((_, index) => Object.fromEntries(
    ['title','owner','due','requirement','pre'].map((key) => [key,data['step-' + index + '-' + key] ?? ''])
  ))
}
function showWorkflow() {
  modal('配置工作流', workflowEditor(s, workflowSteps))
}
function emptyStep() {
  return { title: '', owner: '', due: '', requirement: '', pre: '' }
}
function modal(title, html) {
  document.body.append($('#toast'))
  popup.innerHTML = `<div class="popuphead"><h2 id="popup-title">${h(title)}</h2><button data-dismiss class="square" aria-label="关闭弹窗">${i('close', 21)}</button></div><div class="popupbody">${html}</div>`
  if (!popup.open) popup.showModal()
  popup.scrollTop = 0
}
function dismiss() {
  const toast = $('#toast')
  if (toast) document.body.append(toast)
  popup.close()
  popup.replaceChildren()
  pendingQuote = null
}
async function login(id, taskId) {
  erase()
  await api('login', { userId: id })
  bus?.postMessage('role')
  await refresh()
  if (taskId) openTask(taskId)
}
async function refresh(keep = false) {
  const old = epoch
  const data = await api('state')
  if (old !== epoch) return
  if (s && s.stamp !== data.stamp) {
    erase()
    keep = false
  }
  s = data
  if (ui.page === 'handoff') {
    const record = await api('handoff')
    if (old !== epoch || ui.page !== 'handoff') return
    ui.handoff = record
  }
  if (s.me.role !== 'reviewer' && ui.page === 'registry') ui.page = 'board'
  if (s.me.role === 'reviewer') {
    const stamp = s.stamp
    const { records, decisions } = await api('registry')
    if (s?.stamp !== stamp) return
    ui.records = records
    ui.decisions = decisions
  } else {
    ui.records = []
    ui.decisions = []
  }
  render()
  if (keep && openId) openTask(openId)
  if (ui.page === 'registry') watchRegistry()
}
function render() {
  $('#shell').innerHTML = shell(s, ui)
  document.title = `共识流 · ${s.brief?.title ?? '校园文化节'}`
}
function go(page) {
  $('#shell').classList.remove('expanded')
  clearDetails()
  ui = { ...makeUI(), page, records: ui.records, decisions: ui.decisions }
  render()
  if (page === 'registry') watchRegistry()
}
function watchRegistry(round = 0) {
  clearTimeout(timer)
  if (
    ui.page !== 'registry' ||
    round >= 15 ||
    !ui.records.some((r) => ['queued', 'sending', 'processing', 'processed'].includes(r.state))
  )
    return
  const stamp = s.stamp
  timer = setTimeout(async () => {
    try {
      const { records, decisions } = await api('registry')
      if (!s || stamp !== s.stamp || ui.page !== 'registry' || sheet.open) return
      ui.records = records
      ui.decisions = decisions
      $('#content').innerHTML = contents(s, ui)
      watchRegistry(round + 1)
    } catch {
      message('登记状态暂未刷新，请稍后手动刷新。', true)
    }
  }, 2200)
}
function openTask(id, anchor = null) {
  clearDetails()
  const t = tOf(id)
  if (!t) return
  openId = id
  sheet.innerHTML = detail(s, t)
  sheet.showModal()
  sheet.scrollTop = 0
  if (anchor) {
    const row = document.getElementById('sub-' + anchor)
    if (row) {
      row.open = true
      row.scrollIntoView({ block: 'nearest' })
    }
  }
  if (t.actionable) checkDraft().catch(showError)
}
function draft() {
  const form = $('#draft')
  if (form) {
    const x = getValues(form)
    return { note: x.body?.trim() || x.note, coverage: x.body?.trim() ? x.coverage : 'note' }
  }
  const item = current()?.submissions.at(-1)
  return { note: item?.body || item?.note || '', coverage: item?.coverage || 'note' }
}
async function checkDraft() {
  const t = current(),
    target = $('#memory')
  if (!t || !target) return
  const id = ++checkSeq
  forgetCheck()
  target.innerHTML = '<p class="muted">正在核对交稿经验…</p>'
  const data = { ...base(t), ...draft() }
  let output
  try {
    output = await api('check', data)
  } catch (e) {
    if (id === checkSeq && e.status === 409) {
      selected = null
      target.innerHTML = '<p>任务或权限已变化，请刷新后核对。</p>'
      return
    }
    if (id === checkSeq) {
      target.textContent = '暂时无法核对经验，可继续交稿。'
      throw e
    }
    return
  }
  if (id !== checkSeq || !target.isConnected) return
  selected = output.items
  evidenceSerial = output.serial
  expireAt(output.validUntil)
  const editing = !!$('#draft') && t.status === 'doing'
  target.innerHTML = memoryHTML(
    output,
    t.reviewerId === s.me.id,
    editing,
    editing ? [] : t.submissions.at(-1)?.feedback
  )
  if (output.validUntil && output.validUntil <= Date.now()) return retireCheck('参考已过期，请重新核对。')
}
async function previewQuote(ref) {
  const hit = selected?.flatMap((g) => (g.kind === 'advice' ? g.entries : [])).find((e) => e.ref === ref)
  const t = current()
  if (!hit || !t || !$('#draft')) return
  const seq = checkSeq
  const source = draft()
  const request = { ...base(t), ...source, ref, expectedVersion: hit.version }
  const answer = await api('prepare', request)
  if (seq !== checkSeq || current() !== t) return
  if (answer.until <= Date.now()) return retireCheck('此引用已失效。')
  pendingQuote = { request, seq }
  modal(
    '预览补入稿件',
    `<div data-sensitive class="proposalPreview">
    <div class="between"><b>${{ note: '成果说明', excerpt: '局部摘录', full: '完整正文' }[source.coverage]}</b>${badge('待本人确认', 'orange')}</div>
    <p class="prior">${h(source.note || '尚未填写')}</p>
    <div class="addition"><b>拟补入　·　${h(answer.reviewedOn)} 的授权做法</b><p>${h(answer.addition)}</p></div>
    <p class="muted">当时的原因　${h(answer.reason)}</p>
    <p>确认适用后补入草稿，提交前仍可编辑。</p>
    <div class="buttons"><button type="button" class="outline" data-dismiss>取消</button>
    <button type="button" class="primary" data-apply-history>已核实，补入草稿</button></div></div>`
  )
}
async function insertQuote() {
  const pending = pendingQuote
  if (!pending || pending.seq !== checkSeq) return
  // Recheck the ticket again on confirmation. No stale text survives a withdrawal.
  const out = await api('prepare', pending.request)
  if (pending !== pendingQuote || pending.seq !== checkSeq) return
  if (out.until <= Date.now()) return retireCheck('此引用已到期。')
  const form = $('#draft'),
    field = form.elements[out.coverage === 'note' ? 'note' : 'body']
  if (draft().note !== pending.request.note) return retireCheck('稿件有更新，重新核对后再补入。')
  field.value = out.draft
  dismiss()
  const entry = [...document.querySelectorAll('[data-choice]')].find((x) => x.dataset.choice === out.ref)
  for (const control of document.querySelectorAll('[data-choice]'))
    control.value = control === entry ? 'adopt' : ''
  const visible = entry?.closest('.entry')
  if (visible) {
    for (const g of document.querySelectorAll('#memory .group')) {
      if (!g.contains(visible)) g.remove()
    }
    for (const row of document.querySelectorAll('#memory .entry')) if (row !== visible) row.remove()
    visible.querySelector('.applyHistory')?.remove()
    visible.querySelector('.badge')?.remove()
    const label = document.createElement('p')
    label.className = 'adopted'
    label.textContent = '已补入草稿 · 尚未提交'
    visible.querySelector('h4').after(label)
  }
  field.focus()
  field.setSelectionRange(field.value.length, field.value.length)
  field.scrollTop = field.scrollHeight
  message('已补入草稿。')
}
async function command(body, success = '已更新', page = null) {
  if (busy) return
  busy = true
  const serial = epoch
  try {
    const fields = { projectId: s.projectId, ...body }
    const shape = JSON.stringify(fields)
    const op = lastOp?.shape === shape ? lastOp.op : uid()
    lastOp = { shape, op }
    const { result } = await api('command', { ...fields, operationId: op })
    if (serial !== epoch) return
    lastOp = null
    bus?.postMessage('changed')
    dismiss()
    await refresh(!page)
    if (page) go(page)
    message(success)
    return result
  } finally {
    busy = false
  }
}
function act(action, fields = {}, success, page) {
  return command({ ...base(current()), action, ...fields }, success, page)
}
function values(id) {
  const el = $(id)
  if (!el.reportValidity()) return null
  return getValues(el)
}
function roleMenu() {
  if (s.locked) return modal('限定身份', '<p>当前窗口已固定角色。</p>')
  modal(
    '切换成员',
    `<p class="muted">切换成员会开启新会话，请先暂存草稿。</p>
    <div class="roles">${s.users.map((u) => `<button class="role" data-login="${h(u.id)}">${avatar(u)}<span>${h(u.name)}<small>${h(u.dept)} · ${u.role === 'reviewer' ? '指定审核人' : u.id === 'newbie' ? '新成员' : '执行人'}</small></span><span class="spacer"></span>${s.me.id === u.id ? i('check') : i('right')}</button>`).join('')}</div>`
  )
}
function info() {
  const active = {
    live: '审核人确认共享后写入 MemoraX，成员交稿时按职责和场景检索。',
    rehearsal: '共享经验保存在本机项目中。',
    empty: '当前仅使用任务和审核功能。',
    unavailable: '连接恢复后可继续核对共享经验。',
  }[s.mode]
  modal(
    '工作区说明',
    `<p>${badge(modeName[s.mode], s.mode === 'live' ? 'green' : 'grey')}　${active}</p>
    <h3>接收与交稿</h3><p>从「我的待办」接收任务。前置任务完成后即可开工，填写成果链接与说明后提交审核。</p>
    <h3>经验与变更</h3><p>交稿前可查看经验出处、预览补入内容。要求发生变化时，执行人先知悉，审核人复查后重新定版。</p>
    <p class="muted">${s.projectId === 'festival' ? '这是预置角色的演示项目。' : '项目数据随操作保存。通过左上角项目入口切换工作区。'}</p>`
  )
}
function why(title, action, desc, allow = false) {
  modal(
    title,
    `<p>${h(desc)}</p><form id="why">${area('理由', 'reason', '', '请说明判断依据', true, 300)}
    ${allow ? '<label class="consent"><input type="checkbox" name="confirm" required>已知其他版本将在其原发布范围内停用。</label>' : ''}
    ${btn('确认' + title, action)}</form>`
  )
}
function beginChange(taskId, draft = null) {
  const task = tOf(taskId)
  if (!task) return
  changeTaskId = taskId
  const saved = draft ?? s.m3?.draft
  if (saved && saved.command.taskId !== taskId) {
    changeDraft = saved
    changeTaskId = saved.command.taskId
    return modal('继续当前变更草稿', decisionReview(saved))
  }
  return modal('填写变更', changeForm(task, s, saved))
}
async function execute(action) {
  const t = current(),
    last = t?.submissions.at(-1)
  if (action === 'mediaAdd') {
    const data = values('#media-form')
    if (data) await saveAsset(data, true)
    return
  }
  if (action === 'projectCreate') {
    const data = values('#create-project')
    if (!data) return
    busy = true
    try { await switchProject('projects/create', data) }
    finally { busy = false }
    return
  }
  if (action === 'projectInvite') {
    const data = values('#invite-member')
    if (!data) return
    busy = true
    let person
    try { person = await api('projects/invite', data) }
    finally { busy = false }
    const target = new URL(location.origin)
    target.hash = new URLSearchParams({ project: s.projectId, invite: person.invitation }).toString()
    dismiss()
    await refresh()
    return modal('邀请 ' + person.name, `<p>链接可使用一次，七天内有效。将它发给成员，成员就能用自己的身份进入项目。</p>
      ${location.hostname === '127.0.0.1' ? '<p class="notice">当前地址只能在这台电脑打开。可用另一个浏览器测试，或部署后生成对外邀请。</p>' : ''}
      <label class="field">邀请链接<input id="invite-link" readonly value="${h(target.href)}"></label>
      <button class="primary" data-copy-invite>复制邀请链接</button>`)
  }
  if (action === 'workflowSend') {
    if (!$('#workflow-editor').reportValidity()) return
    workflowSteps = collectSteps()
    const ids = workflowSteps.map(() => 'task-' + uid())
    const group = 'flow-' + uid()
    const refs = (id, key, content) => [{ id, key, content, version: 1, source: s.brief.title + ' · 工作流', confirmed: true }]
    for (let index = 0; index < workflowSteps.length; index++) {
      const step = workflowSteps[index]
      if (step.pre !== '' && new Date(workflowSteps[Number(step.pre)].due) > new Date(step.due)) {
        return message('前置任务的截止时间不能晚于其后续任务。', true)
      }
    }
    const tasks = workflowSteps.map((t, index) => ({
      id: ids[index], parentId: group, title: t.title, type: 'item', traits: ['项目交付'],
      ownerId: t.owner, reviewerId: s.me.id, dept: role(s, t.owner).dept,
      dueAt: new Date(t.due).toISOString(), preIds: t.pre === '' ? [] : [ids[Number(t.pre)]],
      requirementRefs: refs(ids[index] + '-goal', 'goal', t.requirement),
    }))
    return command({
      action: 'assign', schemaVersion: 1, assignmentVersion: 1, revision: 0, eventId: uid(),
      parents: [{ id: group, title: s.brief.title, requirementRefs: refs(group + '-brief', 'brief', s.brief.notice.slice(0,500)) }],
      tasks,
    }, '工作流已发布，成员可在待办中接收', 'board')
  }
  if (action === 'planDraft') {
    planDraft = values('#plan')
    if (planDraft) modal('确认任务草稿', planForm(s, planDraft))
    return
  }
  if (action === 'planSend') {
    const x = values('#plan-review')
    if (!x || !planDraft) return
    if (new Date(x.firstDue) > new Date(x.secondDue)) {
      return message('前置任务的截止时间应早于或等于后续任务。', true)
    }
    const group = 'plan-' + uid()
    const prerequisite = group + '-flow'
    const source = planDraft.title + ' · 活动通知'
    const req = (id, key, content) => ({ id, key, content, source, version: 1, confirmed: true })
    const task = (id, type, title, ownerId, due, preIds, requirementRefs) => ({
      id, type, title, ownerId, dueAt: new Date(due).toISOString(), preIds, requirementRefs,
      parentId: group, dept: role(s, ownerId).dept, reviewerId: s.me.id,
      traits: type === 'post' ? ['联办', '招募'] : ['文化节'],
    })
    return command({
      action: 'assign', schemaVersion: 1, assignmentVersion: 1, revision: 0, eventId: uid(),
      brief: planDraft,
      parents: [{ id: group, title: planDraft.title, requirementRefs: [req(group + '-shared', 'brief', x.shared)] }],
      tasks: [
        task(prerequisite, 'flow', x.first, x.firstOwner, x.firstDue, [], [req(prerequisite + '-schedule', 'schedule', '确认活动时间、地点及流程安排')]),
        task(group + '-post', 'post', x.second, x.secondOwner, x.secondDue, [prerequisite], []),
      ],
    }, '两项任务已下发', 'board')
  }
  if (action === 'handoffRecall') {
    const data = values('#handoff-form')
    if (!data) return
    const target = $('#handoff-memory')
    target.textContent = '正在查找适用经验…'
    const stamp = s.stamp
    const info = await api('check', base(tOf(data.taskId)))
    if (s?.stamp !== stamp || !target.isConnected) return
    const items = info.items.flatMap((group) => group.entries)
    target.innerHTML = items.length ? `<ul class="handoff-list">${items.map((entry) =>
      `<li><strong>${h(entry.content)}</strong><small>${h(entry.condition)} · 第 ${entry.version} 版${entry.result === 'hold' ? ' · 须核对现行要求' : ''}</small></li>`
    ).join('')}</ul>` : `<p class="work-empty">${info.state === 'unavailable' ? '记忆服务暂不可用。' : '当前没有可展示的适用经验。'}</p>`
    if (items.length) target.insertAdjacentHTML('beforeend', `<button class="link" data-task="${h(data.taskId)}">在任务中查看经验依据</button>`)
    if (info.validUntil) setTimeout(() => {
      if (target.isConnected) target.textContent = '经验已过有效期，请重新检索。'
    }, Math.max(0, info.validUntil - Date.now()))
    return
  }
  if (action === 'check') return checkDraft()
  if (action === 'question') {
    return modal(
      '向审核人提出疑问',
      `<form id="question">${select(
        '对应要求',
        'requirementId',
        t.requirementRefs.filter((x) => !x.upstream).map((x) => [x.id, x.content])
      )}
    ${area('需要澄清什么', 'question', '', '请明确写出疑问', true, 500)}${btn('提交疑问', 'askNow')}</form>`
    )
  }
  if (action === 'askNow') {
    const x = values('#question')
    if (x) return act('question', x, '已提交疑问')
    return
  }
  if (action === 'draft') {
    const { note, body = '', coverage = 'excerpt' } = getValues($('#draft'))
    const link = $('#draft [name=url]')?.value
    await act(
      'draft',
      { draftVersion: t.draftVersion ?? 0, note, body, coverage },
      '已保存个人草稿，链接未保存'
    )
    if (link && $('#draft [name=url]')) $('#draft [name=url]').value = link
    return
  }
  if (action === 'discardDraft') return modal('丢弃个人草稿', btn('确认丢弃', 'discardNow', 'outline danger'))
  if (action === 'discardNow') return act('discardDraft', { draftVersion: t.myDraft.version }, '草稿已清空')
  if (action === 'submit') {
    const data = values('#draft')
    if (!data) return
    const feedback = [...document.querySelectorAll('select[data-choice]')]
      .filter((x) => x.value)
      .map((x) => ({ ref: x.dataset.choice, version: Number(x.dataset.ver), choice: x.value }))
    return act(
      action,
      { ...data, feedback, draftVersion: t.draftVersion ?? 0 },
      '第 ' + (t.submissions.length + 1) + ' 稿已提交审核'
    )
  }
  if (['approve', 'return', 'reaffirm', 'revise'].includes(action)) {
    const reason = $('#review textarea').value.trim()
    if (action !== 'approve' && !reason) return message('请填写具体审核意见。', true)
    return act(
      action,
      { reason, submissionId: last.id, submissionVersion: last.version },
      {
        approve: '已通过并定版',
        return: '已退回，原稿已保留',
        reaffirm: '已完成复查',
        revise: '已退修，等待重交',
      }[action]
    )
  }
  if (action === 'publish') {
    const form = values('#publish')
    if (!form) return
    const records = ui.records.filter(
      (x) => x.taskId === t.id && x.scope === form.scope && x.key === form.key.toLowerCase()
    )
    const expectedVersion = records.at(-1)?.version || 0
    for (const key of ['validFrom', 'expiresAt']) {
      if (form[key]) form[key] = new Date(form[key]).toISOString()
      else delete form[key]
    }
    return act(
      action,
      {
        ...form,
        traits: [form.trait],
        redacted: true,
        submissionId: source.id,
        reviewId: source.reviews.at(-1).id,
        expectedVersion,
      },
      s.mode === 'empty' ? '共享记忆已关闭' : '已登记，请查看同步状态',
      'registry'
    )
  }
  if (action === 'm3Source') {
    const data = values('#decision-source')
    if (data) return beginChange(data.taskId)
    return
  }
  if (action === 'change') return beginChange(t?.id ?? changeTaskId, changeDraft)
  if (action === 'recheck') {
    const data = values('#change')
    if (!data) return
    if (data.extraTask && !data.extraAction.trim()) return message('请填写补充提醒的建议行动。', true)
    const dateLabel = data.date ? data.date.replace(/^(\d{4})-(\d{2})-(\d{2})T/, '$1年$2月$3日 ') : ''
    busy = true
    try {
      const draft = await api('decisions/draft', {
        taskId: changeTaskId, requirementId:data.requirementId, source:data.source,
        reason:data.reason, outdatedText:data.outdatedText,
        content: dateLabel ? dateLabel + '，' + data.content : data.content,
        draftRevision: s.m3?.draft?.revision ?? 0,
        followups:data.extraTask ? [{ taskId:data.extraTask,action:data.extraAction }] : [],
      })
      s.m3.draft = draft
      changeDraft = draft
      modal('确认发布变更', decisionReview(draft))
    } finally { busy = false }
    return
  }
  if (action === 'm3Discard' && changeDraft) return modal('放弃这份未发布的草稿？', btn('确认放弃','m3DiscardNow','outline'))
  if (action === 'm3DiscardNow' && changeDraft) {
    busy = true
    try {
      await api('decisions/discard', { id:changeDraft.id, revision:changeDraft.revision })
      changeDraft = null
      changeTaskId = null
      dismiss()
      await refresh()
    } finally { busy = false }
    return
  }
  if (action === 'changeSend' && changeDraft) {
    busy = true
    try {
      await api('decisions/publish',{ id:changeDraft.id,revision:changeDraft.revision })
      changeDraft = null
      changeTaskId = null
      dismiss()
      go('change')
      await refresh()
      message('变更已发布，等待相关人员确认')
    } finally { busy = false }
    return
  }
  if (action === 'clarify') {
    const x = t.requirementRefs.find((r) => !r.confirmed)
    return modal(
      '记录澄清结果',
      `<form id="clarify">${area('已确认要求', 'content', x.content, '', true, 500)}
      ${input('要求出处', 'source', x.source)}${btn('保存确认', 'clarifyNow')}</form>`
    )
  }
  if (action === 'clarifyNow') {
    const data = values('#clarify')
    if (!data) return
    return act('clarify', { ...data, requirementId: t.requirementRefs.find((r) => !r.confirmed).id })
  }
  if (action === 'assign') {
    const x = values('#assign')
    if (!x) return
    const id = 'unit-' + uid().slice(0, 8)
    return command(
      {
        action: 'assign',
        schemaVersion: 1,
        assignmentVersion: 1,
        revision: 0,
        eventId: uid(),
        tasks: [
          {
            id,
            title: x.title,
            type: x.type,
            traits: x.type === 'post' ? ['联办', '招募'] : ['文化节'],
            ownerId: x.ownerId,
            reviewerId: s.me.id,
            dept: role(s, x.ownerId).dept,
            dueAt: new Date(x.due).toISOString(),
            preIds: x.preId ? [x.preId] : [],
            requirementRefs: [
              {
                id: id + '-req',
                key: 'goal',
                version: 1,
                content: x.content,
                source: x.source,
                confirmed: true,
              },
            ],
          },
        ],
      },
      '已接收任务，等待执行人确认',
      'board'
    )
  }
  if (action === 'addEdge') {
    actionTarget = getValues($('#edge')).preId
    return modal(
      '添加前置任务',
      `<p>添加「${h(tOf(actionTarget).title)}」后，相关已交稿件必须复查。循环依赖会被拒绝。</p>${btn('确认添加', 'edgeAdd')}`
    )
  }
  if (action === 'edgeAdd' || action === 'edgeRemove') {
    const extra = action === 'edgeRemove' ? values('#why') : {}
    if (!extra) return
    return act(
      action === 'edgeAdd' ? 'addEdge' : 'removeEdge',
      { preId: actionTarget, graphVersion: s.graphVersion, ...extra },
      '已更新依赖'
    )
  }
  if (action === 'reopen')
    return why('重开任务', 'reopenNow', '原稿保留，当前定版失效。受影响的后续任务将收到变更。')
  if (['reopenNow', 'withdraw', 'decide'].includes(action)) {
    const x = values('#why')
    if (!x) return
    if (action === 'reopenNow')
      return act(
        'reopen',
        { reason: x.reason, submissionId: last.id, submissionVersion: last.version },
        '已重新打开'
      )
    if (action === 'decide')
      return act(
        'decide',
        { ...actionTarget, reason: x.reason, confirmRetire: true },
        '已记录裁决，其他版本已停用'
      )
    return command(
      {
        ...base(tOf(actionTarget.taskId)),
        action,
        ref: actionTarget.ref,
        expectedVersion: actionTarget.version,
        reason: x.reason,
      },
      '已在本地撤销',
      'registry'
    )
  }
  if (['confirm', 'start'].includes(action))
    return act(action, {}, action === 'start' ? '已开始执行' : '已接收任务')
}
async function saveAsset(data, showSaved) {
  busy = true
  try {
    await api('media/save', data)
    if (showSaved) {
      dismiss()
      ui.mediaScope = 'saved'
      ui.mediaCategory = ''
    }
    await refresh()
    message('已收藏到项目')
  } finally { busy = false }
}
async function click(el) {
  if (busy) return
  const d = el.dataset,
    has = (k) => Object.hasOwn(d, k)
  if (has('dismiss')) return dismiss()
  if (has('close')) {
    clearDetails()
    if (ui.page === 'registry') watchRegistry()
    return
  }
  if (has('reload')) return location.reload()
  if (has('menu')) {
    const expanded = $('#shell').classList.toggle('expanded')
    $('header [data-menu]')?.setAttribute('aria-expanded', String(expanded))
    return
  }
  if (has('changePane')) {
    ui.changePane = d.changePane
    ui.filter = ''
    ui.q = ''
    ui.dept = ''
    render()
    document.querySelector(`[data-change-pane="${d.changePane}"]`)?.focus()
    return
  }
  if (has('mediaScope')) {
    ui.mediaScope = d.mediaScope
    ui.mediaCategory = ''
    return render()
  }
  if (has('mediaCategory')) {
    ui.mediaCategory = d.mediaCategory
    return render()
  }
  if (has('mediaAdd')) return modal('添加素材链接', mediaForm())
  if (has('mediaSave')) return saveAsset({ sampleId: d.mediaSave }, false)
  if (has('mediaPreview')) {
    const art = findMedia(d.mediaPreview)
    if (art) return modal(h(art.title), `<img class="media-preview" src="${art.image}" alt="${h(art.title)}"><div class="buttons"><a class="outline" href="${art.image}" download>下载素材</a></div>`)
  }
  if (has('roles')) return roleMenu()
  if (has('info')) return info()
  if (has('refresh')) return refresh(true)
  if (has('login')) return login(d.login, openId)
  if (has('page')) {
    go(d.page)
    await refresh()
    $('#workspace-main')?.focus({ preventScroll: true })
    return
  }
  if (has('task')) return openTask(d.task)
  if (has('projectMenu')) return modal('选择项目', projectMenu(s ?? entry))
  if (has('projectNew')) return modal('新建项目', createProjectForm(s?.publicAccess ?? entry.publicAccess))
  if (has('projectOpen')) return switchProject('projects/open', { projectId: d.projectOpen })
  if (has('projectDemo')) {
    localStorage.removeItem('cf-current-project')
    return login('press')
  }
  if (has('copyInvite')) {
    const field = $('#invite-link')
    field.select()
    try { await navigator.clipboard.writeText(field.value); message('邀请链接已复制') }
    catch { message('链接已选中，可手动复制') }
    return
  }
  if (has('invite')) return modal('邀请项目成员', inviteForm(s))
  if (has('workflow')) {
    if (!s.users.some((u) => u.role === 'member')) return modal('先邀请项目成员', inviteForm(s))
    workflowSteps = [emptyStep()]
    return showWorkflow()
  }
  if (has('stepAdd')) {
    workflowSteps = [...collectSteps(), emptyStep()]
    showWorkflow()
    popup.querySelector('fieldset:last-of-type input').focus()
    return
  }
  if (has('stepRemove')) {
    const removed = Number(d.stepRemove)
    workflowSteps = collectSteps().filter((_, index) => index !== removed).map((step) => ({
      ...step,
      pre: step.pre === '' || Number(step.pre) === removed ? '' : String(Number(step.pre) > removed ? Number(step.pre) - 1 : Number(step.pre)),
    }))
    return showWorkflow()
  }
  if (has('m3Create')) {
    if (s.m3?.draft) {
      changeDraft = s.m3.draft
      changeTaskId = changeDraft.command.taskId
      return modal('复核变更', decisionReview(changeDraft))
    }
    return modal('新建变更', decisionSource(s))
  }
  if (has('m3Draft')) {
    changeDraft = s.m3.draft
    changeTaskId = changeDraft.command.taskId
    return modal('复核变更', decisionReview(changeDraft))
  }
  if (has('m3Ack')) {
    busy = true
    try {
      await api('decisions/ack', { id:d.m3Ack })
      await refresh()
      message('已确认我负责的事项')
    } finally { busy = false }
    return
  }
  if (has('plan')) return modal('从活动通知下发任务', planForm(s))
  if (has('assign')) return modal('接收任务', assignForm(s))
  if (has('layout')) {
    ui.view = d.layout
    render()
    return
  }
  if (has('filter')) {
    ui.filter = ui.filter === d.filter ? '' : d.filter
    render()
    return
  }
  if (has('reset')) {
    Object.assign(ui, { filter: '', q: '', dept: '' })
    render()
    return
  }
  if (has('do')) return execute(d.do)
  if (has('ack')) return act('ack', { eventId: d.ack }, '已知悉变更，等待复查')
  if (has('publish')) {
    source = current().submissions.find((x) => x.id === d.publish)
    return modal('提炼可复用经验', publishForm(current(), source, s))
  }
  if (has('unlink')) {
    actionTarget = d.unlink
    return why('移除前置', 'edgeRemove', '移除「' + tOf(d.unlink).title + '」会改变依据，已交稿件需复查。')
  }
  if (has('prepare')) return previewQuote(d.prepare)
  if (has('applyHistory')) return insertQuote()
  if (has('proof')) {
    const v = selected?.flatMap((x) => x.entries).find((x) => x.ref === d.proof)
    if (!v) return
    const n = epoch,
      seq = checkSeq,
      item = await api('evidence', { ...base(current()), ref: d.proof, expectedVersion: v.version })
    if (n !== epoch || seq !== checkSeq) return
    modal(
      '经验依据',
      `<p>${badge(item.sourceType, 'green')}　v${item.version} · ${item.scope === 'project' ? '项目共享' : '部门共享'}</p>
      <h3 data-sensitive>审核人确认的摘录</h3><p class="notice">${h(item.reason)}</p>
      <p>来源审核　${h(item.reviewedOn)}　·　确认共享　${h(item.confirmedOn)}</p>
      <p class="muted">授权引用　${h(item.ref.slice(0, 8))}　·　有效至 ${short(v.expiresAt, true)}</p>
      ${
        item.sourceTaskId
          ? `<button class="outline" data-original="${h(item.sourceTaskId)}" data-sub="${h(item.submissionId)}">查看原审核记录</button>`
          : '<p class="muted">当前权限可查看审核摘录。</p>'
      }`
    )
    return
  }
  if (has('original')) return openTask(d.original, d.sub)
  if (has('choose')) {
    const group = selected.find((g) => g.entries.some((x) => x.ref === d.choose))
    actionTarget = { ref: d.choose, refs: group.entries.map((x) => x.ref) }
    return why('裁决', 'decide', '将保留所选做法，其他冲突经验在其原共享范围内停用。', true)
  }
  if (has('withdraw') || has('retry')) {
    actionTarget = ui.records.find((x) => x.ref === (d.withdraw || d.retry))
    if (d.withdraw) return why('撤销', 'withdraw', '撤销后将停用引用，已交稿件保持原样。')
    return command(
      {
        ...base(tOf(actionTarget.taskId)),
        action: 'retry',
        ref: actionTarget.ref,
        expectedVersion: actionTarget.version,
      },
      '正在核对同步状态',
      'registry'
    )
  }
}
function showError(err) {
  const msg = err.status ? err.message : '本机连接未完成，请确认服务仍在运行后重试。'
  if (!s) {
    if (popup.open) return message(msg, true)
    $('#shell').innerHTML = welcome(entry.publicAccess, entry.projects, msg)
    return
  }
  if (err.status === 401) {
    erase()
    $('#shell').innerHTML =
      `<div class="loading"><p>${h(msg)}</p><button class="primary" data-reload>重新打开</button></div>`
    return
  }
  if ((err.status === 404 || err.status === 409) && popup.querySelector('[data-sensitive]')) {
    retireCheck('此引用不可用，请重新核对。')
    return message(msg, true)
  }
  if (err.status === 409) {
    message(msg + ' · 正在刷新', true)
    dismiss()
    refresh(true).catch(() => {})
  } else message(msg, true)
}
document.addEventListener('click', (e) => {
  const el = e.target.closest('button')
  if (!el || el.disabled) return
  e.preventDefault()
  click(el).catch(showError)
})
document.addEventListener('submit', (e) => e.preventDefault())
document.addEventListener('input', (e) => {
  if (e.target.id === 'search') {
    ui.q = e.target.value
    $('#content').innerHTML = contents(s, ui)
  } else if (e.target.closest('#draft') && $('#memory') && e.target.name !== 'url') {
    checkSeq++
    forgetCheck()
    $('#memory').innerHTML = '<p class="muted">稿件已修改，点击「交稿前核对」更新参考。未自动外发。</p>'
  }
})
document.addEventListener('change', (e) => {
  if (e.target.id === 'dept') {
    ui.dept = e.target.value
    render()
  }
})
sheet.addEventListener('cancel', (e) => {
  e.preventDefault()
  clearDetails()
})
popup.addEventListener('cancel', (e) => {
  e.preventDefault()
  dismiss()
})
for (const el of [popup, sheet])
  el.addEventListener('click', (e) => {
    if (e.target === el) {
      const r = el.getBoundingClientRect()
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) {
        if (el === popup) dismiss()
        else clearDetails()
      }
    }
  })
if (bus)
  bus.onmessage = (e) => {
    if (e.data === 'role') {
      erase()
      refresh().catch(showError)
    } else if (e.data === 'changed' && s) {
      clearDetails()
      refresh()
        .then(() => message('另一个窗口已更新数据，当前内容已刷新。'))
        .catch(showError)
    }
  }
// No background memory retrieval. Only a local revision read while sensitive
// content is visible. Revoke the rendered excerpt; never auto-submit a draft.
let observing = false
async function verifySession() {
  if (document.hidden || observing || busy || !s) return
  observing = true
  const snap = s
  try {
    const v = await api('revision')
    if (s !== snap || busy) return
    if (v.stamp !== s.stamp || v.acl !== s.aclVersion) {
      erase()
      await refresh()
      return
    }
    if (!popup.open && v.serial !== s.serial && (!sheet.open || current()?.status === 'ready' || current()?.status === 'assigned')) {
      await refresh(sheet.open)
      return
    }
    if (v.serial !== (evidenceSerial ?? s.serial) && ($('#memory .entry') || $('.feedbackState'))) {
      retireCheck('数据已更新，旧依据已收起。请重新核对。')
    }
  } catch (e) {
    if (e.status === 401 || e.status === 403) {
      erase()
      showError(e)
    } else if ($('#handoff-memory')) {
      $('#handoff-memory').textContent = '连接暂不可用，请重新检索。'
    } else if ($('#memory .entry')) {
      retireCheck('服务暂不可用，旧依据已收起。')
    }
  } finally {
    observing = false
  }
}
setInterval(verifySession, 3500)
document.addEventListener('visibilitychange', verifySession)
window.addEventListener('pageshow', (e) => {
  if (e.persisted) location.reload()
})
async function boot() {
  entry = await api('bootstrap')
  const invite = new URLSearchParams(location.hash.slice(1))
  if (invite.has('invite')) {
    await switchProject('projects/join', { projectId: invite.get('project'), invitation: invite.get('invite') })
    history.replaceState(null, '', location.pathname)
    return
  }
  if (entry.active) return refresh()
  const last = localStorage.getItem('cf-current-project')
  const selected = entry.projects.find((project) => project.id === last) ?? entry.projects[0]
  if (selected) return switchProject('projects/open', { projectId: selected.id })
  if (entry.publicAccess) $('#shell').innerHTML = welcome(true, [])
  else await login(entry.initialRole)
}
boot().catch(showError)


