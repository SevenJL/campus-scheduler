import type { Project, SchedulerService, School } from '@campus/contracts'

export interface Workspace {
  project: Project
  sample: School
}

// Opening a saved project must not reschedule it. Never save the fallback over
// the user's latest version if the previous snapshot fails validation.
export async function openWorkspace(service: SchedulerService): Promise<Workspace> {
  const [demo, previous] = await Promise.allSettled([service.sample(), service.loadPlan(null)])
  if (demo.status === 'rejected') throw demo.reason
  const sample = demo.value
  if (previous.status === 'rejected') {
    const fallback = await service.solve(sample, null, false)
    const warning = '上次课表未能打开，已临时载入示例。原版本仍保留在本机，可从历史版本选择其他课表。\n' +
      String(previous.reason)
    return { sample, project: { ...fallback, warning } }
  }
  return { sample, project: previous.value ?? await service.solve(sample) }
}
