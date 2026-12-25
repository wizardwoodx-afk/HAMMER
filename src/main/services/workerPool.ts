/**
 * Isolated worker_threads execution helper (audit M4).
 *
 * Offloads CPU-intensive hashing, indexing, and receipt-digest verification
 * off the main Electron UI/IPC event loop.
 */
import { Worker } from 'node:worker_threads'

export interface WorkerTaskResult<T> {
  ok: boolean
  data?: T
  error?: string
}

const WORKER_BOOTSTRAP = `
const { parentPort, workerData } = require('node:worker_threads');
const crypto = require('node:crypto');

try {
  if (workerData.task === 'sha256-batch') {
    const digests = (workerData.items || []).map((item) =>
      crypto.createHash('sha256').update(String(item)).digest('hex')
    );
    parentPort.postMessage({ ok: true, data: digests });
  } else {
    parentPort.postMessage({ ok: false, error: 'Unknown worker task: ' + String(workerData.task) });
  }
} catch (err) {
  parentPort.postMessage({ ok: false, error: err && err.message ? err.message : String(err) });
}
`

export function runOffThreadTask<T>(
  task: string,
  payload: Record<string, unknown>,
  timeoutMs = 10_000
): Promise<WorkerTaskResult<T>> {
  return new Promise((resolve) => {
    const worker = new Worker(WORKER_BOOTSTRAP, {
      eval: true,
      workerData: { task, ...payload }
    })

    const timer = setTimeout(() => {
      void worker.terminate()
      resolve({ ok: false, error: `Worker task "${task}" timed out after ${timeoutMs}ms` })
    }, timeoutMs)

    worker.once('message', (msg: WorkerTaskResult<T>) => {
      clearTimeout(timer)
      resolve(msg)
    })

    worker.once('error', (err) => {
      clearTimeout(timer)
      resolve({ ok: false, error: err instanceof Error ? err.message : String(err) })
    })
  })
}
