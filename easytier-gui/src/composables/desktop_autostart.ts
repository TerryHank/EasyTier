import { invoke } from '@tauri-apps/api/core'

export const rememberedNetworksKey = 'desktop_autostart_network_ids'
type Preferences = Pick<Storage, 'getItem' | 'setItem'>

function idsFromJson(raw: string | null): string[] {
  try {
    const value: unknown = JSON.parse(raw ?? '[]')
    return Array.isArray(value)
      ? [...new Set(value.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))]
      : []
  }
  catch {
    return []
  }
}

export function rememberedNetworkIds(storage: Preferences = localStorage): string[] {
  const current = storage.getItem(rememberedNetworksKey)
  return idsFromJson(current === null ? storage.getItem('autoStartInstIds') : current)
}

function saveIds(ids: string[], storage: Preferences) {
  try {
    storage.setItem(rememberedNetworksKey, JSON.stringify(ids))
  }
  catch (error) {
    // A preference write must not turn a successful network operation into a failed one.
    console.warn('Could not remember desktop autostart networks', error)
  }
}

export function rememberNetworkState(id: string, enabled: boolean, storage: Preferences = localStorage) {
  try {
    const mode = JSON.parse(storage.getItem('app_mode') ?? '{"mode":"normal"}')
    if (mode.mode !== 'normal')
      return
    const ids = rememberedNetworkIds(storage).filter(value => value !== id)
    if (enabled)
      ids.push(id)
    saveIds(ids, storage)
  }
  catch {
    // Invalid preferences must not alter a network that was already started or stopped.
  }
}

export async function restoreRememberedNetworks(
  autostart: boolean,
  mode: string,
  availableIds: string[],
  start: (id: string) => Promise<unknown>,
  reportFailure: (id: string, error: unknown) => void,
  storage: Preferences = localStorage,
) {
  if (!autostart || mode !== 'normal')
    return
  const available = new Set(availableIds)
  const ids = rememberedNetworkIds(storage).filter(id => available.has(id))
  saveIds(ids, storage)
  for (const id of ids) {
    try {
      await start(id)
    }
    catch (error) {
      reportFailure(id, error)
    }
  }
}

export function isDesktopAutostart() {
  return invoke<boolean>('is_desktop_autostart')
}

export function getDesktopAutostartEnabled() {
  return invoke<boolean>('get_desktop_autostart_enabled')
}

export function setDesktopAutostartEnabled(enabled: boolean) {
  return invoke<boolean>('set_desktop_autostart_enabled', { enabled })
}
