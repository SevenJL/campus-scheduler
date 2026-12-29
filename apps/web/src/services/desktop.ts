import type { SchedulerService } from '@campus/contracts'
import { invoke } from '@tauri-apps/api/core'

export const desktopService: SchedulerService = {
  sample: () => invoke('sample'),
  solve: (school, previous = null, persist = true) =>
    invoke('solve', { school, previous, persist }),
  inspectRules: (school, assignments) => invoke('inspect_rules', { school, assignments }),
  listHistory: () => invoke('list_history'),
  loadPlan: id => invoke('load_plan', { id }),
  restorePlan: (school, assignments) => invoke('restore_plan', { school, assignments }),
}
