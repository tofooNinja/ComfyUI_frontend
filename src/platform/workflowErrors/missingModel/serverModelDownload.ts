import type { ComfyDownloadProgress } from '@comfyorg/comfyui-desktop-bridge-types'

import { api } from '@/scripts/api'

/**
 * Fork: the ComfyUI server downloads models into its own models directory
 * (`POST /models/download`, announced by the `server_model_download` feature
 * flag). It reports progress in the format of the Desktop 2 bridge, so the
 * missing model UI treats the server like any other download host.
 */
export interface ServerDownloadTask {
  task_id: string
  status: 'created' | 'running' | 'completed' | 'failed'
  url: string
  folder: string
  filename: string
  downloaded: number
  total: number | null
  progress: number
  error: string | null
}

type ProgressListener = (progress: ComfyDownloadProgress) => void

const POLL_MS = 1000
const STATUS = {
  created: 'pending',
  running: 'downloading',
  completed: 'completed',
  failed: 'error'
} as const satisfies Record<
  ServerDownloadTask['status'],
  ComfyDownloadProgress['status']
>

const listeners = new Set<ProgressListener>()

export function serverDownloadsModels(): boolean {
  return api.getServerFeature<boolean>('server_model_download', false)
}

function toProgress(task: ServerDownloadTask): ComfyDownloadProgress {
  return {
    id: task.task_id,
    url: task.url,
    filename: task.filename,
    directory: task.folder,
    status: STATUS[task.status],
    progress: task.progress,
    receivedBytes: task.downloaded,
    totalBytes: task.total ?? undefined
  }
}

function isRunning(task: ServerDownloadTask): boolean {
  return task.status === 'created' || task.status === 'running'
}

function report(task: ServerDownloadTask) {
  for (const listener of listeners) listener(toProgress(task))
}

async function follow(task: ServerDownloadTask): Promise<ServerDownloadTask> {
  let current = task
  report(current)
  while (isRunning(current)) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
    try {
      const response = await api.fetchApi(
        `/models/download/${encodeURIComponent(current.task_id)}`
      )
      if (response.status === 404) {
        // The server restarted and forgot the task: the download is gone.
        current = { ...current, status: 'failed', error: 'unknown task' }
      } else if (response.ok) {
        current = await response.json()
      } else {
        continue
      }
    } catch {
      continue
    }
    report(current)
  }
  return current
}

/** Resolves to whether the model arrived; throws when the server refuses. */
export async function downloadModelOnServer(
  url: string,
  filename: string,
  folder: string
): Promise<boolean> {
  const response = await api.fetchApi('/models/download', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, folder, filename })
  })
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    throw new Error(body?.error ?? `HTTP ${response.status}`)
  }
  const task = await follow(await response.json())
  return task.status === 'completed'
}

export function onServerDownloadProgress(
  listener: ProgressListener
): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Downloads still running, e.g. after a page reload; keeps following them. */
export async function listServerModelDownloads(): Promise<
  ComfyDownloadProgress[]
> {
  const response = await api.fetchApi('/models/download')
  if (!response.ok) return []
  const tasks: ServerDownloadTask[] = await response.json()
  const running = tasks.filter(isRunning)
  for (const task of running) void follow(task)
  return running.map(toProgress)
}
