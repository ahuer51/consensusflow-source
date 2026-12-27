import { h, role, status, short } from './board.js'
import { icon as icon } from './icons.js'
import { area, input, select, btn } from './detail.js'

export function workspace(state) {
  const demo = state.projectId === 'festival'
  const manager = state.me.role === 'reviewer'
  const inbox = !manager && state.m3?.history.filter((item) => item.groups.some((group) => !group.seen)).length
  const pending = state.tasks.filter((t) => t.mine || (t.ownerId === state.me.id && !t.effectiveDone))
  const sort = (task) => task.needsRecheck || task.pendingAckIds?.length ? 0 : task.status === 'reviewing' ? 1 : task.blocked ? 3 : 2
  pending.sort((a, b) => sort(a) - sort(b) || a.dueAt.localeCompare(b.dueAt))
  const nextTask = pending[0]
  const nextAction = inbox
    ? { label:'确认项目变更', attr:'data-page="change"' }
    : nextTask
      ? { label: manager ? '处理待审核事项' : nextTask.blocked && nextTask.status !== 'assigned' ? '查看阻塞原因' : nextTask.status === 'assigned' ? '打开待接收任务' : '继续当前任务', attr:`data-task="${h(nextTask.id)}"` }
      : null
  const rows = pending.slice(0, 5).map((task) => {
    const stateName = task.pendingAckIds?.length ? '待知悉' : task.needsRecheck ? '待复查' : task.blocked ? '等待前置' : status[task.status]
    const next = task.waiting?.[0]
    const dependency = state.tasks.find((t) => t.id === (next?.id ?? next))
    const caption = dependency ? '等待 ' + dependency.title : role(state, task.ownerId).dept + ' · ' + short(task.dueAt, true)
    return `<button class="work-row" data-task="${h(task.id)}">
      <span class="work-icon">${icon(task.needsRecheck ? 'change' : task.blocked ? 'flow' : 'tasks', 19)}</span>
      <span class="work-label"><strong>${h(task.title)}</strong><small>${h(caption)}</small></span>
      <span class="work-status">${h(stateName)}</span>${icon('right', 17)}
    </button>`
  }).join('')
  return `<div class="overview" data-enter>
    <section class="work-intro"><div class="cover-scene" aria-hidden="true"></div><div class="work-intro-copy"><span class="work-eyebrow">${demo ? '演示工作区' : '项目工作区'}</span>
      <h1>${h(state.brief?.title ?? '校园文化节')}</h1>
      <p>${!state.tasks.length && manager ? '邀请成员后，配置任务和前置关系。' : `${state.tasks.filter((task)=>task.effectiveDone).length} / ${state.tasks.length} 项任务已完成`}</p>
      <div class="hero-actions">
      ${nextAction ? `<button class="primary" ${nextAction.attr}>${nextAction.label} ${icon('right',17)}</button>` : ''}
      ${demo && !state.locked ? `<button class="${nextAction ? 'hero-secondary' : 'primary'}" data-project-new>新建项目</button>` : ''}
      ${manager ? !demo && !state.users.some((u)=>u.role==='member')
        ? '<button class="primary" data-invite>邀请第一位成员</button>'
        : `<button class="${nextAction || demo ? 'hero-secondary' : 'primary'}" ${demo ? 'data-plan' : 'data-workflow'}>${demo ? '从通知下发任务' : '配置工作流'}</button>`
        : !nextAction && !demo ? '<button class="primary" data-page="board">查看项目任务</button>' : ''}
      </div></div></section>
    <div class="desk-spread">
      <section class="desk-ledger">
        <div class="desk-heading"><h2>${manager ? '待审核与复查' : '我的待办'}</h2><button class="link" data-page="mine">查看全部 ${icon('right', 15)}</button></div>
        ${inbox ? `<button class="decision-inbox" data-page="change">${icon('change',19)} <strong>${inbox} 条变更待你确认</strong>${icon('right',16)}</button>` : ''}
        ${rows || '<p class="work-empty">现在没有需要你处理的事项。</p>'}
        ${manager && !demo ? '<button class="desk-invite link" data-invite>邀请成员 ' + icon('right', 15) + '</button>' : ''}
        ${state.brief ? `<details class="brief desk-brief"><summary>查看活动原始通知</summary><p>${h(state.brief.notice)}</p></details>` : ''}
      </section>
      <details class="desk-index explore-index" open>
        <summary>项目记录 ${icon('down',16)}</summary>
        ${[
          ['board','task','项目任务','查看分工和前置关系'],
          ['change','change','变更复查','跟进改期与复查状态'],
          ['media','task','素材库','浏览参考图与项目收藏'],
          ['handoff','handoff','交接记录','查阅决议、成果和经验'],
        ].map(([page,art,label,description]) => `
          <button class="index-entry" data-page="${page}">
            <span class="index-media" aria-hidden="true"><img src="${page === 'media' ? '/media-poster.webp' : '/editorial-' + art + '.webp'}" alt="" width="144" height="84"></span>
            <span><strong>${label}</strong><small>${description}</small></span>${icon('right',17)}
          </button>`).join('')}
      </details>
    </div>
  </div>`
}

export function planForm(state, draft = null) {
  const members = state.users.filter((user) => user.role === 'member').map((u) => [u.id, u.name + ' · ' + u.dept])
  if (!draft) return `<form id="plan">
    ${input('活动名称','title',state.brief?.title ?? '校园文化节','', 'text',60)}
    ${area('活动通知','notice','','粘贴原始通知，或填写这次活动的具体安排。',true,3000,5)}
    ${btn('整理任务草稿','planDraft')}
  </form>`
  return `<form id="plan-review">
    <p>确认两项任务和共同要求。宣传任务将在活动流程审核通过后解锁。</p>
    ${area('共同要求','shared',draft.notice.slice(0,500),'填写需要传达给两项任务的内容',true,500)}
    <fieldset><legend>前置任务</legend>
      ${input('任务名称','first','确认活动流程','', 'text',120)}
      ${select('执行人','firstOwner',members,'org')}
      ${input('截止时间','firstDue','','','datetime-local')}
    </fieldset>
    <fieldset><legend>后续任务</legend>
      ${input('任务名称','second','完成活动宣传推文','', 'text',120)}
      ${select('执行人','secondOwner',members,'press')}
      ${input('截止时间','secondDue','','','datetime-local')}
    </fieldset>
    <div class="buttons">${btn('确认下发两项任务','planSend')}</div>
  </form>`
}

export function handoffHTML(data, state) {
  if (!data) return '<p class="work-empty">正在读取交接记录…</p>'
  const eligible = state.tasks.filter((t) => t.actionable && !t.needsRecheck && !t.openQuestion && !t.change)
  const list = (items, render, empty) => items.length ? `<ul class="handoff-list">${items.map((item) => `<li>${render(item)}</li>`).join('')}</ul>` : `<p class="work-empty">${empty}</p>`
  return `<div class="handoff-grid">
    <section class="work-panel"><h2>当前决议</h2>${list(data.decisions,(r) => `<strong>${h(r.content)}</strong><small>${h(r.source)} · 第 ${r.version} 版</small>`, '暂无更新过的决议。')}</section>
    <section class="work-panel"><h2>已定版成果</h2>${list(data.deliverables,(x) => `<button class="link" data-task="${h(x.id)}">${h(x.title)}</button><small>第 ${x.version} 稿${x.note ? ' · ' + h(x.note) : ''}</small>`, '暂无可查看的定版成果。')}</section>
    <section class="work-panel"><h2>待交接事项</h2>${list(data.pending,(x) => `<button class="link" data-task="${h(x.id)}">${h(x.title)}</button><small>${h(x.reason)}</small>`, '当前任务均已有效完成。')}</section>
    <section class="work-panel"><h2>查阅历史经验</h2>${eligible.length ? `<form id="handoff-form">${select('按任务检索','taskId',eligible.map((t) => [t.id,t.title]),eligible.find((t) => t.id === 'next')?.id)}${btn('查找经验','handoffRecall','outline')}</form><div id="handoff-memory" aria-live="polite"></div>` : '<p class="work-empty">当前没有可检索经验的任务。</p>'}</section>
  </div>`
}

export function projectMenu(state) {
  return `<div class="project-switch-list">${(state.projects || []).map((p) => `<button class="role" data-project-open="${h(p.id)}"><span>${h(p.title)}<small>${h(p.name)}</small></span>${p.id === state.projectId ? icon('check', 18) : icon('right', 18)}</button>`).join('')}
    ${state.publicAccess ? '' : '<button class="role" data-project-demo><span>校园文化节<small>演示项目</small></span></button>'}
    <button class="primary" data-project-new>${icon('plus', 17)} 新建项目</button></div>`
}

export function createProjectForm(publicAccess) {
  return `<form id="create-project">
    ${input('项目名称','title','','例如：校园艺术周','text',60)}
    ${input('你的姓名','name','','作为项目负责人显示','text',40)}
    ${area('项目说明','notice','','写下活动目标和成员都应知道的要求。',true,3000,4)}
    ${publicAccess ? input('创建密钥','adminKey','','由站点管理员提供','password',256) : ''}
    ${btn('创建项目','projectCreate')}
  </form>`
}

export function inviteForm(state) {
  return `<form id="invite-member">
    ${input('成员姓名','name','','例如：林夏','text',40)}
    ${input('部门或小组','dept','','例如：宣传部','text',40)}
    ${btn('生成邀请链接','projectInvite')}
  </form>
  <details class="brief"><summary>项目成员 · ${state.users.length}</summary><ul class="handoff-list">${state.users.map((u) => `<li><strong>${h(u.name)}</strong><small>${h(u.dept)} · ${u.role === 'reviewer' ? '负责人' : '成员'}</small></li>`).join('')}</ul></details>`
}

export function workflowEditor(state, steps) {
  const members = state.users.filter((u) => u.role === 'member').map((u) => [u.id, u.name + ' · ' + u.dept])
  return `<form id="workflow-editor">
    <p class="muted">填写任务、执行人和截止时间。需要其他任务先完成时，为它选择一个前置任务。</p>
    ${steps.map((step, index) => {
      const prefix = 'step-' + index + '-'
      return `<fieldset class="workflow-step"><legend>任务 ${index + 1}</legend>
      ${input('任务名称',prefix+'title',step.title,'例如：确认活动流程','text',120)}
      <div class="pair">${select('执行人',prefix+'owner',members,step.owner)}
      ${input('截止时间',prefix+'due',step.due,'','datetime-local')}</div>
      ${area('交付要求',prefix+'requirement',step.requirement,'写清楚交什么、怎么验收。',true,500,2)}
      ${select('前置任务',prefix+'pre',[['','无前置，可直接开始'], ...steps.slice(0,index).map((t,i)=>[String(i),t.title || '任务 ' + (i+1)])],step.pre)}
      ${steps.length > 1 ? `<button type="button" class="link" data-step-remove="${index}">移除此任务</button>` : ''}
      </fieldset>`
    }).join('')}
    <div class="buttons"><button type="button" class="outline" data-step-add ${steps.length >= 15 ? 'disabled' : ''}>添加任务</button>${btn('发布工作流','workflowSend')}</div>
  </form>`
}

export function welcome(publicAccess, projects, error = '') {
  return `<main id="workspace-main" class="welcome"><div class="welcome-inner">
    <img src="/logo.svg" width="45" height="45" alt="">
    <h1>共识流</h1>
    <p>创建项目，或打开已加入的团队工作区。</p>
    ${error ? `<p class="notice orange" role="alert">${h(error)}</p>` : ''}
    ${projectMenu({ publicAccess, projects })}
  </div></main>`
}

