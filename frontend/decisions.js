import { h } from './board.js'
import { icon as i } from './icons.js'
import { btn, input, select } from './detail.js'

export function decisionSource(s) {
  const tasks = s.tasks.filter((task) =>
    task.reviewerId === s.me.id && task.requirementRefs.some((ref) => ref.confirmed && !ref.upstream))
  if (!tasks.length) return '<p>发布工作流后，就可以从具体任务发起变更。</p>'
  return `<form id="decision-source">${select('哪项任务的原始要求发生变化？','taskId',tasks.map((task)=>[task.id,task.title]))}
    ${btn('继续填写变更','m3Source')}</form>`
}

export function decisionReview(draft) {
  const groups = new Set(draft.items.map((item) => item.ownerId))
  return `<div class="decision-review">
    <dl class="change-diff"><dt>原要求</dt><dd>${h(draft.before)}</dd><dt>新要求</dt><dd>${h(draft.command.next.content)}</dd></dl>
    <div class="decision-counts"><strong>${draft.items.length} 项任务</strong><strong>${groups.size} 位执行人</strong><strong>${draft.items.filter((item)=>item.recheck).length} 项待复查</strong></div>
    <ul class="handoff-list">${draft.items.map((item)=>`<li><strong>${h(item.title)}</strong><small>${h(item.owner)} · ${h(item.action)}</small>
      <small>${h(item.path.join(' → ') || item.reason)}</small></li>`).join('')}</ul>
    <div class="buttons">${btn('放弃草稿','m3Discard','link')}${btn('返回修改','change','outline')}${btn('发布并通知','changeSend')}</div></div>`
}

export function decisionsSection(s) {
  const { history, draft } = s.m3 ?? { history: [] }
  const admin = s.me.role === 'reviewer'
  return `<section class="decisions-section">
    <div class="decisions-head"><div><h2>${admin ? '变更发布与确认' : '发给我的变更'}</h2><p>${admin ? '先核对影响范围，再向相关执行人发布。' : '同一条变更的多项任务可以一起确认。'}</p></div>
    ${admin ? '<button class="primary" data-m3-create>' + i('plus',16) + ' 新建变更</button>' : ''}</div>
    ${draft ? `<div class="decision-draft"><div>${i('edit',18)} <strong>待发布草稿</strong><span>${h(draft.fromTitle)}</span></div><button class="link" data-m3-draft>继续复核 ${i('right',16)}</button></div>` : ''}
    ${history.length ? history.map((record,index)=>`<details class="decision-record" ${index === 0 ? 'open' : ''}>
      <summary><span>${i('change',18)} ${h(record.fromTitle)}</span><small>${record.groups.filter((group)=>group.seen).length}/${record.groups.length} 人已确认</small></summary>
      <div class="decision-record-body">
        <p class="decision-new">${h(record.after)}</p><small>${h(record.source)} · v${record.fromVersion} → v${record.toVersion} · ${h(record.reason)}</small>
        ${admin ? `<div class="decision-people">${record.groups.map((group)=>`<span>${i(group.seen?'check':'clock',15)} ${h(group.name)} ${group.seen?'已确认':'待确认'}</span>`).join('')}</div>` : ''}
        <ul class="handoff-list">${record.items.map((item)=>`<li><button class="link" data-task="${h(item.id)}">${h(item.title)} ${i('right',14)}</button><small>${h(item.action)}${item.reviewPending ? ' · 待复查' : ''}</small></li>`).join('')}</ul>
        ${!admin && record.groups.some((group)=>!group.seen) ? `<button class="primary" data-m3-ack="${h(record.id)}">我已知悉本次变更</button>` : ''}
      </div></details>`).join('') : '<p class="work-empty">暂无已发布的变更。</p>'}
  </section>`
}
