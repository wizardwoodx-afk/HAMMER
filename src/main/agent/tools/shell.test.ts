/**
 * The static shell screen: quote-aware subcommand splitting, the blocked
 * patterns applied per subcommand, encoded-interpreter refusals, and the
 * pre-approval summary that tells a person a command will be refused before
 * they are asked to approve it. No process is ever spawned here.
 */
import { describe, expect, it } from 'vitest'
import {
  analyzeShellCommand,
  isBlockedCommand,
  runCommandTool,
  splitShellSubcommands
} from './shell'

describe('splitShellSubcommands', () => {
  it('splits on separators outside quotes only', () => {
    const { subcommands, balanced } = splitShellSubcommands(
      `git add -A && git commit -m "fix; not a second command" | cat`
    )
    expect(balanced).toBe(true)
    expect(subcommands).toEqual([
      'git add -A',
      'git commit -m "fix; not a second command"',
      'cat'
    ])
  })

  it('keeps a quoted separator inside one subcommand', () => {
    const { subcommands } = splitShellSubcommands(`echo 'a && b' && echo done`)
    expect(subcommands).toEqual([`echo 'a && b'`, 'echo done'])
  })

  it('reports an unterminated quote as unbalanced', () => {
    expect(splitShellSubcommands(`echo "never closed`).balanced).toBe(false)
    expect(splitShellSubcommands(`echo "closed"`).balanced).toBe(true)
  })

  it('splits on newlines like a script', () => {
    const { subcommands } = splitShellSubcommands('cd build\nnpm test\n')
    expect(subcommands).toEqual(['cd build', 'npm test'])
  })
})

describe('analyzeShellCommand', () => {
  it('passes an ordinary command', () => {
    expect(analyzeShellCommand('npm test')).toMatchObject({ blocked: null, analyzable: true })
    expect(analyzeShellCommand('git status && git diff --stat').blocked).toBeNull()
  })

  it('does not evaluate quoted text', () => {
    expect(analyzeShellCommand(`git commit -m '$(not evaluated)'`).blocked).toBeNull()
  })

  it('finds a destructive command hidden after a separator', () => {
    expect(analyzeShellCommand('echo hi; rm -rf /').blocked).not.toBeNull()
  })

  it('refuses an encoded interpreter invocation however it is spelled', () => {
    expect(analyzeShellCommand('powershell -enc SQBFAFgA').blocked).not.toBeNull()
    expect(analyzeShellCommand('pwsh -EncodedCommand SQBFAFgA').blocked).not.toBeNull()
    expect(analyzeShellCommand('echo cm0gLXJmIC8= | base64 -d | sh').blocked).not.toBeNull()
  })

  it('refuses a command it cannot parse instead of scanning a guess', () => {
    const analysis = analyzeShellCommand(`echo "unterminated`)
    expect(analysis.analyzable).toBe(false)
    expect(analysis.blocked).toContain('unterminated quote')
  })

  it('refuses NUL bytes', () => {
    expect(analyzeShellCommand('echo a\u0000b').blocked).not.toBeNull()
  })

  it('keeps the multi-line destructive-verb screen', () => {
    expect(isBlockedCommand('echo hi\nrm -rf build')).toBe(true)
    expect(isBlockedCommand('echo hi')).toBe(false)
  })
})

describe('run_command pre-approval summary', () => {
  it('shows the full command unchanged when it will run', () => {
    expect(runCommandTool.summarize?.({ command: 'npm test' })).toBe('npm test')
  })

  it('warns, with the reason, when the screen will refuse the command', () => {
    const detail = String(runCommandTool.summarize?.({ command: 'powershell -enc SQBFAFgA' }))
    expect(detail).toContain('powershell -enc SQBFAFgA')
    expect(detail).toContain('will be refused')
  })
})
