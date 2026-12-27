// 校园文化节项目。历史任务与共享经验分开登记。
export function seed() {
  const users = [
    { id: 'org', name: '陈默', dept: '组织部', role: 'member' },
    { id: 'press', name: '林夏', dept: '宣传部', role: 'member' },
    { id: 'newbie', name: '许初', dept: '宣传部', role: 'member' },
    { id: 'lead', name: '顾言', dept: '主席团', role: 'reviewer' },
    { id: 'other', name: '周然', dept: '办公室', role: 'member' },
  ]
  const at = (day, time) => `2026-12-${day}T${time}:00+08:00`
  function task(id, title, type, ownerId, dueAt, requirements, status, extra = {}) {
    return {
      id,
      title,
      type,
      ownerId,
      reviewerId: 'lead',
      dept: users.find((u) => u.id === ownerId).dept,
      dueAt,
      requirements,
      status,
      revision: 1,
      epoch: 1,
      preIds: [],
      needsRecheck: false,
      change: '',
      changes: [],
      submissions: [],
      ...extra,
    }
  }
  const draft = (id, version, note, time, reviews = []) => ({
    id: `${id}-v${version}`,
    url: '',
    note,
    version,
    epoch: 1,
    at: time,
    reviews,
  })
  const review = (action, reason, time) => ({ action, reason, at: time, reviewerId: 'lead', epoch: 1 })
  const tasks = [
    task(
      'flow',
      '确认活动流程',
      'flow',
      'org',
      at(24, '16:00'),
      ['确认开幕时间与场地', '明确彩排、入场和散场安排'],
      'reviewing',
      {
        submissions: [
          draft(
            'flow',
            1,
            '12 月 26 日周六，大学生活动中心。13:00 彩排，14:30 入场，15:00 开幕，17:00 分区散场。',
            at(23, '17:30')
          ),
        ],
      }
    ),
    task(
      'post',
      '提交活动推文',
      'post',
      'press',
      at(25, '18:00'),
      ['面向全校发布校园文化节招募推文', '按最终流程写明活动时间、地点', '发布前须经学院审核'],
      'assigned',
      { preIds: ['flow'] }
    ),
    task(
      'next',
      '撰写联办预告',
      'post',
      'newbie',
      at(25, '20:00'),
      ['为校园文化节联办展区准备预告推文', '说明活动亮点与参与对象'],
      'doing'
    ),
    task(
      'poster',
      '定稿主视觉海报',
      'poster',
      'press',
      at(23, '18:00'),
      ['包含校园文化节主题、时间及场地', '适配校园电子屏'],
      'done',
      {
        finalId: 'poster-v2',
        submissions: [
          draft('poster', 1, '电子屏横版主视觉《光影校园》，12 月 26 日 15:00。', at(22, '14:00'), [
            review(
              'return',
              '请补充活动场地，并注明从哪个入口入场，方便第一次来参加活动的同学。',
              at(22, '15:00')
            ),
          ]),
          draft(
            'poster',
            2,
            '电子屏横版《光影校园》，12 月 26 日周六 15:00，大学生活动中心，南门入场。',
            at(23, '10:00'),
            [review('approve', '时间、地点及入场信息齐全。', at(23, '11:00'))]
          ),
        ],
      }
    ),
    task(
      'venue',
      '核对场地物资',
      'venue',
      'other',
      at(25, '12:00'),
      ['核对签到桌、引导牌和备用电源数量', '标明物资领取点'],
      'ready'
    ),
    task(
      'history',
      '联办展区首期推文归档',
      'post',
      'press',
      at(17, '18:00'),
      ['完成首期预热推文与联办资料归档'],
      'done',
      {
        finalId: 'history-v2',
        submissions: [
          draft('history', 1, '文化节联办展区首期预热推文，已获联办方确认。', at(17, '10:00'), [
            review(
              'return',
              '校内表单需登录，校外伙伴无法填写。联办展区可在南门服务台登记，回执标记 CF-1217，或提供经确认的等效入口。',
              at(17, '10:30')
            ),
          ]),
          draft(
            'history',
            2,
            '文化节联办展区首期预热推文，已获联办方确认。校外伙伴可在南门服务台登记。回执标记：CF-1217',
            at(17, '14:00'),
            [review('approve', '回执标记已补齐，可归档。', at(17, '15:00'))]
          ),
        ],
      }
    ),
  ]
  for (const t of tasks) {
    t.projectId = 'festival'
    t.traits =
      t.type === 'post'
        ? ['联办', '招募']
        : [{ venue: '物资', flow: '流程', poster: '主视觉' }[t.type] || '文化节']
    t.requirementRefs = t.requirements.map((content, i) => ({
      id: t.id + '-req-' + (i + 1),
      key: 'requirement.' + (i + 1),
      version: 1,
      content,
      source: '文化节筹备会纪要 · 第 ' + (tasks.indexOf(t) + 1) + ' 项',
      confirmed: true,
    }))
    for (const s of t.submissions) {
      s.coverage = 'note'
      s.origin = 'seed'
      for (const [i, r] of s.reviews.entries()) r.id = s.id + '-review-' + (i + 1)
    }
  }
  return {
    projectId: 'festival',
    users,
    tasks,
    memories: [],
    graphVersion: 1,
    aclVersion: 1,
    parents: [],
    events: [],
    decisions: [],
    sequence: 0,
    changes: [],
    consumed: [],
    audit: [],
  }
}
