#!/usr/bin/env node
/**
 * 把浏览器那份规则内核（src/config.js + src/core/engine.js）打成一份普通脚本，
 * 供 Go 服务端用 goja 加载 —— 服务端跑的就是**同一份规则源码**，不重写第二份。
 *
 * 用法：
 *   node tools/bundle-rules.mjs          生成 server/internal/rules/rules_bundle.js
 *   node tools/bundle-rules.mjs --check  只校验磁盘上的 bundle 是否最新（不一致 → exit 1）
 *
 * 产物是「生成物」，不要手改。改了 src/config.js 或 src/core/engine.js 之后
 * 必须重新生成，否则服务端还是旧规则 —— `npm run check` 里的这一步会把这个漏掉抓出来。
 *
 * 转换规则（只够用、不通用）：
 *   · config.js 整个包进 `var CFG = (function(){ ... return {导出名} })()`，作用域隔离
 *     （config 和 engine 里有同名函数如 isOwnColorRel，隔离后互不冲突）
 *   · engine.js 的 `import {...} from '../config.js'` → `const {...} = CFG`
 *   · 行首 `export ` 去掉（这两个文件只有顶层 `export const/function`，没有默认导出）
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const CONFIG_SRC = resolve(ROOT, 'src/config.js')
const ENGINE_SRC = resolve(ROOT, 'src/core/engine.js')
const OUT = resolve(ROOT, 'server/internal/rules/rules_bundle.js')

const checkMode = process.argv.includes('--check')

/** 顶层导出名（`export const X` / `export function X`） */
function exportNames(src) {
  const names = []
  for (const m of src.matchAll(/^export (?:const|function|let|var) (\w+)/gm)) names.push(m[1])
  return names
}

function stripExport(src) {
  return src
    .split('\n')
    .map((line) => (line.startsWith('export ') ? line.slice('export '.length) : line))
    .join('\n')
}

function bundle() {
  const cfg = readFileSync(CONFIG_SRC, 'utf8')
  const eng = readFileSync(ENGINE_SRC, 'utf8')

  const cfgNames = exportNames(cfg)
  const engNames = exportNames(eng)
  if (!cfgNames.length || !engNames.length) throw new Error('没找到导出声明，源文件结构变了？')

  const cfgBody = stripExport(cfg)

  const engBody = eng
    .split('\n')
    .map((line) => {
      if (line.startsWith('import ')) {
        const m = line.match(/^import \{([^}]*)\} from '\.\.\/config\.js'/)
        if (!m) throw new Error(`engine.js 出现了没见过的 import：${line}`)
        const names = m[1]
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .join(', ')
        return `const { ${names} } = CFG`
      }
      if (line.startsWith('export ')) return line.slice('export '.length)
      return line
    })
    .join('\n')

  const banner = `/* 自动生成，请勿手改。源文件：src/config.js + src/core/engine.js
 * 重新生成：node tools/bundle-rules.mjs
 * 用途：Go 服务端（web/server）用 goja 加载这份脚本，跑与浏览器完全相同的规则。 */
`
  return `${banner}(function () {
'use strict'
var CFG = (function () {
${cfgBody}
return { ${cfgNames.join(', ')} }
})()
${engBody}
globalThis.RULES = { ${engNames.join(', ')} }
})()
`
}

const code = bundle()

if (checkMode) {
  const old = existsSync(OUT) ? readFileSync(OUT, 'utf8') : ''
  if (old !== code) {
    console.error('❌ 规则 bundle 不是最新的：src/config.js 或 src/core/engine.js 改过，但没重新生成')
    console.error('   修复：node tools/bundle-rules.mjs')
    process.exit(1)
  }
  console.log(`✅ 规则 bundle 最新（${(code.length / 1024).toFixed(1)} KB）`)
} else {
  mkdirSync(dirname(OUT), { recursive: true })
  writeFileSync(OUT, code)
  console.log(`✅ 已生成 ${OUT.replace(ROOT + '/', '')}（${(code.length / 1024).toFixed(1)} KB）`)
}
