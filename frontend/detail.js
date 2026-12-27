import { icon as i } from './icons.js'
import { role, h, avatar, code, deptTag, short, statusDot, status, modeName, badge, states } from './board.js'

const nameOf = { approve: '通过定版', return: '退回修改', reaffirm: '复查确认', revise: '复查退修' }
export const btn = (label, cmd, cls = 'primary', disabled = false) =>
  `<button type="button" class="${cls}" data-do="${cmd}" ${disabled ? 'disabled' : ''}>${label}</button>`
export const input = (label, name, value = '', ph = '', type = 'text', max = 300, required = true) =>
  `<label class="field">${label}<input type="${type}" name="${name}" placeholder="${h(ph)}" value="${h(value)}" maxlength="${max}" ${required ? 'required' : ''}></label>`
export const area = (label, name, value = '', ph = '', required = true, max = 2000, n = 3) =>
  `<label class="field">${label}<textarea rows="${n}" name="${name}" placeholder="${h(ph)}" maxlength="${max}" ${required ? 'required' : ''}>${h(value)}</textarea></label>`
export const select = (label, name, choices, current = '') =>
  `<label class="field">${label}<select name="${name}">${choices.map(([key, val]) => `<option value="${h(key)}" ${key === current ? 'selected' : ''}>${h(val)}</option>`).join('')}</select></label>`
export const block = (title, body, cls = '') =>
  `<section class="block ${cls}"><h3>${title}</h3>${body}</section>`
const person = (u) => `<span class="person">${avatar(u)}${h(u.name)}</span>`
const hint = (txt) => `<p class="muted">${txt}</p>`
function edges(s, t, reviewer) {
  const ref = (id) => {
    const o = s.tasks.find((x) => x.id === id)
    return `<div class="edge"><button data-task="${h(id)}">${statusDot(o.status)}<span>${h(o.title)}<small>${h(role(s, o.ownerId).name)} · ${o.effectiveDone ? '有效完成' : o.needsRecheck ? '待复查' : status[o.status]}</small></span>${i('right', 15)}</button>
    ${reviewer && t.preIds.includes(id) ? `<button class="link danger" data-unlink="${h(id)}">移除</button>` : ''}</div>`
  }
  const choices = s.tasks.filter((x) => x.id !== t.id && !t.preIds.includes(x.id))
  return block(
    `前置依赖 ${t.blocked ? badge('正在等待', 'orange') : badge(t.preIds.length ? '已解锁' : '无阻塞', 'green')}`,
    (t.preIds.map(ref).join('') || hint('无需等待其他任务。')) +
      (reviewer && choices.length
        ? `<details><summary>添加前置</summary><form id="edge">${select(
            '前置任务',
            'preId',
            choices.map((x) => [x.id, x.title])
          )}${btn('添加并检查影响', 'addEdge', 'outline')}</form></details>`
        : '') +
      (t.successors.length ? `<h4>等待本任务</h4>${t.successors.map(ref).join('')}` : '')
  )
}
function changes(s, t, mine) {
  if (!t.changes.length) return ''
  return block(
    '变更记录',
    [...t.changes]
      .reverse()
      .map(
        (c) => `<article class="changebox">
    <div class="between">${badge(c.ackedAt ? '已知悉' : '待知悉', c.ackedAt ? 'green' : 'orange')}<small>${short(c.at, true)}</small></div>
    <p>${h(c.reason)}</p>${c.before ? `<p class="muted"><del>${h(c.before.content)}</del></p><p>v${c.after.version}　${h(c.after.content)}</p><small>${h(c.after.source)}</small>` : ''}
    ${mine && !c.ackedAt ? `<button type="button" data-ack="${h(c.eventId)}" class="primary">知悉此条变更</button>` : ''}
    ${c.resolution ? badge(nameOf[c.resolution], 'green') : ''}
    </article>`
      )
      .join('')
  )
}
function actionPanel(s, t, mine, reviewer) {
  const stop = t.blocked || !!t.change || t.needsRecheck
  const waiting = t.openQuestion
    ? '要求待澄清'
    : t.change
      ? '等待执行人知悉变更'
      : t.blocked
        ? '等待前置任务有效完成'
        : t.needsRecheck
          ? '当前成果需重新核对'
          : ''
  if (t.openQuestion) {
    return block(
      '待澄清',
      (t.question ? `<p class="notice">${h(t.question)}</p>` : '') +
        (reviewer
          ? `<p>请先确认交付要求与出处。</p>${btn('记录澄清结果', 'clarify')}`
          : hint('请联系审核人补充要求与出处。'))
    )
  }
  if (mine) {
    if (t.status === 'assigned')
      return block(
        '接收任务',
        hint('确认已阅读本次要求。前置未完成时也可以接收。') +
          btn('确认接收', 'confirm', 'primary', !!t.change) +
          '　' +
          btn('要求有疑问', 'question', 'link')
      )
    if (t.status === 'ready') {
      const prior = t.waiting?.[0]
      const task = s.tasks.find((item) => item.id === (prior?.id ?? prior))
      return block(
        '准备开工',
        hint(waiting || '前置均已完成，可以开始工作。') +
          (task ? `<button class="outline blocker-link" data-task="${h(task.id)}">${i('flow',16)} 查看前置：${h(task.title)} ${i('right',15)}</button>` : '') +
          btn('开始执行', 'start', 'primary', stop)
      )
    }
    if (t.status === 'doing') {
      const last = t.submissions.at(-1),
        reason = last?.reviews.at(-1)?.reason
      return block(
        '提交成果' + badge('第 ' + (t.submissions.length + 1) + ' 稿', 'green'),
        `
        ${reason ? `<p class="notice orange">上次退回意见　${h(reason)}</p>` : ''}
        ${t.myDraft ? hint(t.myDraft.stale ? '原稿依据已变化，请逐条核对后再提交。' : '已载入个人草稿 · ' + short(t.myDraft.at, true)) : ''}
        <form id="draft">${input('成果链接', 'url', last?.url || '', '填写可供审核的 HTTPS 地址', 'url', 2048)}
        ${area('成果说明', 'note', t.myDraft?.note ?? last?.note, '写清交付物、关键内容与修改点', true, 5000)}
        <details ${t.myDraft?.body || last?.body ? 'open' : ''}><summary>补充正文或摘录（可选）</summary>
        ${select(
          '核对范围',
          'coverage',
          [
            ['excerpt', '局部摘录'],
            ['full', '完整正文'],
          ],
          t.myDraft?.coverage ?? last?.coverage
        )}
        ${area('需核对的内容', 'body', t.myDraft?.body ?? last?.body, '粘贴需要核对的文字', false, 12000, 4)}</details>
        ${waiting ? hint(waiting) : ''}<div class="buttons">${btn('暂存草稿', 'draft', 'link')}${btn('交稿前核对', 'check', 'outline')}${btn('提交审核', 'submit', 'primary', stop)}</div>
        </form>`
      )
    }
    return block(
      t.status === 'reviewing' ? '等待审核' : t.effectiveDone ? '已定版' : '当前定版待复查',
      hint(
        waiting ||
          (t.effectiveDone
            ? '审核人已签认该稿，历史版本保留。'
            : '由 ' + h(role(s, t.reviewerId).name) + ' 审核最新版本。')
      )
    )
  }
  if (reviewer && (t.needsRecheck || t.status === 'reviewing')) {
    const re = t.needsRecheck
    return block(
      (re ? '复查成果' : '审核成果') + badge('第 ' + t.submissions.at(-1).version + ' 稿', 'violet'),
      `
       ${waiting ? hint(waiting) : ''}
       ${t.outdatedAnchors?.length ? `<p class="notice orange">稿件仍含旧表述「${h(t.outdatedAnchors.join('、'))}」，请退回修订。</p>` : ''}
       <form id="review">${area('审核意见', 'reason', '', '退回或复查时请写明理由', false)}
       <div class="buttons">${btn(re ? '退修重交' : '退回修改', re ? 'revise' : 'return', 'outline danger')}
       ${btn(re ? '确认仍适用' : '通过定版', re ? 'reaffirm' : 'approve', 'primary', t.blocked || !!t.change || !!t.outdatedAnchors?.length)}</div>
       ${re ? hint(t.status === 'done' ? '确认仍适用将重新签认当前稿。' : '确认仍适用后，仍需单独审批。') : ''}</form>`
    )
  }
  return block(
    '当前进度',
    hint(
      waiting ||
        (t.effectiveDone
          ? '已完成，现行要求下定版有效。'
          : '等待 ' + h(role(s, t.ownerId).name) + ' 继续处理。')
    ) + (reviewer && t.effectiveDone ? btn('重新打开任务', 'reopen', 'outline') : '')
  )
}
function history(s, t, reviewer) {
  if (!t.actionable) return block('成果记录', hint('仅执行人和指定审核人可查看稿件及审核意见。'))
  if (!t.submissions.length) return block('成果记录', hint('还没有提交记录。'))
  return block(
    '成果记录' + badge(t.submissions.length + ' 稿'),
    [...t.submissions]
      .reverse()
      .map(
        (sub, n) => `
    <details class="version" id="sub-${h(sub.id)}" ${!n ? 'open' : ''}><summary>第 ${sub.version} 稿　
      ${t.finalId === sub.id ? badge(t.effectiveDone ? '定版' : '原定版', t.effectiveDone ? 'green' : 'orange') : ''} <small>${short(sub.at, true)}</small></summary>
      <p class="prose">${h(sub.note)}</p>
      ${sub.body ? `<details><summary>${sub.coverage === 'full' ? '完整正文' : '局部摘录'}</summary><p class="prose">${h(sub.body)}</p></details>` : ''}
      ${sub.url ? `<a class="link" href="${h(sub.url)}" target="_blank" rel="noreferrer noopener">${i('new', 14)} 查看成果链接</a>` : ''}
      <small>${sub.origin === 'seed' ? '项目归档' : ({full:'完整正文',excerpt:'局部摘录',note:'成果说明'}[sub.coverage] || '成果说明')}</small>
      ${sub.requirementRefs ? `<details><summary>提交时的要求</summary>${sub.requirementRefs.map((r) => `<p>v${r.version} · ${h(r.content)}</p>`).join('')}</details>` : ''}
      ${sub.feedback?.length ? `<small class="feedbackState">经验反馈　${sub.feedback.map((x) => (x.method === 'quoted' ? '按核验原文补入 · v' + x.version : { adopt: '自主采纳', skip: '不适用', ask: '需核实' }[x.choice])).join('、')}</small>` : ''}
      ${sub.reviews
        .map(
          (
            rv
          ) => `<div class="review"><div class="between"><b>${nameOf[rv.action]}</b><small>${h(role(s, rv.reviewerId).name)} · ${short(rv.at, true)}</small></div>
      ${rv.reason ? `<p class="prose">${h(rv.reason)}</p>` : ''}
      ${
        reviewer &&
        ['return', 'revise'].includes(rv.action) &&
        rv.epoch === t.epoch &&
        t.traits.length &&
        !t.needsRecheck &&
        !t.change &&
        !t.blocked
          ? `<button class="link" data-publish="${h(sub.id)}">${i('sparkle', 15)} 提炼经验</button>`
          : ''
      }</div>`
        )
        .join('')}
    </details>`
      )
      .join('')
  )
}
function taskTrack(t) {
  const active = t.needsRecheck ? 2 : { assigned: 0, ready: 1, doing: 1, reviewing: 2, done: 3 }[t.status]
  const steps = [
    ['inboxOpen','接收任务'],
    ['play',t.blocked ? '等待前置' : '执行任务'],
    ['shield', t.needsRecheck ? '变更复查' : '审核成果'],
    ['check','有效定版'],
  ]
  return `<ol class="task-track" aria-label="任务流程">${steps.map(([icon,label],index) =>
    `<li class="${index < active || t.effectiveDone ? 'passed' : index === active ? 'current' : ''}" ${index === active ? 'aria-current="step"' : ''}>
      <span>${i(index < active || t.effectiveDone ? 'check' : icon,16)}</span><b>${label}</b>
    </li>`
  ).join('')}</ol>`
}
export function detail(s, t) {
  const mine = t.actionable && t.ownerId === s.me.id,
    reviewer = t.actionable && t.reviewerId === s.me.id && s.me.role === 'reviewer'
  return `<div class="sheethead"><span class="id">${code(s, t)}</span>${deptTag(t.dept)}<span class="spacer"></span>
    ${s.projectId === 'festival' ? `<button class="square" data-roles aria-label="切换成员">${i('shuffle')}</button>` : ''}
    <button class="square" aria-label="关闭详情" data-close>${i('close', 22)}</button></div>
    <div class="sheetbody">
      <div class="detailtitle"><h2 id="sheet-title">${h(t.title)}</h2>
        ${statusDot(t.status)}${status[t.status]}${t.needsRecheck ? badge('待复查', 'orange') : ''}</div>
      <div class="facts"><span>执行人 ${person(role(s, t.ownerId))}</span><span>审核人 ${person(role(s, t.reviewerId))}</span><span>${i('calendar',15)} 截止 <b>${short(t.dueAt, true)}</b></span></div>
      ${taskTrack(t)}
      <div class="split task-layout"><div class="task-actions">
      ${changes(s, t, mine)}
      ${actionPanel(s, t, mine, reviewer)}
      ${reviewer ? `<div class="commandbar">${btn(i('change',15) + ' 接收决议变更','change','link')}</div>` : ''}
      ${
        mine && ['assigned', 'ready'].includes(t.status)
          ? `<details class="block"><summary>个人草稿 · 仅自己可见</summary><form id="draft">
        ${area('准备材料', 'note', t.myDraft?.note, '填写准备材料', false, 5000)}
        ${btn('暂存草稿', 'draft', 'outline')} ${t.myDraft ? btn('丢弃草稿', 'discardDraft', 'link danger') : ''}</form></details>`
          : ''
      }
      ${
        t.actionable
          ? block(
              i('sparkle', 17) + ' 交稿经验' + badge(modeName[s.mode], s.mode === 'live' ? 'green' : 'grey'),
              `<div id="memory" aria-live="polite"><p class="muted">正在查找适用经验…</p></div>
        <div class="between">${btn('重新核对', 'check', 'link')}</div>`,
              'memory'
            )
          : ''
      }
      </div><div class="task-context">
      ${block('本次要求', `<ol class="requirements">${t.requirementRefs.map((x) => `<li>${h(x.content)}<small>${h(x.source)}　v${x.version}${x.confirmed ? '' : ' · 待澄清'}</small></li>`).join('')}</ol>`)}
      ${edges(s, t, reviewer)}
      ${history(s, t, reviewer)}
      <div class="identity">${i('shield', 16)}当前身份　${h(s.me.name)} · ${h(s.me.dept)} ${s.projectId === 'festival' ? '<button class="link" data-roles>切换</button>' : ''}</div>
      </div></div></div>`
}
const labels = {
  seen: '已包含核对词',
  notSeen: '正文未见核对词',
  partial: '摘录中未见核对词',
  unknown: '尚无法判断',
  hold: '暂不采纳',
}
export function memoryHTML(data, canDecide, canSubmit, feedback = []) {
  if (!data.items.length)
    return hint(
      {
        empty: '当前任务暂无适用经验。',
        unavailable: '记忆服务暂不可用。',
        hold: '请先处理变更或澄清要求。',
      }[data.state] || '暂无可核验经验。'
    )
  return (
    data.items
      .map((g) => {
        if (g.kind === 'incomplete') return '<p class="notice orange">正在等待来源确认。</p>'
        const conflict = g.kind === 'conflict'
        return `<div class="group">${conflict ? '<p class="notice orange">同一事项有不同说法，等待共同审核人裁决。</p>' : ''}
      ${g.kind === 'current' ? `<p class="notice orange">同事项以本次要求为准　${h(g.current.join('、'))}</p>` : ''}
      ${g.entries
        .map(
          (e) => `<article class="entry">
        <div class="between"><small>${e.origin === 'seed' ? '历史归档' : '本次提炼'} · ${e.scope === 'project' ? '项目' : '部门'} · v${e.version}</small>
        <button class="link" data-proof="${e.ref}">查看依据 ${i('right', 13)}</button></div>
        <h4>${h(e.content)}</h4><p>适用条件　${h(e.condition)}</p>
        ${feedback.some((x) => x.ref === e.ref && x.version === e.version && x.method === 'quoted') ? `<p class="adopted">${i('check', 14)} 本稿已补入这段经验，版本与依据一致</p>` : ''}
        ${badge(labels[e.result], e.result === 'seen' ? 'green' : e.result === 'notSeen' ? 'orange' : 'grey')}
        ${g.kind === 'advice' && canSubmit && e.result !== 'seen' ? `<button type="button" class="outline applyHistory" data-prepare="${h(e.ref)}">预览补入稿件</button>` : ''}
        ${g.kind === 'advice' && canSubmit ? `<label class="response">处理方式 <select data-choice="${e.ref}" data-ver="${e.version}"><option value="">暂不反馈</option><option value="adopt">已采纳</option><option value="skip">不适用</option><option value="ask">请审核人核实</option></select></label>` : ''}
        ${canDecide && conflict && g.canDecide ? `<button class="link" data-choose="${e.ref}">保留此条并裁决</button>` : ''}
      </article>`
        )
        .join('')}</div>`
      })
      .join('')
  )
}

export function publishForm(t, sub, s) {
  const rv = sub.reviews.at(-1)
  return `<div class="notice"><b>退回意见</b><p>${h(rv.reason)}</p></div>
    <p>提炼可复用的做法，隐去个人信息和内部链接。日期请写完整年月日。</p>
    <form id="publish">
    ${area('建议做法', 'content', '', '可复用的解决办法', true, 320)}
    ${input('适用条件', 'condition', '', '说明何时适用', 'text', 120)}
    ${input('可披露的依据', 'rationale', '', '写明采用此做法的原因', 'text', 160)}
    <div class="pair">${input('事项标识', 'key', '', '以英文字母开头，相同事项沿用同一标识', 'text', 40)}${input('核对词（可选）', 'marker', '', '来自建议的短语', 'text', 48, false)}</div>
    <div class="pair">${select('共享范围', 'scope', [
      ['department', t.dept + '内部'],
      ['project', '全项目'],
    ])}
    ${select(
      '适用场景',
      'trait',
      t.traits.map((x) => [x, x])
    )}</div>
    <div class="pair">${input('生效（默认立即）', 'validFrom', '', '', 'datetime-local', 40, false)}${input('到期（默认 30 天）', 'expiresAt', '', '', 'datetime-local', 40, false)}</div>
    <label class="consent"><input type="checkbox" name="redacted" required>已核对来源、脱敏内容和共享范围。同一事项的新版本将替换同范围的旧版。</label>
    <div class="buttons">${btn(s.mode === 'live' ? '确认并投递 MemoraX' : '确认登记', 'publish')}</div></form>`
}
export function changeForm(t, state, draft = null) {
  const command = draft?.command
  const first = draft?.followups?.[0]
  const extraTasks = state.tasks.filter((item) => item.id !== t.id)
  const extracted = command?.next.content.match(/^(\d{4})年(\d{2})月(\d{2})日 (\d{2}:\d{2})，([\s\S]*)$/)
  const date = extracted ? extracted[1]+'-'+extracted[2]+'-'+extracted[3]+'T'+extracted[4] : ''
  const content = extracted ? extracted[5] : command?.next.content ?? '' 
  return `<p>变更将通知受影响的执行人，已交稿件转入复查。</p>
    <form id="change">
    ${select(
      '替换哪条要求',
      'requirementId',
      t.requirementRefs.filter((x) => !x.upstream && x.confirmed).map((x) => [x.id, x.content]), command?.requirementId
    )}
    ${input('新的活动时间（可选）', 'date', date, '', 'datetime-local', 40, false)}
    ${area('新要求', 'content', content, '例如：开幕时间调整，入场安排沿用原流程。', true, 360)}
    ${input('决议出处', 'source', command?.next.source, '填写决议来源')}
    ${input('变更原因', 'reason', command?.reason, '说明变更原因')}
    ${input('需要复查的旧表述（可选）', 'outdatedText', command?.outdatedText, '填写旧稿中需要替换的文字', 'text', 60, false)}
    <details class="decision-extra" ${first ? 'open' : ''}><summary>补充提醒（可选）</summary>
      ${select('同时提醒这项任务','extraTask',[['','无需补充'],...extraTasks.map((item)=>[item.id,item.title])],first?.taskId)}
      ${input('建议行动','extraAction',first?.action,'例如：重新确认场地是否可用','text',300,false)}
    </details>
    ${btn('保存并预览影响', 'recheck')}</form>`
}
export function assignForm(s) {
  return `<p>任务发送后，执行人将在个人待办中确认。</p><form id="assign">
    ${input('任务标题', 'title', '', '填写任务名称', 'text', 120)}
    <div class="pair">${select(
      '执行人',
      'ownerId',
      s.users.filter((u) => u.role === 'member').map((u) => [u.id, u.name + ' · ' + u.dept])
    )}
    ${select('成果类型', 'type', [
      ['post', '联办推文'],
      ['poster', '海报'],
      ['item', '其他'],
    ])}</div>
    ${input('截止时间（本机时区）', 'due', '', '', 'datetime-local')}
    ${area('交付要求', 'content', '', '写明交付内容和验收要求', true, 500)}
    ${input('要求出处', 'source', '', '会议或通知定位', 'text', 120)}
    ${select('前置任务', 'preId', [['', '无需前置'], ...s.tasks.map((t) => [t.id, t.title])])}
    ${btn('接收任务', 'assign')}</form>`
}
