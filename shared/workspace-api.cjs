// 工作区文件桥接封装（明文可读）
// 只做授权校验、参数收敛与结果包装，读写/删除/导入由 workspace-fs.cjs 完成并写审计。
'use strict'

function errText(e) {
  return String((e && e.message) || e)
}

function createWorkspaceApi({
  getWorkspaceFs,
  resolveAllowedWorkspaceCwd,
  resolveWorkspaceImportSources,
  resolveWithinRoot,
  getUtools,
  takeDropped,
  fs,
}) {
  function withWorkspace(cwd, failValue) {
    const safeCwd = resolveAllowedWorkspaceCwd(cwd)
    if (!safeCwd) return { error: '工作目录尚未授权', failValue }
    const wfs = getWorkspaceFs()
    if (!wfs) return { error: '工作区模块加载失败', failValue }
    return { safeCwd, wfs }
  }

  function call(cwd, failValue, fn) {
    const r = withWorkspace(cwd, failValue)
    if (r.error) return Promise.resolve({ ok: false, error: r.error, ...(failValue || {}) })
    try { return Promise.resolve(fn(r.safeCwd, r.wfs)) }
    catch (e) { return Promise.resolve({ ok: false, error: errText(e), ...(failValue || {}) }) }
  }

  return {
    // 只读预览 + 受控编辑/增删移/导入（路径限制在已授权工作区，写操作由 workspace-fs 写审计）
    readWorkspaceFile: (cwd, rel) => call(cwd, null, (safeCwd, wfs) => wfs.readWorkspaceFile(safeCwd, rel)),
    readWorkspaceImage: (cwd, rel) => call(cwd, null, (safeCwd, wfs) => wfs.readWorkspaceImage(safeCwd, rel)),
    writeWorkspaceFile: (cwd, rel, input) => call(cwd, null, (safeCwd, wfs) => wfs.writeWorkspaceFile(safeCwd, rel, input || {})),
    createWorkspaceEntry: (cwd, rel, input) => call(cwd, null, (safeCwd, wfs) => wfs.createWorkspaceEntry(safeCwd, rel, input || {})),
    moveWorkspaceEntry: (cwd, fromRel, toRel) => call(cwd, null, (safeCwd, wfs) => wfs.moveWorkspaceEntry(safeCwd, fromRel, toRel)),
    deleteWorkspaceEntry: (cwd, rel, input) => call(cwd, null, (safeCwd, wfs) => wfs.deleteWorkspaceEntry(safeCwd, rel, input || {})),
    importWorkspaceFiles: (cwd, dirRel, srcPaths, opts) => {
      const r = withWorkspace(cwd, null)
      if (r.error) return Promise.resolve({ ok: false, error: r.error })
      try {
        const safeSources = resolveWorkspaceImportSources(srcPaths, r.safeCwd)
        if (!safeSources.length) return Promise.resolve({ ok: false, error: '没有已授权的导入源文件' })
        return Promise.resolve(r.wfs.importWorkspaceFiles(r.safeCwd, dirRel, safeSources, opts || {}))
          .catch(e => ({ ok: false, error: errText(e) }))
      } catch (e) { return Promise.resolve({ ok: false, error: errText(e) }) }
    },
    listWorkspaceTree: (cwd, opts) => call(cwd, { entries: [] }, (safeCwd, wfs) => wfs.listWorkspaceTree(safeCwd, opts || {})),
    takeDroppedFiles: () => (typeof takeDropped === 'function' ? takeDropped() : []),
    // 在工作区根目录或文件所在文件夹中定位：目录打开，文件只做文件夹定位
    revealWorkspacePath: (cwd, rel) => {
      const safeCwd = resolveAllowedWorkspaceCwd(cwd)
      if (!safeCwd) return false
      const target = resolveWithinRoot(safeCwd, rel)
      if (!target) return false
      const utools = typeof getUtools === 'function' ? getUtools() : null
      try {
        const st = fs.statSync(target)
        if (st.isDirectory() && utools && utools.shellOpenPath) {
          Promise.resolve(utools.shellOpenPath(target)).catch(() => {})
          return true
        }
        if (st.isFile() && utools && utools.shellShowItemInFolder) {
          utools.shellShowItemInFolder(target)
          return true
        }
      } catch (_) {}
      return false
    },
  }
}

module.exports = { createWorkspaceApi }
