import { h, role } from './board.js'
import { icon as i } from './icons.js'
import { input, select, btn } from './detail.js'
import { categories, gallery } from './media-data.js'

const label = (category) => categories.find(([id]) => id === category)?.[1] ?? '资料'
export const findMedia = (id) => gallery.find((item) => item.id === id)

export function mediaLibrary(s, ui) {
  const saved = new Set((s.media ?? []).map((item) => item.sampleId))
  const items = ui.mediaScope === 'saved'
    ? (s.media ?? []).map((item) => ({ ...findMedia(item.sampleId), ...item }))
    : gallery
  const visible = items.filter((item) => !ui.mediaCategory || ui.mediaCategory === item.category)
  const filters = [['','全部'], ...categories]
  return `<section class="media-library">
    <div class="media-toolbar">
      <div class="media-scopes" aria-label="素材范围">
        <button class="sub ${ui.mediaScope !== 'saved' ? 'selected' : ''}" data-media-scope="gallery" aria-pressed="${ui.mediaScope !== 'saved'}">参考图库 <span>${gallery.length}</span></button>
        <button class="sub ${ui.mediaScope === 'saved' ? 'selected' : ''}" data-media-scope="saved" aria-pressed="${ui.mediaScope === 'saved'}">项目收藏 <span>${s.media?.length ?? 0}</span></button>
      </div>
      <button class="primary" data-media-add>${i('plus',16)} 添加素材链接</button>
    </div>
    <div class="media-filters" aria-label="素材类别">
      ${filters.map(([id,name])=>`<button data-media-category="${id}" aria-pressed="${(ui.mediaCategory ?? '') === id}">${name}</button>`).join('')}
    </div>
    ${visible.length ? `<div class="media-grid">${visible.map((item) => {
      const asset = item.sampleId ?? item.id
      const isSaved = saved.has(asset)
      return `<article class="media-item">
        ${item.image ? `<button data-media-preview="${h(asset)}" class="media-art" aria-label="预览${h(item.title)}"><img src="${item.image}" alt="" loading="lazy"><span>${i('zoom',17)} 预览</span></button>`
        : `<a class="media-art media-file" href="${h(item.url)}" target="_blank" rel="noopener noreferrer" aria-label="打开${h(item.title)}">${i('file',44)}</a>`}
        <div class="media-copy"><small>${h(label(item.category))}${item.addedBy ? ' · ' + h(role(s,item.addedBy).name) : ''}</small>
        <h2>${h(item.title)}</h2>
        ${item.description ? `<p>${h(item.description)}</p>` : ''}
        <div class="media-actions">
        ${item.image ? `<a class="link" href="${item.image}" download>${i('download',16)} 下载</a>` : `<a class="link" href="${h(item.url)}" target="_blank" rel="noopener noreferrer">${i('new',16)} 打开素材</a>`}
        ${ui.mediaScope !== 'saved' ? `<button class="link" data-media-save="${h(asset)}" ${isSaved ? 'disabled' : ''}>${i(isSaved ? 'check' : 'bookmark',16)} ${isSaved ? '已收藏' : '收藏到项目'}</button>` : ''}
        </div></div></article>`
    }).join('')}</div>` : '<p class="work-empty">这一类暂无项目收藏。可以从参考图库收藏，或添加项目资料链接。</p>'}
  </section>`
}

export function mediaForm() {
  return `<form id="media-form">${input('素材名称','title','','例如：活动最终海报','text',100)}
    ${select('分类','category',categories)}
    ${input('HTTPS 链接','url','','粘贴成员可访问的资料链接','url',2048)}
    ${btn('保存到项目','mediaAdd')}</form>`
}
