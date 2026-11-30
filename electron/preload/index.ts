import { contextBridge, ipcRenderer } from 'electron'
import type { AppUpdateState, ChatEvent, DesktopAPI, VoiceTimelineEvent } from '../../src/shared/contracts'

const api: DesktopAPI = {
  pluginListAccounts: () => ipcRenderer.invoke('lumas:plugins:list'),
  openCodexPlugin: (id, marketplace) => ipcRenderer.invoke('lumas:plugins:openCodex', id, marketplace),
  pluginConnectAccount: input => ipcRenderer.invoke('lumas:plugins:connect', input),
  pluginCancelConnect: () => ipcRenderer.invoke('lumas:plugins:cancel'),
  pluginSetAccountEnabled: (id, enabled) => ipcRenderer.invoke('lumas:plugins:enable', id, enabled),
  pluginDisconnectAccount: id => ipcRenderer.invoke('lumas:plugins:disconnect', id),
  pluginTestAccount: id => ipcRenderer.invoke('lumas:plugins:test', id),
  browserState: () => ipcRenderer.invoke('lumas:browser:state'),
  browserViewport: bounds => ipcRenderer.invoke('lumas:browser:viewport', bounds),
  browserNavigate: address => ipcRenderer.invoke('lumas:browser:navigate', address),
  browserCommand: command => ipcRenderer.invoke('lumas:browser:command', command),
  browserCapture: () => ipcRenderer.invoke('lumas:browser:capture'),
  browserSetControl: mode => ipcRenderer.invoke('lumas:browser:setControl', mode),
  browserSetPopout: open => ipcRenderer.invoke('lumas:browser:setPopout', open),
  onBrowserState: callback => {
    const listener = (_event: Electron.IpcRendererEvent, state: Parameters<typeof callback>[0]) => callback(state)
    ipcRenderer.on('lumas:browser:changed', listener)
    return () => { ipcRenderer.removeListener('lumas:browser:changed', listener) }
  },
  onBrowserAddressFocus: callback => {
    const listener = () => callback()
    ipcRenderer.on('lumas:browser:focusAddress', listener)
    return () => { ipcRenderer.removeListener('lumas:browser:focusAddress', listener) }
  },
  browserNetGetRequests: (scope) => ipcRenderer.invoke('lumas:browser:netGetRequests', scope),
  browserNetClear: () => ipcRenderer.invoke('lumas:browser:netClear'),
  browserNetGetBody: (requestId, direction) => ipcRenderer.invoke('lumas:browser:netGetBody', requestId, direction),
  browserNetSave: (format) => ipcRenderer.invoke('lumas:browser:netSave', format),
  browserNetGetAutoSavePath: () => ipcRenderer.invoke('lumas:browser:netGetAutoSavePath'),
  browserNetReplay: (requestId) => ipcRenderer.invoke('lumas:browser:netReplay', requestId),
  browserSetElementPicker: (active) => ipcRenderer.invoke('lumas:browser:setElementPicker', active),
  onBrowserNetRequest: callback => {
    const listener = (_event: Electron.IpcRendererEvent, req: Parameters<typeof callback>[0]) => callback(req)
    ipcRenderer.on('lumas:browser:netRequest', listener)
    return () => { ipcRenderer.removeListener('lumas:browser:netRequest', listener) }
  },
  onBrowserNetAutoSaved: callback => {
    const listener = (_event: Electron.IpcRendererEvent, info: Parameters<typeof callback>[0]) => callback(info)
    ipcRenderer.on('lumas:browser:netAutoSaved', listener)
    return () => { ipcRenderer.removeListener('lumas:browser:netAutoSaved', listener) }
  },
  onBrowserElementPicked: callback => {
    const listener = (_event: Electron.IpcRendererEvent, el: Parameters<typeof callback>[0]) => callback(el)
    ipcRenderer.on('lumas:browser:elementPicked', listener)
    return () => { ipcRenderer.removeListener('lumas:browser:elementPicked', listener) }
  },
  getInitialData: () => ipcRenderer.invoke('lumas:getInitialData'),
  getMessages: (conversationId) => ipcRenderer.invoke('lumas:getMessages', conversationId),
  getMessagesPage: (conversationId, beforeId) => ipcRenderer.invoke('lumas:getMessagesPage', conversationId, beforeId),
  createConversation: (options) => ipcRenderer.invoke('lumas:createConversation', options),
  selectConversation: (conversationId) => ipcRenderer.invoke('lumas:selectConversation', conversationId),
  renameConversation: (conversationId, title) =>
    ipcRenderer.invoke('lumas:renameConversation', conversationId, title),
  deleteConversation: (conversationId) => ipcRenderer.invoke('lumas:deleteConversation', conversationId),
  archiveConversation: (conversationId, archived) => ipcRenderer.invoke('lumas:archiveConversation', conversationId, archived),
  clearConversations: () => ipcRenderer.invoke('lumas:clearConversations'),
  saveConversationSettings: (conversationId, settings) =>
    ipcRenderer.invoke('lumas:saveConversationSettings', conversationId, settings),
  sendMessage: (input) => ipcRenderer.invoke('lumas:sendMessage', input),
  cancelGeneration: (conversationId) => ipcRenderer.invoke('lumas:cancelGeneration', conversationId),
  stopBackgroundCommand: (pid) => ipcRenderer.invoke('lumas:stopBackgroundCommand', pid),
  getBackgroundTasks: () => ipcRenderer.invoke('lumas:getBackgroundTasks'),
  clearBackgroundTask: (pid) => ipcRenderer.invoke('lumas:clearBackgroundTask', pid),
  respondToApproval: (requestId, approved, editedCommand) =>
    ipcRenderer.invoke('lumas:respondToApproval', requestId, approved, editedCommand),
  saveProvider: (input) => ipcRenderer.invoke('lumas:saveProvider', input),
  inspectProvider: (input, testChat) => ipcRenderer.invoke('lumas:inspectProvider', input, testChat),
  deleteProvider: (providerId) => ipcRenderer.invoke('lumas:deleteProvider', providerId),
  deleteProviderModel: (providerId, modelId) => ipcRenderer.invoke('lumas:deleteProviderModel', providerId, modelId),
  setProviderModels: (providerId, modelIds) => ipcRenderer.invoke('lumas:setProviderModels', providerId, modelIds),
  testProvider: (providerId) => ipcRenderer.invoke('lumas:testProvider', providerId),
  discoverModels: (providerId) => ipcRenderer.invoke('lumas:discoverModels', providerId),
  detectLocalProviders: () => ipcRenderer.invoke('lumas:detectLocalProviders'),
  pickAttachments: imagesOnly => ipcRenderer.invoke('lumas:pickAttachments', imagesOnly),
  importImage: (name, bytes) => ipcRenderer.invoke('lumas:importImage', name, bytes),
  getAttachmentImage: id => ipcRenderer.invoke('lumas:getAttachmentImage', id),
  readWorkspaceFile: (filePath, conversationId) =>
    ipcRenderer.invoke('lumas:readWorkspaceFile', filePath, conversationId),
  installSkillFromUrl: (url) => ipcRenderer.invoke('lumas:installSkillFromUrl', url),
  mcpListStatus: () => ipcRenderer.invoke('lumas:mcp:listStatus'),
  mcpRefreshServer: (serverId) => ipcRenderer.invoke('lumas:mcp:refreshServer', serverId),
  mcpTestServer: (config) => ipcRenderer.invoke('lumas:mcp:testServer', config),
  mcpSignIn: (id) => ipcRenderer.invoke('lumas:mcp:signIn', id),
  mcpCancelSignIn: (id) => ipcRenderer.invoke('lumas:mcp:cancelSignIn', id),
  getInterruptedTask: (conversationId) => ipcRenderer.invoke('lumas:getInterruptedTask', conversationId),
  clearInterruptedTask: (conversationId) => ipcRenderer.invoke('lumas:clearInterruptedTask', conversationId),
  chooseWorkspace: () => ipcRenderer.invoke('lumas:chooseWorkspace'),
  switchRecentWorkspace: (path) => ipcRenderer.invoke('lumas:switchRecentWorkspace', path),
  clearWorkspace: () => ipcRenderer.invoke('lumas:clearWorkspace'),
  getUsageStats: (range) => ipcRenderer.invoke('lumas:getUsageStats', range),
  clearUsageStats: () => ipcRenderer.invoke('lumas:clearUsageStats'),
  getAboutDiagnostics: () => ipcRenderer.invoke('lumas:getAboutDiagnostics'),
  getAuditLog: () => ipcRenderer.invoke('lumas:getAuditLog'),
  saveSettings: (settings) => ipcRenderer.invoke('lumas:saveSettings', settings),
  getBridgeStatus: () => ipcRenderer.invoke('lumas:getBridgeStatus'),
  getBridgeMessages: (after) => ipcRenderer.invoke('lumas:getBridgeMessages', after),
  sendBridgeMessage: (input) => ipcRenderer.invoke('lumas:sendBridgeMessage', input),
  onChatEvent: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: ChatEvent) => {
      callback(payload)
    }
    ipcRenderer.on('lumas:chatEvent', listener)
    return () => {
      ipcRenderer.removeListener('lumas:chatEvent', listener)
    }
  },
  getUpdateState: () => ipcRenderer.invoke('lumas:getUpdateState'),
  checkForUpdates: (manual) => ipcRenderer.invoke('lumas:checkForUpdates', manual),
  downloadUpdate: () => ipcRenderer.invoke('lumas:downloadUpdate'),
  installDownloadedUpdate: () => ipcRenderer.invoke('lumas:installDownloadedUpdate'),
  onUpdateState: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: AppUpdateState) => {
      callback(payload)
    }
    ipcRenderer.on('lumas:updateState', listener)
    return () => {
      ipcRenderer.removeListener('lumas:updateState', listener)
    }
  },
  getExperts: () => ipcRenderer.invoke('lumas:getExperts'),
  saveExpert: (expert) => ipcRenderer.invoke('lumas:saveExpert', expert),
  deleteExpert: (expertId) => ipcRenderer.invoke('lumas:deleteExpert', expertId),
  getAgentMemories: (query) => ipcRenderer.invoke('lumas:getAgentMemories', query),
  saveAgentMemory: (item) => ipcRenderer.invoke('lumas:saveAgentMemory', item),
  deleteAgentMemory: (id) => ipcRenderer.invoke('lumas:deleteAgentMemory', id),
  clearAgentMemories: () => ipcRenderer.invoke('lumas:clearAgentMemories'),
  getTrajectoryEvents: (conversationId, messageId) => ipcRenderer.invoke('lumas:getTrajectoryEvents', conversationId, messageId),
  clearTrajectory: (conversationId) => ipcRenderer.invoke('lumas:clearTrajectory', conversationId),
  forkConversation: (conversationId, fromMessageId) => ipcRenderer.invoke('lumas:forkConversation', conversationId, fromMessageId),
  pinConversation: (conversationId, pinned) => ipcRenderer.invoke('lumas:pinConversation', conversationId, pinned),
  exportBackup: () => ipcRenderer.invoke('lumas:exportBackup'),
  restoreBackup: (jsonContent) => ipcRenderer.invoke('lumas:restoreBackup', jsonContent),
  performWebSearch: (query, provider) => ipcRenderer.invoke('lumas:performWebSearch', query, provider),
  getContextWindowBreakdown: (conversationId) => ipcRenderer.invoke('lumas:getContextWindowBreakdown', conversationId),
  computerControl: (input) => ipcRenderer.invoke('lumas:computerControl', input),
  computerControlStop: () => ipcRenderer.invoke('lumas:computerControlStop'),
  voiceTranscribe: (pcm, language) => ipcRenderer.invoke('lumas:voice:transcribe', pcm, language),
  voiceAudio: text => ipcRenderer.invoke('lumas:voice:audio', text),
  voiceReply: request => ipcRenderer.invoke('lumas:voice:reply', request),
  voiceApprove: (requestId, approved) => ipcRenderer.invoke('lumas:voice:approve', requestId, approved),
  onVoiceAction: callback => {
    const listener = (_event: Electron.IpcRendererEvent, id: string, action: Parameters<typeof callback>[1]) => callback(id, action)
    ipcRenderer.on('lumas:voice:action', listener)
    return () => { ipcRenderer.removeListener('lumas:voice:action', listener) }
  },
  voiceInterrupt: () => ipcRenderer.invoke('lumas:voice:interrupt'),
  voiceStop: () => ipcRenderer.invoke('lumas:voice:stop'),
  onVoiceDelta: callback => {
    const listener = (_event: Electron.IpcRendererEvent, id: string, text: string) => callback(id, text)
    ipcRenderer.on('lumas:voice:delta', listener)
    return () => { ipcRenderer.removeListener('lumas:voice:delta', listener) }
  },
  onVoiceTimeline: callback => {
    const listener = (_event: Electron.IpcRendererEvent, event: VoiceTimelineEvent) => callback(event)
    ipcRenderer.on('lumas:voice:timeline', listener)
    return () => { ipcRenderer.removeListener('lumas:voice:timeline', listener) }
  },
}

contextBridge.exposeInMainWorld('lumas', api)
