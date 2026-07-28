import { app, ipcMain } from 'electron'
import { addManual, addSubscription, cancelCoreDownload, downloadCore, getConnections, getLogs, getSnapshot, openProxyDir, refreshSubscription, removeNode, removeSubscription, replaceRules, selectNode, startProxy, stopProxy, testNode, updateSettings, updateSubscription } from './manager'
import { listRunningApplications } from './runningApplications'
import type { ProxyRule, ProxySettings } from './types'

const applicationIconCache = new Map<string, string>()

async function runningApplicationsWithIcons() {
  const applications = await listRunningApplications()
  return await Promise.all(applications.map(async application => {
    const cacheKey = application.path.toLocaleLowerCase()
    let icon = applicationIconCache.get(cacheKey)
    if (icon === undefined) {
      try {
        const nativeIcon = await app.getFileIcon(application.path, { size: 'normal' })
        icon = nativeIcon.isEmpty() ? '' : nativeIcon.toDataURL()
      } catch { icon = '' }
      applicationIconCache.set(cacheKey, icon)
    }
    return { ...application, ...(icon ? { icon } : {}) }
  }))
}

export function setupProxyIPC(): void {
  ipcMain.handle('proxy:getSnapshot', () => getSnapshot())
  ipcMain.handle('proxy:downloadCore', () => downloadCore())
  ipcMain.handle('proxy:cancelCoreDownload', () => cancelCoreDownload())
  ipcMain.handle('proxy:start', () => startProxy())
  ipcMain.handle('proxy:stop', () => stopProxy())
  ipcMain.handle('proxy:updateSettings', (_event, patch: Partial<ProxySettings>) => updateSettings(patch))
  ipcMain.handle('proxy:addSubscription', (_event, value: { name?: string; url?: string }) => addSubscription(String(value?.name ?? ''), String(value?.url ?? '')))
  ipcMain.handle('proxy:refreshSubscription', (_event, id: string) => refreshSubscription(String(id)))
  ipcMain.handle('proxy:removeSubscription', (_event, id: string) => removeSubscription(String(id)))
  ipcMain.handle('proxy:updateSubscription', (_event, value: { id: string; patch: { name?: string; enabled?: boolean; updateHours?: number } }) => updateSubscription(String(value.id), value.patch ?? {}))
  ipcMain.handle('proxy:addManual', (_event, value: string) => addManual(String(value ?? '')))
  ipcMain.handle('proxy:removeNode', (_event, id: string) => removeNode(String(id)))
  ipcMain.handle('proxy:selectNode', (_event, id: string) => selectNode(String(id)))
  ipcMain.handle('proxy:testNode', (_event, id: string) => testNode(String(id)))
  ipcMain.handle('proxy:replaceRules', (_event, rules: ProxyRule[]) => replaceRules(Array.isArray(rules) ? rules : []))
  ipcMain.handle('proxy:getLogs', () => getLogs())
  ipcMain.handle('proxy:getConnections', () => getConnections())
  ipcMain.handle('proxy:openDir', () => openProxyDir())
  ipcMain.handle('proxy:listRunningApplications', () => runningApplicationsWithIcons())
}

export { initializeProxy, shutdownProxy } from './manager'
