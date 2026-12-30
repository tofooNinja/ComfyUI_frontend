import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/scripts/api'

import {
  downloadModelOnServer,
  listServerModelDownloads,
  onServerDownloadProgress
} from './serverModelDownload'

const task = {
  task_id: 'task-1',
  status: 'created',
  url: 'https://huggingface.co/a/b/resolve/main/m.safetensors',
  folder: 'vae',
  filename: 'm.safetensors',
  downloaded: 0,
  total: 100,
  progress: 0,
  error: null
}

function reply(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status })
}

describe('serverModelDownload', () => {
  const seen: (string | undefined)[] = []
  let stop = () => {}

  beforeEach(() => {
    vi.useFakeTimers()
    seen.length = 0
    stop = onServerDownloadProgress((progress) => {
      seen.push(`${progress.status}:${progress.receivedBytes}`)
    })
  })

  afterEach(() => {
    stop()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('follows a download until it completes', async () => {
    vi.spyOn(api, 'fetchApi')
      .mockResolvedValueOnce(reply(task, 202))
      .mockResolvedValueOnce(
        reply({ ...task, status: 'running', downloaded: 50, progress: 0.5 })
      )
      .mockRejectedValueOnce(new Error('connection lost'))
      .mockResolvedValueOnce(
        reply({ ...task, status: 'completed', downloaded: 100, progress: 1 })
      )
    const result = downloadModelOnServer(task.url, task.filename, task.folder)
    await vi.advanceTimersByTimeAsync(3000)
    await expect(result).resolves.toBe(true)
    expect(seen).toEqual(['pending:0', 'downloading:50', 'completed:100'])
  })

  it('throws the reason when the server refuses', async () => {
    vi.spyOn(api, 'fetchApi').mockResolvedValueOnce(
      reply({ error: 'file already exists' }, 409)
    )
    await expect(
      downloadModelOnServer(task.url, task.filename, task.folder)
    ).rejects.toThrow('file already exists')
  })

  it('reports a failure when the server forgot the task', async () => {
    vi.spyOn(api, 'fetchApi')
      .mockResolvedValueOnce(reply(task, 202))
      .mockResolvedValueOnce(reply({ error: 'unknown task' }, 404))
    const result = downloadModelOnServer(task.url, task.filename, task.folder)
    await vi.advanceTimersByTimeAsync(1000)
    await expect(result).resolves.toBe(false)
    expect(seen.at(-1)).toBe('error:0')
  })

  it('lists only running downloads', async () => {
    vi.spyOn(api, 'fetchApi').mockResolvedValue(
      reply([{ ...task, status: 'completed' }])
    )
    await expect(listServerModelDownloads()).resolves.toEqual([])
  })
})
