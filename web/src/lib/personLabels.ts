const DEPARTMENT_LABELS: Record<string, string> = {
  Acting: '演员',
  Directing: '导演',
  Writing: '编剧',
  Production: '制片',
  Sound: '音乐/音效',
  Camera: '摄影',
  Editing: '剪辑',
  Art: '美术',
  'Visual Effects': '视觉特效',
  'Costume & Make-Up': '服化道',
  Crew: '幕后',
  Creator: '主创',
};

const JOB_LABELS: Record<string, string> = {
  Director: '导演',
  'Series Director': '剧集导演',
  'Co-Director': '联合导演',
  Creator: '主创',
  Writer: '编剧',
  Screenplay: '编剧',
  Story: '故事',
  Producer: '制片人',
  'Executive Producer': '监制',
  'Director of Photography': '摄影指导',
  'Original Music Composer': '配乐',
  Editor: '剪辑',
};

export function formatDepartment(dept?: string): string {
  if (!dept) return '影人';
  return DEPARTMENT_LABELS[dept] ?? dept;
}

export function formatJob(job: string): string {
  return JOB_LABELS[job] ?? job;
}

export function isDirectorJob(job: string): boolean {
  return job === 'Director' || job === 'Series Director' || job === 'Co-Director' || job === 'Creator';
}
