import { decisionsSection } from './decisions.js'
import { mediaLibrary } from './media.js'
import { workspace, handoffHTML } from './workspace.js'
import { icon as i } from './icons.js'
export const h = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  )
export const status = {
  assigned: '待确认',
  ready: '待开始',
  doing: '进行中',
  reviewing: '待审核',
  done: '已完成',
}
export const modeName = {
  live: 'MemoraX 实接模式',
  rehearsal: '本地记忆',
  empty: '记忆已关闭',
  unavailable: '记忆暂不可用',
}
export const states = {
  queued: '已登记',
  sending: '投递中',
  processing: '平台处理中',
  processed: '等待索引',
  ready: '原文已核验',
  failed: '同步失败',
  withdrawn: '已撤销',
  superseded: '旧版已停用',
  unknown: '回执不明',
  stale: '源已失效',
  future: '尚未生效',
  expired: '已到期',
  empty: '未启用记忆',
}
export const role = (s, id) =>
  s.users.find((u) => u.id === id) ?? { name: '已离项', dept: '已离项', id: 'none' }
export const avatar = (u) => `<span class="avatar a-${h(u.id)}" aria-hidden="true">${h(u.name[0])}</span>`
export const code = (s, t) => 'CF-' + String(s.tasks.findIndex((x) => x.id === t.id) + 1).padStart(2, '0')
export const badge = (txt, cls = '') => `<span class="badge ${cls}">${h(txt)}</span>`
export const short = (ts, full = false) => {
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ts))
  const part = (k) => parts.find((p) => p.type === k).value
  return part('month') + '月' + part('day') + '日' + (full ? ' ' + part('hour') + ':' + part('minute') : '')
}
const departments = { 宣传部: 'violet', 组织部: 'blue', 办公室: 'orange', 主席团: 'green' }
export const deptTag = (name) => badge(name, departments[name] || 'grey')
export const statusDot = (name) =>
  `<span class="bullet ${name}">${name === 'done' ? i('check', 12) : ''}</span>`
const tabs = {
  home: ['home', '工作台'],
  media: ['image', '素材库'],
  handoff: ['archive', '交接记录'],
  board: ['grid', '任务看板'],
  mine: ['tasks', '我的待办'],
  change: ['change', '变更复查'],
  edges: ['flow', '前置依赖'],
  registry: ['book', '经验记录'],
}
const count = (a, f) => a.filter(f).length
const filters = {
  todo: (t) => ['assigned', 'ready'].includes(t.status),
  doing: (t) => t.status === 'doing',
  reviewing: (t) => t.status === 'reviewing',
  done: (t) => t.status === 'done',
  blocked: (t) => t.blocked,
  effective: (t) => t.effectiveDone,
  confirm: (t) => t.status === 'assigned',
  ack: (t) => !!t.change,
  recheck: (t) => t.needsRecheck,
}
export function subset(s, ui) {
  return s.tasks.filter((t) => {
    if (ui.page === 'mine' && !(t.mine || (t.ownerId === s.me.id && !t.effectiveDone))) return false
    if (ui.page === 'change' && !t.changes.length && !t.needsRecheck) return false
    if (ui.page === 'edges' && !t.preIds.length && !t.successors.length) return false
    if (ui.dept && ui.dept !== t.dept) return false
    if (
      ui.q &&
      ![t.title, role(s, t.ownerId).name, t.dept, code(s, t), ...t.requirements]
        .join(' ')
        .toLowerCase()
        .includes(ui.q.trim().toLowerCase())
    )
      return false
    return !ui.filter || filters[ui.filter](t)
  })
}
function stats(source, ui) {
  const total = source.length
  const n = (key) => count(source, filters[key])
  const ratio = total ? Math.round((n('effective') * 100) / total) : 0
  const item = (
    id,
    label
  ) => `<button class="stat ${ui.filter === id ? 'active' : ''}" data-filter="${id}" aria-pressed="${ui.filter === id}">
    <span><b class="sq ${id}"></b>${label}</span><strong>${n(id)}</strong></button>`
  return `<section class="summary" aria-label="进度统计">
    <button class="progress ${ui.filter === 'effective' ? 'active' : ''}" data-filter="effective">
      <svg viewBox="0 0 60 60" aria-hidden="true"><circle cx="30" cy="30" r="25" class="base"/>
      <circle cx="30" cy="30" r="25" stroke-dasharray="${ratio * 1.5708} 158" transform="rotate(-90 30 30)" class="arc"/>
      <text x="30" y="34" text-anchor="middle">${total ? ratio + '%' : '—'}</text></svg>
      <span class="pcopy"><span>有效完成</span><b>${total ? n('effective') + ' <em>/ ' + total + ' 项</em>' : '暂无任务'}</b></span>
    </button>
    ${item('todo', '待做')}${item('doing', '进行中')}${item('reviewing', '待审核')}${item('done', '已完成')}
    <button class="hold ${ui.filter === 'blocked' ? 'active' : ''}" data-filter="blocked">${i('lock', 16)} ${n('blocked')} 项阻塞</button>
  </section>`
}
function tile(s, t) {
  const u = role(s, t.ownerId)
  const cue = t.openQuestion
    ? '要求待澄清'
    : t.needsRecheck
      ? '成果待复查'
      : t.change
        ? '变更待知悉'
        : t.blocked
          ? '等待 ' + t.waiting[0].title + (t.waiting.length > 1 ? ' 等 ' + t.waiting.length + ' 项' : '')
          : ''
  const overdue = !t.effectiveDone && Date.parse(t.dueAt) < Date.now()
  const date = t.effectiveDone ? '已定版' : short(t.dueAt)
  const hasReturn = t.status === 'doing' && t.submissions.at(-1)?.reviews.length
  return `<button class="tile ${t.needsRecheck ? 'invalid' : ''}" data-task="${h(t.id)}" aria-label="${h(t.title)} · ${status[t.status]}">
    <span class="tiletop">${deptTag(t.dept)}<span class="id">${code(s, t)}</span></span>
    <strong class="title">${h(t.title)}</strong>
    ${
      cue
        ? `<span class="cue">${i(t.blocked ? 'lock' : 'alert', 13)}<span>${h(cue)}</span></span>`
        : hasReturn
          ? `<span class="cue">${i('edit', 13)}退回待修改</span>`
          : `<span class="explain">${h(t.requirements[0])}</span>`
    }
    <span class="tilefoot"><span>${avatar(u)}${h(u.name)}</span>
    <span class="due ${t.effectiveDone ? 'approved' : overdue ? 'overdue' : ''}" title="${overdue ? '已逾期 · ' : ''}截止 ${short(t.dueAt, true)}">${i(t.effectiveDone ? 'check' : overdue ? 'alert' : 'calendar', 13)}${date}</span></span>
  </button>`
}
function lanes(s, tasks) {
  return `<div class="lanes">${Object.entries(status)
    .map(([key, label]) => {
      const group = tasks.filter((t) => t.status === key)
      return `<section class="lane lane-${key}"><h2>${statusDot(key)}${label}<span class="total">${group.length}</span></h2>
       <div class="stack">${group.length ? group.map((t) => tile(s, t)).join('') : '<div class="noitem">暂无任务</div>'}</div></section>`
    })
    .join('')}</div>`
}
function rows(s, items, page) {
  const button = (t) =>
    `<button class="tasklink" data-task="${h(t.id)}">${h(t.title)}${i('right', 14)}</button>`
  return `<div class="rows"><table><thead><tr><th>任务</th><th>负责人</th><th>状态</th>
    ${page === 'edges' ? '<th>前置任务</th><th>后续任务</th>' : page === 'change' ? '<th>最近变更</th><th>知悉 / 复核</th>' : '<th>截止时间</th><th>前置依赖</th>'}
    </tr></thead><tbody>${items
      .map((t) => {
        const u = role(s, t.ownerId)
        const links = (ids) => ids.map((id) => button(s.tasks.find((x) => x.id === id))).join('<br>') || '—'
        return `<tr><td>${button(t)}</td><td><span class="person">${avatar(u)}${h(u.name)} ${deptTag(u.dept)}</span></td>
      <td><span class="person">${statusDot(t.status)}${status[t.status]}</span></td>${
        page === 'edges'
          ? `<td>${links(t.preIds)}</td><td>${links(t.successors)}</td>`
          : page === 'change'
            ? `<td>${h(t.changes.at(-1)?.reason || '依赖关系调整')}</td><td>${badge(t.change ? '待知悉' : '已知悉', t.change ? 'orange' : 'green')} ${t.needsRecheck ? '待复查' : t.effectiveDone ? '定版有效' : '无需复查'}</td>`
            : `<td>${short(t.dueAt, true)}</td><td>${t.blocked ? badge('阻塞', 'orange') + ' ' : ''}${links(t.preIds)}${t.needsRecheck ? badge('待复查', 'orange') : ''}</td>`
      }
      </tr>`
      })
      .join('')}</tbody></table></div>`
}
function historyOfDecisions(s, decisions) {
  if (!decisions.length) return ''
  const name = (id) => h(s.tasks.find((t) => t.id === id)?.title || '已归档任务')
  const desc = (source) =>
    `${name(source.taskId)} · ${source.scope === 'department' ? '部门' : '项目'} v${source.version}`
  return `<section class="decisionLog"><div class="between"><h3>裁决记录</h3><small>仅共同审核人可见　·　不提供历史正文</small></div>
    ${[...decisions]
      .reverse()
      .map(
        (
          d
        ) => `<article><p class="muted">${h(s.users.find((u) => u.id === d.by)?.name || '时任审核人')}　·　${h(new Date(d.at + 28800000).toISOString().slice(0, 16).replace('T', ' '))} 北京时间　·　${name(d.taskId)} / ${h(d.key)}</p>
       <p class="ruling"><b>当时保留</b>${desc(d.chosen)}<b>停用</b>${d.retired.map(desc).join('，')}</p>
       <p>${h(d.reason)}</p></article>`
      )
      .join('')}</section>`
}
export function registry(s, records, decisions = []) {
  if (!records.length)
    return empty('还没有已登记的经验', '在已退回的稿件下选择「提炼经验」，确认可共享的内容和范围。')
  return `<div class="rows"><table><thead><tr><th>来源任务</th><th>经验 / 范围</th><th>状态</th><th>版本</th><th>操作</th></tr></thead><tbody>${[
    ...records,
  ]
    .reverse()
    .map(
      (r) => `<tr>
    <td><button class="tasklink" data-task="${h(r.taskId)}">${h(s.tasks.find((x) => x.id === r.taskId)?.title)}${i('right', 14)}</button></td>
    <td>${h(r.key)} · ${r.scope === 'project' ? '项目' : '部门'}<small>${r.origin === 'seed' ? '历史归档' : '项目记录'} · ${modeName[r.provider]}</small></td>
    <td>${badge(states[r.state] || r.state, r.state === 'ready' ? 'green' : r.state === 'withdrawn' ? 'grey' : 'orange')}</td>
    <td>v${r.version}<small>有效至 ${short(r.expiresAt, true)}</small></td><td>${r.retryable && ['queued', 'processing', 'processed', 'unknown'].includes(r.state) ? `<button class="link" data-retry="${r.ref}">复核</button>` : ''}
      ${!['withdrawn', 'superseded'].includes(r.state) ? `<button class="link danger" data-withdraw="${r.ref}">撤销</button>` : '—'}</td></tr>`
    )
    .join('')}</tbody></table></div>${historyOfDecisions(s, decisions)}`
}
function empty(title, desc) {
  return `<div class="empty">${i('inbox', 32)}<h3>${title}</h3><p>${desc}</p></div>`
}
export function contents(s, ui) {
  if (ui.page === 'media') return mediaLibrary(s, ui)
  if (ui.page === 'change') {
    const taskList = ui.changePane === 'tasks'
    return `<div class="change-views" aria-label="变更视图">
      <button class="sub ${taskList ? '' : 'selected'}" aria-pressed="${!taskList}" data-change-pane="decisions">变更通知</button>
      <button class="sub ${taskList ? 'selected' : ''}" aria-pressed="${taskList}" data-change-pane="tasks">任务复查</button>
    </div>` + (taskList ? taskContents(s, ui) : decisionsSection(s))
  }
  return taskContents(s, ui)
}
function taskContents(s, ui) {
  if (ui.page === 'home') return workspace(s)
  if (ui.page === 'handoff') return handoffHTML(ui.handoff, s)
  if (ui.page === 'registry') return registry(s, ui.records, ui.decisions)
  const list = subset(s, ui)
  const total = subset(s, { ...ui, filter: '' })
  const filtered = ui.filter || ui.q || ui.dept
  return `${['board', 'mine'].includes(ui.page) ? stats(total, ui) : ''}
    <div class="toolrow">
      <div class="subtabs">${(ui.page === 'mine'
        ? [
            ['', '全部待办'],
            ['confirm', '待确认'],
            ['reviewing', '待审核'],
            ['ack', '待知悉'],
          ]
        : ui.page === 'change'
          ? [
              ['', '全部变更'],
              ['ack', '待知悉'],
              ['recheck', '待复查'],
            ]
          : [
              ['', ui.page === 'edges' ? '全部依赖' : '全部任务'],
              ['blocked', '仅看阻塞'],
              ['recheck', '待复查'],
            ]
      )
        .map(
          ([key, l]) =>
            `<button class="sub ${ui.filter === key ? 'selected' : ''}" data-filter="${key}">${l}${ui.filter === key ? `<span>${list.length}</span>` : ''}</button>`
        )
        .join('')}</div>
      <div class="toolbuttons">${filtered ? '<button class="link" data-reset>清除筛选</button>' : ''}
        <label class="select">${i('filter', 15)}<select id="dept" aria-label="部门筛选">
        <option value="">全部部门</option>${[...new Set(s.tasks.map((t) => t.dept))].map((name) => `<option ${ui.dept === name ? 'selected' : ''}>${h(name)}</option>`).join('')}</select></label>
      </div>
    </div>
    ${
      !list.length
        ? empty(
            filtered ? '没有匹配的任务' : '当前没有待处理事项',
            filtered ? '可清除筛选，查看其他部门和状态。' : '若有新的指派或变更，会显示在这里。'
          )
        : ui.view === 'list' || ['change', 'edges'].includes(ui.page)
          ? rows(s, list, ui.page)
          : lanes(s, list)
    }`
}
export function shell(s, ui) {
  const me = s.me
  const unconfirmed = me.role === 'member' ? s.m3?.history.filter((item) => item.groups.some((g) => !g.seen)).length : 0
  const counts = {
    mine: count(s.tasks, (t) => t.mine || (t.ownerId === me.id && !t.effectiveDone)),
    change: Math.max(unconfirmed ?? 0, count(s.tasks, (t) => t.needsRecheck || t.change)),
  }
  const nav = (key) => {
    const [ic, l] = tabs[key]
    return `<button class="nav ${ui.page === key ? 'current' : ''}" data-page="${key}" ${ui.page === key ? 'aria-current="page"' : ''}><span class="nav-mark">${i(ic,17)}</span>${l}${counts[key] ? `<span>${counts[key]}</span>` : ''}</button>`
  }
  const sectionArt = { board: 'task', mine: 'task', change: 'change', handoff: 'handoff', registry: 'handoff' }[ui.page]
  return `<aside>
    <div class="brand"><img src="/logo.svg" width="35" height="35" alt=""><div>共识流<small>ConsensusFlow</small></div></div>
    <button class="festival project-button" data-project-menu ${s.locked ? 'disabled' : ''}><strong>${h(s.brief?.title ?? '校园文化节')}</strong><small>${s.projectId === 'festival' ? '演示项目' : '切换项目'} ${i('down', 14)}</small></button>
    <nav><div class="caption">工作台</div>${['home', 'mine', 'board', 'change'].map(nav).join('')}</nav><nav><div class="caption">项目资料</div>${['media','handoff'].map(nav).join('')}${me.role === 'reviewer' ? nav('registry') : ''}</nav>
    <div class="sidebottom">
     <button class="nav" data-info>${i('help')}工作区说明</button>
     <div class="note">${i('shield', 15)}本机工作区</div></div>
    </aside>
    <div class="workspace">
      <header><button data-menu class="square mobile" aria-label="菜单" aria-expanded="false">${i('menu')}</button><span class="crumb">共识流 ${i('right', 14)} <b>${tabs[ui.page][1]}</b></span>
        <div class="spacer"></div><button class="mode" data-info><b class="signal ${s.mode}"></b>${modeName[s.mode]}</button>
        <button class="square" data-refresh title="刷新" aria-label="刷新">${i('change')}</button>
        <button class="user" ${s.projectId === 'festival' ? 'data-roles' : 'data-project-menu'}>${avatar(me)}<span>${h(me.name)}<small>${h(me.dept)} · ${me.role === 'reviewer' ? '审核人' : '执行人'}</small></span>${i('down', 14)}</button></header>
      <main id="workspace-main" tabindex="-1" class="${ui.page === 'home' ? 'homepage' : ''}">
        ${ui.page === 'home' ? '' : `<div class="topline chapter-top">
          <div class="chapter-title">${sectionArt ? `<img src="/editorial-${sectionArt}.webp" alt="" width="126" height="77">` : ''}<h1>${tabs[ui.page][1]}</h1></div>
          <div class="actions">${(!['registry', 'handoff', 'media'].includes(ui.page) && (ui.page !== 'change' || ui.changePane === 'tasks')) ? `<label class="search">${i('search', 17)}<input id="search" aria-label="搜索任务" type="search" placeholder="搜索任务或负责人" value="${h(ui.q)}"></label>` : ''}
          ${['board', 'mine'].includes(ui.page) ? `<div class="toggle"><button class="${ui.view === 'board' ? 'on' : ''}" data-layout="board">${i('grid', 15)}看板</button><button class="${ui.view === 'list' ? 'on' : ''}" data-layout="list">${i('list', 15)}清单</button></div>` : ''}
          ${me.role === 'reviewer' && ui.page === 'board' ? `<button class="primary" ${s.projectId === 'festival' ? 'data-assign' : 'data-workflow'}>${i('plus', 16)}${s.projectId === 'festival' ? '接收任务' : '配置工作流'}</button>` : ''}</div>
        </div>`}
        <div id="content">${contents(s, ui)}</div>
        ${['home', 'handoff', 'media', 'change'].includes(ui.page) ? '' : `<footer>${i('info', 14)}${ui.page === 'registry' ? '可按来源查看共享范围、有效期和裁决记录。' : ui.page === 'edges' ? '全部前置均有效完成后才可开工。点击任务标题可查看阻塞原因。' : '点击任务查看要求、前置依赖与审核记录。'}</footer>`}
      </main>
    </div><button class="scrim" aria-label="关闭导航" data-menu></button>`
}
