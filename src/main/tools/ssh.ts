import { Client, type ConnectConfig, type SFTPWrapper } from 'ssh2'
import { promises as fs } from 'fs'
import type { Settings, SshHost } from '@shared/types'
import { checkPath } from './fs'
import { OutputBuffer, type ToolDef } from './types'

const pool = new Map<string, Promise<Client>>()

function findHost(name: string, settings: Settings): SshHost {
  const h = settings.sshHosts.find((x) => x.name === name || x.id === name || x.host === name)
  if (!h) throw new Error(`未找到 SSH 主机 "${name}"，可用: ${settings.sshHosts.map((x) => x.name).join(', ') || '(无，请在设置中添加)'}`)
  return h
}

async function connect(h: SshHost): Promise<Client> {
  const cached = pool.get(h.id)
  if (cached) return cached
  const p = (async () => {
    const cfg: ConnectConfig = { host: h.host, port: h.port || 22, username: h.username, readyTimeout: 20000, keepaliveInterval: 15000 }
    if (h.authType === 'key') {
      if (!h.privateKeyPath) throw new Error('未配置私钥路径')
      cfg.privateKey = await fs.readFile(h.privateKeyPath)
      if (h.passphrase) cfg.passphrase = h.passphrase
    } else {
      cfg.password = h.password
    }
    return new Promise<Client>((resolve, reject) => {
      const c = new Client()
      c.on('ready', () => resolve(c))
      c.on('error', (e) => {
        pool.delete(h.id)
        reject(e)
      })
      c.on('close', () => pool.delete(h.id))
      c.connect(cfg)
    })
  })()
  pool.set(h.id, p)
  p.catch(() => pool.delete(h.id))
  return p
}

export function closeAllSsh() {
  for (const p of pool.values()) p.then((c) => c.end()).catch(() => {})
  pool.clear()
}

const sftp = (c: Client) =>
  new Promise<SFTPWrapper>((res, rej) => c.sftp((err, s) => (err ? rej(err) : res(s))))

export const sshTools: ToolDef[] = [
  {
    name: 'ssh_list_hosts',
    description: '列出已配置的 SSH 主机。',
    dangerous: false,
    schema: { type: 'object', properties: {} },
    async run(_args, { settings }) {
      if (!settings.sshHosts.length) return '(未配置任何 SSH 主机)'
      return settings.sshHosts.map((h) => `${h.name}: ${h.username}@${h.host}:${h.port}`).join('\n')
    }
  },
  {
    name: 'ssh_exec',
    description: '在远程服务器上通过 SSH 执行 shell 命令（bash），返回 stdout/stderr 和退出码。连接会复用。不要运行常驻前台进程，用 nohup/pm2/systemctl 等代替。',
    dangerous: true,
    schema: {
      type: 'object',
      properties: {
        host: { type: 'string', description: '主机名称（设置中配置的 name）' },
        command: { type: 'string' },
        timeout: { type: 'number', description: '超时秒数，默认 300' }
      },
      required: ['host', 'command']
    },
    async run({ host, command, timeout = 300 }, { settings, signal }) {
      const c = await connect(findHost(host, settings))
      return new Promise((resolve, reject) => {
        c.exec(command, (err, stream) => {
          if (err) return reject(err)
          const out = new OutputBuffer()
          let note = ''
          const timer = setTimeout(() => {
            note = `\n[超时 ${timeout}s，已关闭通道]`
            stream.close()
          }, timeout * 1000)
          signal.addEventListener('abort', () => stream.close(), { once: true })
          stream.on('data', (d: Buffer) => out.push(d.toString('utf8')))
          stream.stderr.on('data', (d: Buffer) => out.push(d.toString('utf8')))
          stream.on('close', (code: number | null) => {
            clearTimeout(timer)
            resolve(`exit code: ${code}\n${out}${note}`)
          })
        })
      })
    }
  },
  {
    name: 'sftp_upload',
    description: '通过 SFTP 上传本地文件到远程服务器。',
    dangerous: true,
    schema: {
      type: 'object',
      properties: {
        host: { type: 'string' },
        localPath: { type: 'string' },
        remotePath: { type: 'string' }
      },
      required: ['host', 'localPath', 'remotePath']
    },
    async run({ host, localPath, remotePath }, { settings }) {
      const local = checkPath(localPath, settings)
      const s = await sftp(await connect(findHost(host, settings)))
      await new Promise<void>((res, rej) => s.fastPut(local, remotePath, (e) => (e ? rej(e) : res())))
      s.end()
      return `已上传 ${local} -> ${host}:${remotePath}`
    }
  },
  {
    name: 'sftp_download',
    description: '通过 SFTP 从远程服务器下载文件到本地。',
    dangerous: true,
    schema: {
      type: 'object',
      properties: {
        host: { type: 'string' },
        remotePath: { type: 'string' },
        localPath: { type: 'string' }
      },
      required: ['host', 'remotePath', 'localPath']
    },
    async run({ host, remotePath, localPath }, { settings }) {
      const local = checkPath(localPath, settings)
      const s = await sftp(await connect(findHost(host, settings)))
      await new Promise<void>((res, rej) => s.fastGet(remotePath, local, (e) => (e ? rej(e) : res())))
      s.end()
      return `已下载 ${host}:${remotePath} -> ${local}`
    }
  }
]
