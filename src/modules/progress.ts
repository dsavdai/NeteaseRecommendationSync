import path from 'node:path'

export function recordProgress(type: string, data: Record<string, unknown>) {
  if (!process.env.NRS_MONITOR_RUN_ID) return
  try {
    const { record } = require(path.resolve('scripts/monitor-state.cjs'))
    record(type, data)
  } catch {
    process.stderr.write('Progress recording unavailable.\n')
  }
}

export async function runProgressTask(
  mode: 'daily' | 'radar',
  task: () => Promise<void | boolean>,
) {
  recordProgress('task-start', { mode })
  try {
    const result = await task()
    recordProgress('task-finish', {
      mode,
      status: result === false ? 'skipped' : 'completed',
    })
    return result
  } catch (error) {
    recordProgress('task-finish', { mode, status: 'failed' })
    throw error
  }
}
