import { app, BrowserWindow, dialog, Menu, nativeImage, Tray } from 'electron'
import { join } from 'path'
import { getSnapshot, selectNode, startProxy, stopProxy } from './proxy/manager'

let trayInstance: Tray | null = null

function showWindow(window: BrowserWindow): void {
  window.show()
  window.focus()
}

function reportError(error: unknown): void {
  dialog.showErrorBox('代理操作失败', error instanceof Error ? error.message : String(error))
}

export function setupTray(window: BrowserWindow, onQuit: () => void): void {
  let icon: Electron.NativeImage

  try {
    const iconPath = app.isPackaged
      ? join(process.resourcesPath, 'resources', 'tray.png')
      : join(app.getAppPath(), 'resources', 'tray.png')
    icon = nativeImage.createFromPath(iconPath)
    if (icon.isEmpty()) throw new Error('empty')
  } catch {
    icon = nativeImage.createFromDataURL(
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVQI12NgAAIABQ' +
        'AABjkB6QAAAABJRU5ErkJggg=='
    )
  }

  trayInstance?.destroy()
  const tray = new Tray(icon.resize({ width: 16, height: 16 }))
  trayInstance = tray

  const buildNodeGroups = (): Electron.MenuItemConstructorOptions[] => {
    const snapshot = getSnapshot()
    const subscriptionGroups = snapshot.subscriptions
      .map(subscription => ({
        label: subscription.name,
        nodes: snapshot.nodes.filter(node => node.source === subscription.id),
      }))
      .filter(group => group.nodes.length)
    const groupedIds = new Set(snapshot.subscriptions.map(subscription => subscription.id))
    const manualNodes = snapshot.nodes.filter(node => !groupedIds.has(node.source))
    if (manualNodes.length) subscriptionGroups.push({ label: '手动导入', nodes: manualNodes })

    if (!subscriptionGroups.length) return [{ label: '暂无节点', enabled: false }]
    return subscriptionGroups.map(group => ({
      label: group.label,
      submenu: group.nodes.map(node => ({
        label: node.name,
        type: 'radio' as const,
        checked: node.id === snapshot.settings.selectedNodeId,
        click: () => { void selectNode(node.id).catch(reportError) },
      })),
    }))
  }

  const buildContextMenu = (): Menu => {
    const snapshot = getSnapshot()
    return Menu.buildFromTemplate([
      { label: '显示窗口', click: () => showWindow(window) },
      { type: 'separator' },
      {
        label: snapshot.state.running ? '关闭代理' : '开启代理',
        enabled: snapshot.state.coreInstalled && snapshot.nodes.length > 0,
        click: () => {
          const action = snapshot.state.running ? stopProxy() : startProxy()
          void action.catch(reportError)
        },
      },
      { label: '切换节点', submenu: buildNodeGroups() },
      { type: 'separator' },
      {
        label: '退出',
        click: () => {
          onQuit()
          app.quit()
        },
      },
    ])
  }

  tray.setToolTip('SuXin Desktop')
  tray.on('right-click', () => tray.popUpContextMenu(buildContextMenu()))
  tray.on('click', () => showWindow(window))
}
