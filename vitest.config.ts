import { resolve } from 'path'
import { defineConfig } from 'vitest/config'

// 测试放在顶层 tests/ 下（不在 tsconfig 的 include 里，不参与 typecheck）。
// 默认跑在 Node 环境；需要 DOM 的文件在开头写 `// @vitest-environment jsdom`。
export default defineConfig({
  resolve: { alias: { '@shared': resolve('src/shared') } },
  esbuild: { jsx: 'automatic' },
  test: { include: ['tests/**/*.test.ts'] }
})
