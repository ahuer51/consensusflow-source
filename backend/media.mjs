import { randomUUID } from 'node:crypto'
import { requireThat as guard, text } from './domain.mjs'
import { member } from './workflow.mjs'
import { categories, gallery } from '../frontend/media-data.js'

export function saveMedia(store, actor, fields) {
  return store.transaction((s) => {
    member(s, actor)
    s.media ??= []
    const sample = fields.sampleId ? gallery.find((item) => item.id === fields.sampleId) : null
    guard(!fields.sampleId || sample, 404, '没有该参考素材')
    if (sample) {
      const saved = s.media.find((item) => item.sampleId === sample.id)
      if (saved) return saved
    }
    guard(s.media.length < 200, 422, '此项目的素材库已满')
    let info
    if (sample) {
      info = { sampleId: sample.id, title: sample.title, category: sample.category }
    } else {
      const title = text(fields.title, '素材名称', 100)
      guard(categories.some(([id]) => id === fields.category), 422, '请选择素材分类')
      let url
      try { url = new URL(text(fields.url, '素材链接', 2048)) } catch { guard(false, 422, '请填写有效的 HTTPS 链接') }
      guard(url.protocol === 'https:' && !url.username && !url.password, 422, '只接受有效的 HTTPS 链接')
      info = { title, url: url.href, category: fields.category }
    }
    const record = { ...info, id: randomUUID(), addedBy: actor, at: new Date().toISOString() }
    s.media.push(record)
    return record
  })
}
