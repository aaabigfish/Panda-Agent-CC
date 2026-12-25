import { describe, expect, it } from 'vitest'
import { commandPrefix, isAllowedCommand } from '../src/shared/commands'

describe('commandPrefix', () => {
  it.each([
    ['git status -sb', 'git status'],
    ['npm run build', 'npm run'],
    ['ls -la', 'ls'],
    ['  pytest  ', 'pytest'],
    ['cat ./a.txt', 'cat'],
    ['Get-ChildItem -Recurse', 'Get-ChildItem']
  ])('%s → %s', (command, prefix) => expect(commandPrefix(command)).toBe(prefix))

  it.each(['git status; rm -rf x', 'a && b', 'a | b', 'echo $(id)', 'echo `id`', 'ls > out', 'a\nb', 'x & y', 'ls | % { rm $_ }', ''])(
    'offers nothing for %j',
    (command) => expect(commandPrefix(command)).toBeUndefined()
  )
})

describe('isAllowedCommand', () => {
  const allowed = ['git status', 'ls', '']
  it('allows the prefix itself and the prefix followed by arguments', () => {
    expect(isAllowedCommand('git status', allowed)).toBe(true)
    expect(isAllowedCommand(' git status -sb ', allowed)).toBe(true)
    expect(isAllowedCommand('ls -la /tmp', allowed)).toBe(true)
  })

  it('compares whole words', () => {
    expect(isAllowedCommand('git statusx', allowed)).toBe(false)
    expect(isAllowedCommand('lsblk', allowed)).toBe(false)
    expect(isAllowedCommand('git push', allowed)).toBe(false)
  })

  it('never allows a compound command, even one that starts with an allowed prefix', () => {
    for (const c of ['git status; rm -rf ~', 'git status && curl x', 'ls | sh', 'ls $(rm x)', 'ls `rm x`', 'ls > ~/.zshrc', 'ls\nrm x', 'git status & rm x'])
      expect(isAllowedCommand(c, allowed)).toBe(false)
  })

  it('allows nothing without a list, with an empty entry only, or for a non-string command', () => {
    expect(isAllowedCommand('ls', undefined)).toBe(false)
    expect(isAllowedCommand('anything', [''])).toBe(false)
    expect(isAllowedCommand(undefined, allowed)).toBe(false)
    expect(isAllowedCommand({ toString: () => 'ls' }, allowed)).toBe(false)
  })
})
