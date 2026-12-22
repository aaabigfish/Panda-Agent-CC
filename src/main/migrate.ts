import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'fs'
import { join } from 'path'

/** 可重新生成的缓存，不迁移 */
const SKIP = /^(.*Cache|Shared Dictionary|blob_storage|Crashpad|lockfile|Singleton.*|LOCK)$/
const DONE = 'migrated-from-old-name'

/**
 * 应用改名后数据目录跟着变了：首次启动时把旧目录复制过来，旧目录原样保留。
 * 必须在 app ready 之前调用：API Key 等密文的解密密钥在 Local State 里，Chromium 启动时就会读取。
 */
export function migrateUserData(oldDir: string, newDir: string): void {
  if (!existsSync(join(oldDir, 'settings.json'))) return
  if (existsSync(join(newDir, DONE)) || existsSync(join(newDir, 'settings.json'))) return
  const failed: string[] = []
  const copy = (from: string, to: string, top: boolean) => {
    mkdirSync(to, { recursive: true })
    for (const e of readdirSync(from, { withFileTypes: true })) {
      // settings.json 最后复制：中途失败或被打断时，下次启动会重新迁移
      if (SKIP.test(e.name) || (top && e.name === 'settings.json')) continue
      const src = join(from, e.name)
      try {
        if (e.isDirectory()) copy(src, join(to, e.name), false)
        else if (e.isFile()) copyFileSync(src, join(to, e.name))
      } catch (err) {
        // 旧版还开着时，浏览器的 Cookie 等文件会被占用，跳过即可（只需重新登录网站）
        failed.push(`${src}: ${(err as Error).message}`)
      }
    }
  }
  try {
    copy(oldDir, newDir, true)
    // 密钥或会话没复制成功时不写完成标记，下次重试
    const critical = ['Local State', 'conversations', 'memory', 'projects.json'].filter((n) => existsSync(join(oldDir, n)))
    const lost = failed.filter((f) => critical.some((n) => f.startsWith(join(oldDir, n))))
    if (lost.length) throw new Error(lost.join('\n'))
    copyFileSync(join(oldDir, 'settings.json'), join(newDir, 'settings.json'))
    writeFileSync(join(newDir, DONE), failed.join('\n'))
  } catch (err) {
    console.error('迁移旧数据失败，下次启动会重试：', err)
  }
}
