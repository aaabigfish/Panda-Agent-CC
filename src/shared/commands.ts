// shell_exec 的按前缀放行：用户可以只放行“以 git status 开头的命令”，而不是放行整个工具。

/** 能把一条命令变成多条、或把输出写到别处的字符（sh 和 PowerShell 的并集）。含这些字符的命令永远要确认 */
const COMPOUND = /[;&|`$(){}<>\r\n]/

/** 命令里只有一条简单命令（没有管道、串联、替换、重定向）时才能按前缀放行 */
const isSimpleCommand = (command: string) => !COMPOUND.test(command)

/** 确认弹窗里建议放行的前缀：程序名，后面跟着子命令时带上子命令（git status、npm run） */
export function commandPrefix(command: string): string | undefined {
  if (!isSimpleCommand(command)) return
  const [program, sub] = command.trim().split(/\s+/)
  if (!program) return
  return sub && /^[a-z][\w:-]*$/i.test(sub) ? `${program} ${sub}` : program
}

/** 命令是否被某个已放行的前缀覆盖（按整词比较：放行 git status 不等于放行 git statusx） */
export function isAllowedCommand(command: unknown, prefixes: string[] | undefined): boolean {
  if (typeof command !== 'string' || !prefixes?.length || !isSimpleCommand(command)) return false
  const c = command.trim()
  return prefixes.some((p) => p && (c === p || c.startsWith(p + ' ')))
}
