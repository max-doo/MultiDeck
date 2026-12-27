export { assertSafePath, authorizeWorkspaceRoot, isAuthorizedWorkspaceRoot } from './workbench/workspacePaths'
export {
  getWorkspaceTags,
  extractFileTags,
  getWorkspaceLinks,
  extractFileLinks,
  search
} from './workbench/workspaceIndex'
export {
  isWorkspaceIgnoredPath,
  onWorkspaceFsEvent,
  watchWorkspace,
  unwatchWorkspace,
  unwatchAllWorkspaces,
  markWorkspaceSelfWrite
} from './workbench/workspaceWatcher'
export {
  registerWorkspaceTeardownHook,
  getWorkspaceRegistration,
  isWorkspaceRegistered,
  listWorkspaceRegistrations,
  mostRecentRegisteredWorkspaceRoot,
  activateWorkspaceOwner,
  touchWorkspaceOwner,
  releaseWorkspaceOwner,
  releaseAllWorkspaceOwners,
  releaseWorkspaceOwnersForWebContents,
  workspaceRootsOfOwner,
  legacyReleaseOtherRoots,
  selectFolder,
  canonicalDefaultWorkspacePath,
  getActiveWorkspaceRoot,
  getActiveGeneration,
  assertWorkspaceAccessible,
  isWorkspaceAccessible,
  getWorkspaceSettings,
  setWorkspaceSettings,
  ensureDefaultWorkspace,
  getDefaultWorkspaceInfo,
  activateWorkspace,
  closeWorkspace,
  readLastWorkspacePath,
  listKnownWorkspaceRoots,
  peekDefaultWorkspacePath,
  isKnownWorkspaceRoot
} from './workbench/workspaceRegistry'
export type {
  WorkspaceRegistration,
  ActivateWorkspaceOwnerResult,
  ReleaseWorkspaceOwnerResult,
  WorkspaceSettings
} from './workbench/workspaceRegistry'
export { WORKBENCH_FILE_SCHEME, toWorkbenchFileUrl, resolveWorkbenchFileRequest } from './workbench/fileProtocol'
export {
  MEDIA_MIME_TYPES,
  readTree,
  readDirectory,
  readFile,
  readOfficeBytes,
  AI_NOT_PDF_COMPATIBLE_ERROR,
  hasPdfHeaderMagic,
  readPdfRange,
  statFile
} from './workbench/fileRead'
export {
  writeFile,
  createNode,
  renameNode,
  deleteNodes,
  importExternalPaths,
  moveNodeAcrossWorkspaces,
  allocateFreeName,
  deleteNode,
  readRawFileBytes,
  writeRawFileBytes,
  deleteRawFile,
  listDirectoryEntryNames,
  saveImage,
  importImageFile,
  revealFile,
  openFileInSystem,
  moveExternalPaths
} from './workbench/fileMutations'
export { findUnreferencedImages, findWorkspaceUnreferencedImages } from './workbench/orphanImages'
export { findFileReferences } from './workbench/fileReferences'
export { copyNodesToClipboard, readClipboardFileDrop, clearClipboardFileDropIfMatches } from './workbench/clipboard'
