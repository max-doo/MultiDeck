import type { GitPushProgress, GitPushStage } from '../../shared/types/workbench'

const PROGRESS_LINE = /^(remote:\s*)?(Enumerating objects|Counting objects|Compressing objects|Writing objects|Receiving objects|Resolving deltas):\s*(?:(\d{1,3})%)?/

export function stripGitPushProgress(output: string): string {
  return output.split(/[\r\n]+/).filter(line => {
    const text = line.trim()
    return text && !PROGRESS_LINE.test(text)
      && !/^(?:remote:\s*)?(?:Delta compression using up to \d+ threads|Total \d+ \(delta \d+\))/.test(text)
  }).join('\n')
}

/** Git --progress emits carriage-return updates on stderr even without a TTY. */
export function createGitPushProgressParser(emit: (progress: GitPushProgress) => void): (chunk: string) => void {
  let pending = ''
  let previous = ''
  function publish(progress: GitPushProgress): void {
    const signature = `${progress.stage}:${progress.percent ?? ''}`
    if (signature === previous) return
    previous = signature
    emit(progress)
  }
  return (chunk) => {
    const lines = (pending + chunk).split(/[\r\n]/)
    pending = (lines.pop() ?? '').slice(-4096)
    for (const line of lines) {
      const match = PROGRESS_LINE.exec(line.trim())
      if (!match) continue
      const stage: GitPushStage = match[1] || /Receiving objects|Resolving deltas/.test(match[2])
        ? 'remote'
        : match[2] === 'Writing objects' ? 'uploading'
          : match[2] === 'Compressing objects' ? 'compressing' : 'counting'
      const percent = match[3] === undefined ? undefined : Number(match[3])
      if (percent !== undefined && percent > 100) continue
      publish({ stage, percent })
      if (stage === 'uploading' && percent === 100 && /done\./.test(line)) {
        publish({ stage: 'confirming' })
      }
    }
  }
}
