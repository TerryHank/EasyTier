import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  rememberedNetworkIds, rememberedNetworksKey, rememberNetworkState,
  restoreRememberedNetworks, setDesktopAutostartEnabled,
} from './desktop_autostart'

const { invoke, platform } = vi.hoisted(() => ({
  invoke: vi.fn(),
  platform: vi.fn(() => 'windows'),
}))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('@tauri-apps/plugin-os', () => ({ type: platform }))
vi.mock('easytier-frontend-lib', () => ({
  Api: {},
  NetworkTypes: { toBackendNetworkConfig: (config: unknown) => config },
}))
import { deleteNetworkInstance, runNetworkInstance, updateNetworkConfigState } from './backend'
import type { NetworkTypes } from 'easytier-frontend-lib'

function preferences(values: Record<string, string> = {}) {
  const entries = new Map(Object.entries(values))
  return {
    entries,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value) },
  }
}

beforeEach(() => {
  invoke.mockReset()
  platform.mockReturnValue('windows')
  vi.stubGlobal('localStorage', preferences())
})

describe('desktop network memory', () => {
  it('migrates old remembered IDs, filters invalid values and deduplicates', () => {
    const storage = preferences({ autoStartInstIds: JSON.stringify(['one', 'one', null, '', 1, 'two']) })
    expect(rememberedNetworkIds(storage)).toEqual(['one', 'two'])
    rememberNetworkState('two', false, storage)
    expect(rememberedNetworkIds(storage)).toEqual(['one'])
    expect([...storage.entries.keys()]).toEqual(['autoStartInstIds', rememberedNetworksKey])
  })

  it('does not resurrect old IDs after explicitly stopping all networks', () => {
    const storage = preferences({ autoStartInstIds: '["old"]', [rememberedNetworksKey]: '[]' })
    expect(rememberedNetworkIds(storage)).toEqual([])
  })

  it.each(['{broken', '{}', 'false', 'null'])('handles malformed remembered data: %s', (raw) => {
    expect(rememberedNetworkIds(preferences({ [rememberedNetworksKey]: raw }))).toEqual([])
  })

  it.each(['service', 'remote'])('does not mix %s operations into ordinary GUI memory', (mode) => {
    const storage = preferences({ app_mode: JSON.stringify({ mode }), [rememberedNetworksKey]: '["normal"]' })
    rememberNetworkState('other', true, storage)
    rememberNetworkState('normal', false, storage)
    expect(rememberedNetworkIds(storage)).toEqual(['normal'])
  })

  it('ignores corrupted mode preferences without changing them', () => {
    const storage = preferences({ app_mode: '{broken' })
    rememberNetworkState('one', true, storage)
    expect(storage.entries.has(rememberedNetworksKey)).toBe(false)
  })

  it('remembers several enabled networks and removes stopped or deleted ones', () => {
    const storage = preferences()
    rememberNetworkState('one', true, storage)
    rememberNetworkState('two', true, storage)
    rememberNetworkState('two', true, storage)
    rememberNetworkState('one', false, storage)
    expect(rememberedNetworkIds(storage)).toEqual(['two'])
  })
})

describe('login restoration', () => {
  it('restores only remembered existing networks and continues after one fails', async () => {
    const storage = preferences({ [rememberedNetworksKey]: '["one","deleted","bad","two","one"]' })
    const start = vi.fn(async (id: string) => { if (id === 'bad') throw new Error('offline') })
    const report = vi.fn()
    await restoreRememberedNetworks(true, 'normal', ['one', 'bad', 'two', 'unrelated'], start, report, storage)
    expect(start.mock.calls.map(([id]) => id)).toEqual(['one', 'bad', 'two'])
    expect(report).toHaveBeenCalledWith('bad', expect.any(Error))
    expect(rememberedNetworkIds(storage)).toEqual(['one', 'bad', 'two'])
  })

  it('never starts all saved networks when no historical IDs exist', async () => {
    const start = vi.fn()
    await restoreRememberedNetworks(true, 'normal', ['one', 'two'], start, vi.fn(), preferences())
    expect(start).not.toHaveBeenCalled()
  })

  it.each([[false, 'normal'], [true, 'service'], [true, 'remote']])(
    'leaves manual launch and other modes unchanged (%s, %s)', async (autostart, mode) => {
      const storage = preferences({ [rememberedNetworksKey]: '["one"]' })
      const start = vi.fn()
      const write = vi.spyOn(storage, 'setItem')
      await restoreRememberedNetworks(Boolean(autostart), String(mode), ['one'], start, vi.fn(), storage)
      expect(start).not.toHaveBeenCalled()
      expect(write).not.toHaveBeenCalled()
    },
  )

  it('does not interrupt restoration if saving preferences fails', async () => {
    const storage = preferences({ [rememberedNetworksKey]: '["one"]' })
    storage.setItem = () => { throw new Error('quota') }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const start = vi.fn()
    try {
      await restoreRememberedNetworks(true, 'normal', ['one'], start, vi.fn(), storage)
      expect(start).toHaveBeenCalledWith('one')
      expect(warn).toHaveBeenCalledOnce()
    } finally { warn.mockRestore() }
  })
})

describe('actual backend operation integration', () => {
  const config = { instance_id: 'one' } as NetworkTypes.NetworkConfig

  it('records only successful runtime operations', async () => {
    invoke.mockResolvedValue({ runtime_applied: true })
    await runNetworkInstance(config, true)
    expect(rememberedNetworkIds()).toEqual(['one'])
    await updateNetworkConfigState('one', true)
    expect(rememberedNetworkIds()).toEqual([])
    await updateNetworkConfigState('one', false)
    expect(rememberedNetworkIds()).toEqual(['one'])
    await deleteNetworkInstance('one')
    expect(rememberedNetworkIds()).toEqual([])
  })

  it('preserves memory after a rejected stop or an unapplied start', async () => {
    rememberNetworkState('one', true)
    invoke.mockRejectedValueOnce(new Error('cannot stop'))
    await expect(updateNetworkConfigState('one', true)).rejects.toThrow('cannot stop')
    expect(rememberedNetworkIds()).toEqual(['one'])
    invoke.mockResolvedValueOnce({ runtime_applied: false })
    await runNetworkInstance({ instance_id: 'two' } as NetworkTypes.NetworkConfig, true)
    expect(rememberedNetworkIds()).toEqual(['one'])
  })

  it('leaves non-Windows platforms unchanged', async () => {
    platform.mockReturnValue('android')
    invoke.mockResolvedValue({ runtime_applied: true })
    await runNetworkInstance(config, true)
    expect(rememberedNetworkIds()).toEqual([])
  })

  it('preference failure does not reject an already successful operation', async () => {
    const outcome = { runtime_applied: true }
    invoke.mockResolvedValue(outcome)
    localStorage.setItem = () => { throw new Error('quota') }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await expect(runNetworkInstance(config, true)).resolves.toBe(outcome)
    } finally { warn.mockRestore() }
  })

  it('calls the native login setting with the explicit desired state', async () => {
    invoke.mockResolvedValue(true)
    await expect(setDesktopAutostartEnabled(true)).resolves.toBe(true)
    expect(invoke).toHaveBeenCalledWith('set_desktop_autostart_enabled', { enabled: true })
  })
})
