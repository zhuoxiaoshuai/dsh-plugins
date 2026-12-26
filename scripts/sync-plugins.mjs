#!/usr/bin/env node
/**
 * 汇总仓同步：按 projects.json 的 repo 配置补齐子项目。
 *
 * 用法：
 *   node scripts/sync-plugins.mjs             # 缺失则 clone，已有则 fetch 并报告落后/领先
 *   node scripts/sync-plugins.mjs --check     # 只报告，不动磁盘
 *   node scripts/sync-plugins.mjs --pull      # 干净且落后时 fast-forward 到 origin/<ref>
 *   node scripts/sync-plugins.mjs --only api-workbench,workset
 *
 * 退出码：0 = 无失败；1 = 有 clone/fetch 失败或目录不是 git 仓。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const ARGS = process.argv.slice(2)
const CHECK = ARGS.includes('--check')
const PULL = ARGS.includes('--pull')
const onlyEq = ARGS.find((a) => a.startsWith('--only='))
const onlyIdx = ARGS.indexOf('--only')
const onlyRaw = onlyEq ? onlyEq.slice('--only='.length) : onlyIdx >= 0 ? ARGS[onlyIdx + 1] ?? '' : ''
const ONLY = onlyRaw ? new Set(onlyRaw.split(',').map((s) => s.trim()).filter(Boolean)) : null

const git = (args, cwd) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

/** .gitmodules 中登记的子仓路径集合；没有登记时为空集。 */
function readSubmodulePaths() {
  const paths = new Set()
  if (!existsSync(join(ROOT, '.gitmodules'))) return paths
  try {
    const out = git(['config', '-f', '.gitmodules', '--get-regexp', '^submodule\\..*\\.path$'], ROOT)
    for (const line of out.split(/\r?\n/).filter(Boolean)) {
      const sp = line.trim().indexOf(' ')
      if (sp >= 0) paths.add(line.trim().slice(sp + 1).trim())
    }
  } catch {
    // 没有子仓登记时按空集处理
  }
  return paths
}

const targets = []
const manifest = JSON.parse(readFileSync(join(ROOT, 'projects.json'), 'utf8').replace(/^\uFEFF/, ''))
const submodules = readSubmodulePaths()
for (const p of manifest.subprojects ?? []) targets.push({ ...p, role: 'plugin' })
for (const t of manifest.tooling ?? []) targets.push({ ...t, role: 'tooling' })

const results = []
let failures = 0

for (const t of targets) {
  const id = t.id
  if (ONLY && !ONLY.has(id)) continue
  const repo = t.repo ?? {}
  const dir = join(ROOT, t.dir)

  if (!repo.sync || !repo.remote) {
    results.push({ id, state: 'skip', detail: repo.note ?? '未配置远端' })
    continue
  }
  if (!existsSync(dir) || (submodules.has(t.dir) && !existsSync(join(dir, '.git')))) {
    if (CHECK) {
      results.push({ id, state: 'would-clone', detail: `${repo.remote}#${repo.ref}${submodules.has(t.dir) ? '（submodule）' : ''}` })
      continue
    }
    try {
      if (submodules.has(t.dir)) {
        git(['submodule', 'update', '--init', '--', t.dir], ROOT)
        results.push({ id, state: 'cloned', detail: `${repo.ref}（submodule）` })
      } else {
        git(['clone', '--branch', repo.ref, '--single-branch', repo.remote, t.dir], ROOT)
        results.push({ id, state: 'cloned', detail: `${repo.ref}` })
      }
    } catch (e) {
      failures++
      results.push({ id, state: 'fail', detail: `${submodules.has(t.dir) ? 'submodule update' : 'clone'} 失败：${String(e.stderr ?? e.message).trim().split('\n')[0]}` })
    }
    continue
  }
  if (!existsSync(join(dir, '.git'))) {
    failures++
    results.push({ id, state: 'fail', detail: '目录存在但不是 git 仓' })
    continue
  }
  try {
    const cur = git(['branch', '--show-current'], dir) || '(detached)'
    git(['fetch', '--prune', 'origin'], dir)
    const counts = git(['rev-list', '--left-right', '--count', `HEAD...origin/${repo.ref}`], dir).split(/\s+/)
    const ahead = Number(counts[0] ?? 0)
    const behind = Number(counts[1] ?? 0)
    const dirty = git(['status', '--porcelain'], dir).length > 0
    if (behind > 0 && PULL && !dirty) {
      git(['merge', '--ff-only', `origin/${repo.ref}`], dir)
      results.push({ id, state: 'pulled', detail: `${cur} → origin/${repo.ref}，${behind} 个提交` })
    } else {
      const note = []
      if (ahead) note.push(`本地领先 ${ahead}`)
      if (behind) note.push(`落后 ${behind}`)
      if (!ahead && !behind) note.push('已是最新')
      if (dirty) note.push('工作区有未提交改动')
      results.push({ id, state: behind ? 'behind' : 'ok', detail: `${cur} · ${note.join('，')}` })
    }
  } catch (e) {
    failures++
    results.push({ id, state: 'fail', detail: `fetch 失败：${String(e.stderr ?? e.message).trim().split('\n')[0]}` })
  }
}

const tag = { ok: '[ OK ]', cloned: '[NEW ]', pulled: '[PULL]', behind: '[BEHN]', skip: '[SKIP]', 'would-clone': '[DRY ]', fail: '[FAIL]' }
for (const r of results) console.log(`${tag[r.state] ?? '[    ]'} ${r.id.padEnd(16)} ${r.detail}`)
const n = (s) => results.filter((r) => r.state === s).length
console.log('')
console.log(`${results.length} 项：新建 ${n('cloned')} / 更新 ${n('pulled')} / 落后 ${n('behind')} / 最新 ${n('ok')} / 跳过 ${n('skip')} / 失败 ${n('fail')}`)
process.exit(failures > 0 ? 1 : 0)
