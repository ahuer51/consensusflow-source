import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { openStore } from './store.mjs'
import { requireThat as guard, text } from './domain.mjs'
import { member, reviewer } from './workflow.mjs'

const tokenPattern = /^[a-f0-9]{64}$/
export const digest = (value) => createHash('sha256').update(value).digest('hex')
export const token = () => randomBytes(32).toString('hex')
export const validToken = (value) => typeof value === 'string' && tokenPattern.test(value)
const projectPattern = /^project-[a-f0-9-]{36}$/

export function projectCatalog(directory, options) {
  const opened = new Map()
  if (directory) mkdirSync(directory, { recursive: true })
  function ids() {
    return directory
      ? readdirSync(directory).filter((name) => name.endsWith('.sqlite') && projectPattern.test(name.slice(0, -7))).map((name) => name.slice(0, -7))
      : [...opened.keys()]
  }
  function get(id, initial) {
    guard(typeof id === 'string' && projectPattern.test(id), 404, '无法打开项目')
    if (!opened.has(id)) {
      guard(initial || ids().includes(id), 404, '无法打开项目')
      const path = directory ? join(directory, id + '.sqlite') : ':memory:'
      opened.set(id, openStore(path, { mode: options.mode, provider: options.provider, initial }))
    }
    return opened.get(id)
  }
  function create(device, fields) {
    guard(ids().length < 100, 429, '项目数量已达此服务上限')
    const id = 'project-' + randomUUID()
    const title = text(fields.title, '项目名称', 60)
    const name = text(fields.name, '负责人姓名', 40)
    const notice = text(fields.notice, '项目说明', 3000)
    get(id, {
      projectId: id, brief: { title, notice }, coordinator: 'coordinator',
      users: [{ id: 'coordinator', name, dept: '项目组', role: 'reviewer' }],
      grants: { [device]: 'coordinator' }, invitations: {},
      tasks: [], memories: [], graphVersion: 1, aclVersion: 1, parents: [],
      events: [], decisions: [], sequence: 0, changes: [], consumed: [], audit: [],
    })
    return id
  }
  function list(device) {
    return ids().flatMap((id) => {
      const s = get(id).read()
      const person = s.users.find((u) => !u.disabled && u.id === s.grants?.[device])
      return person ? [{ id, title: s.brief.title, name: person.name }] : []
    })
  }
  function actor(id, device) {
    const s = get(id).read()
    return member(s, s.grants?.[device]).id
  }
  function invite(id, coordinator, fields) {
    const invitation = token()
    const record = get(id).transaction((s) => {
      reviewer(member(s, coordinator))
      guard(s.users.length < 101, 429, '成员人数已达项目上限')
      const profile = {
        id: 'member-' + randomUUID(), role: 'member',
        name: text(fields.name, '成员姓名', 40), dept: text(fields.dept, '部门', 40),
      }
      s.users.push(profile)
      s.invitations[digest(invitation)] = { actor: profile.id, until: Date.now() + 7 * 86400_000 }
      return profile
    })
    return { ...record, invitation }
  }
  function joinProject(id, device, code) {
    guard(validToken(code), 404, '邀请无效或已使用')
    return get(id).transaction((s) => {
      const record = s.invitations[digest(code)]
      guard(record && record.until > Date.now(), 404, '邀请无效、已过期或已使用')
      guard(!s.grants[device] || s.grants[device] === record.actor, 409, '此浏览器已使用另一身份加入项目，请在独立浏览器中接受邀请')
      s.grants[device] = record.actor
      delete s.invitations[digest(code)]
    })
  }
  return { get, create, list, actor, invite, joinProject, close() { for (const store of opened.values()) store.close() } }
}
