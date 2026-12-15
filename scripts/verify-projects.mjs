#!/usr/bin/env node
/**
 * 主项目门禁：校验子项目是否仍满足「可独立构建、可独立安装」。
 *
 * 用法：
 *   node scripts/verify-projects.mjs              # 全量校验
 *   node scripts/verify-projects.mjs --list       # 列出各子项目最新安装包
 *   node scripts/verify-projects.mjs --json       # 机器可读
 *   node scripts/verify-projects.mjs --require-tgz # 缺包或版本不一致均失败（发版/安装前用）
 *
 * 退出码：0 = 无 FAIL；1 = 有 FAIL。
 * 不写任何文件，只读。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const MANIFEST = join(ROOT, 'projects.json')

const ARGS = new Set(process.argv.slice(2))
const AS_JSON = ARGS.has('--json')
const LIST_ONLY = ARGS.has('--list')
const REQUIRE_TGZ = ARGS.has('--require-tgz')

/** 构建期共享件：允许跨项目引用，不算子项目耦合。 */
const SHARED_BUILD_OK = new Set(['dsh-plugin-kit'])

/** v1 主项目不得出现的文件：workspace 会毁掉独立安装。 */
const FORBIDDEN_AT_ROOT = [
  ['package.json', '根 package.json 会把子项目拉平成一个依赖树'],
  ['pnpm-workspace.yaml', 'workspace 会让 vendored tgz 变软链，pack 后缺包'],
  ['pnpm-lock.yaml', '根锁文件说明根目录参与了安装'],
  ['package-lock.json', '根锁文件说明根目录参与了安装'],
  ['node_modules', '根 node_modules 说明发生了 hoist'],
  ['lerna.json', 'lerna 会把子项目变成 workspace 包'],
  ['rush.json', 'rush 会把子项目变成 workspace 包'],
]

const results = []
const pass = (id, check, msg) => results.push({ level: 'ok', id, check, msg })
const warn = (id, check, msg) => results.push({ level: 'warn', id, check, msg })
const fail = (id, check, msg) => results.push({ level: 'fail', id, check, msg })

function readJson(file) {
  const raw = readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
  return JSON.parse(raw)
}

function globToRegExp(glob) {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
  return new RegExp(`^${escaped}$`)
}

function latestTgz(dirAbs, glob) {
  if (!existsSync(dirAbs)) return null
  const re = globToRegExp(glob)
  let best = null
  for (const f of readdirSync(dirAbs)) {
    if (!re.test(f)) continue
    const abs = join(dirAbs, f)
    let st
    try {
      st = statSync(abs)
    } catch {
      continue
    }
    if (!st.isFile()) continue
    if (!best || st.mtimeMs > best.mtimeMs) best = { file: f, abs, mtimeMs: st.mtimeMs, size: st.size }
  }
  return best
}

function checkRoot(DIRS) {
  for (const [name, why] of FORBIDDEN_AT_ROOT) {
    if (existsSync(join(ROOT, name))) fail('root', 'workspace', `${name} 存在：${why}`)
  }
  if (existsSync(join(ROOT, '.gitmodules'))) {
    fail('root', 'git', '.gitmodules 存在，子项目已被当作 submodule 接管')
  }

  // 根仓只跟踪清单/脚本/文档，子项目目录必须被忽略，否则会以 gitlink 形式入库
  if (existsSync(join(ROOT, '.git'))) {
    pass('root', 'git', '根仓存在（只放清单、门禁、同步）')
    const ignore = existsSync(join(ROOT, '.gitignore')) ? readFileSync(join(ROOT, '.gitignore'), 'utf8') : ''
    const missing = DIRS.filter((d) => !new RegExp(`^/${d}/?$`, 'm').test(ignore))
    if (missing.length) fail('root', 'git', `.gitignore 未忽略子项目目录：${missing.join(', ')}`)
    else pass('root', 'git', `已忽略 ${DIRS.length} 个子项目目录`)
    try {
      const links = execFileSync('git', ['ls-files', '-s'], { cwd: ROOT, encoding: 'utf8' })
        .split('\n')
        .filter((l) => l.startsWith('160000'))
      if (links.length) fail('root', 'git', `根仓已跟踪 gitlink：${links.length} 个`)
      else pass('root', 'git', '根仓无 gitlink / submodule')
    } catch {
      warn('root', 'git', '无法读取根仓索引')
    }
  } else {
    warn('root', 'git', '根目录还不是 git 仓，clone 后无法还原清单与脚本')
  }
}

function checkProject(p) {
  const id = p.id
  const dirAbs = join(ROOT, p.dir)

  if (!existsSync(dirAbs)) return fail(id, 'dir', `目录不存在：${p.dir}`)

  const pkgPath = join(dirAbs, 'package.json')
  if (!existsSync(pkgPath)) return fail(id, 'package', '缺少 package.json')

  let pkg
  try {
    pkg = readJson(pkgPath)
  } catch (e) {
    return fail(id, 'package', `package.json 解析失败：${e.message}`)
  }

  if (pkg.name !== p.name) fail(id, 'name', `package.json name=${pkg.name}，清单期望 ${p.name}`)
  else pass(id, 'package', `${pkg.name}@${pkg.version}`)

  // 子项目之间零耦合
  let siblingHits = 0
  for (const section of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    const deps = pkg[section] ?? {}
    for (const key of Object.keys(deps)) {
      if (!key.startsWith('dsh-')) continue
      if (key === pkg.name || SHARED_BUILD_OK.has(key)) continue
      siblingHits++
      fail(id, 'sibling', `${section}.${key}=${deps[key]} 引用了另一个子项目`)
    }
  }
  if (!siblingHits) pass(id, 'sibling', '无跨子项目依赖')

  // 独立锁文件
  const wantedLock = p.pm === 'pnpm' ? 'pnpm-lock.yaml' : 'package-lock.json'
  const otherLock = p.pm === 'pnpm' ? 'package-lock.json' : 'pnpm-lock.yaml'
  if (!existsSync(join(dirAbs, wantedLock))) fail(id, 'lock', `缺少 ${wantedLock}（pm=${p.pm}）`)
  else pass(id, 'lock', wantedLock)
  if (existsSync(join(dirAbs, otherLock))) warn(id, 'lock', `同时存在 ${otherLock}，两套锁易漂移`)
  const wsFile = join(dirAbs, 'pnpm-workspace.yaml')
  if (existsSync(wsFile)) {
    const text = readFileSync(wsFile, 'utf8')
    if (/^packages\s*:/m.test(text)) fail(id, 'lock', 'pnpm-workspace.yaml 声明了 packages：子项目被 workspace 化')
    else pass(id, 'lock', 'pnpm-workspace.yaml 仅配置覆盖，未声明 packages')
  }
  for (const ws of ['lerna.json', 'rush.json']) {
    if (existsSync(join(dirAbs, ws))) fail(id, 'lock', `${ws} 存在：子项目被 workspace 化`)
  }
  if (!existsSync(join(dirAbs, 'node_modules'))) warn(id, 'install', 'node_modules 缺失，需先安装依赖')

  // 可单独产出安装包
  const scripts = pkg.scripts ?? {}
  if (!scripts[p.pack]) fail(id, 'pack', `脚本 ${p.pack} 缺失`)
  else pass(id, 'pack', p.pack)
  if (!scripts.check) warn(id, 'pack', '没有 check 脚本，改动缺少统一门禁')
  if (scripts.prepack && p.pack !== 'prepack') pass(id, 'pack', 'prepack 存在，npm pack 会先构建')

  // 授权声明：口径统一为 Apache-2.0，且随包分发
  if (pkg.license !== 'Apache-2.0') fail(id, 'license', `package.json license=${pkg.license ?? '(无)'}，期望 Apache-2.0`)
  else pass(id, 'license', 'Apache-2.0')
  for (const doc of ['LICENSE', 'NOTICE']) {
    if (existsSync(join(dirAbs, doc))) pass(id, 'license', `${doc} 存在`)
    else fail(id, 'license', `缺少 ${doc}`)
  }
  const files = pkg.files ?? []
  for (const doc of ['LICENSE', 'NOTICE']) {
    if (!files.length || files.some((f) => f === doc)) pass(id, 'license', `${doc} 在 files 白名单`)
    else fail(id, 'license', `${doc} 未进 files，打包会丢`)
  }

  // 安装包与源码版本一致
  const tgz = latestTgz(dirAbs, p.entryGlob)
  if (!tgz) {
    const msg = `没有 ${p.entryGlob}，需先执行 ${p.pack}`
    if (REQUIRE_TGZ) fail(id, 'artifact', msg)
    else warn(id, 'artifact', msg)
    return
  }
  const version = tgz.file.startsWith(`${pkg.name}-`) && tgz.file.endsWith('.tgz')
    ? tgz.file.slice(pkg.name.length + 1, -4)
    : null
  const sizeMb = (tgz.size / 1048576).toFixed(2)
  if (version === pkg.version) pass(id, 'artifact', `${tgz.file}（${sizeMb} MB，与源码同版本）`)
  else {
    const reportMismatch = REQUIRE_TGZ ? fail : warn
    reportMismatch(id, 'artifact', `${tgz.file}（${sizeMb} MB）版本 ${version} 与源码 ${pkg.version} 不一致，安装前需重新打包`)
  }
}

function main() {
  if (!existsSync(MANIFEST)) {
    console.error(`缺少清单：${MANIFEST}`)
    process.exit(1)
  }
  const manifest = readJson(MANIFEST)
  const subs = manifest.subprojects ?? []
  if (!subs.length) {
    console.error('清单里没有 subprojects')
    process.exit(1)
  }

  if (LIST_ONLY) {
    const rows = subs.map((p) => {
      const dirAbs = join(ROOT, p.dir)
      const pkgPath = join(dirAbs, 'package.json')
      const pkg = existsSync(pkgPath) ? readJson(pkgPath) : {}
      const tgz = latestTgz(dirAbs, p.entryGlob)
      return {
        id: p.id,
        name: pkg.name ?? p.name,
        source: pkg.version ?? '-',
        pm: p.pm,
        tgz: tgz ? tgz.file : '(none)',
        state: tgz && pkg.version && tgz.file.startsWith(`${pkg.name}-${pkg.version}.`) ? 'ok' : 'stale',
      }
    })
    if (AS_JSON) console.log(JSON.stringify({ root: ROOT, rows }, null, 2))
    else {
      for (const r of rows) console.log(`${r.id.padEnd(14)} ${r.name.padEnd(22)} ${String(r.source).padEnd(20)} ${r.pm.padEnd(5)} ${r.state.padEnd(6)} ${r.tgz}`)
    }
    process.exit(0)
  }

  checkRoot(subs.map((p) => p.dir))
  for (const p of subs) checkProject(p)

  const summary = {
    projects: subs.length,
    checks: results.length,
    ok: results.filter((r) => r.level === 'ok').length,
    warn: results.filter((r) => r.level === 'warn').length,
    fail: results.filter((r) => r.level === 'fail').length,
  }

  if (AS_JSON) {
    console.log(JSON.stringify({ root: ROOT, summary, results }, null, 2))
  } else {
    const tag = { ok: '[ OK ]', warn: '[WARN]', fail: '[FAIL]' }
    for (const r of results) console.log(`${tag[r.level]} ${r.id.padEnd(14)} ${r.check.padEnd(9)} ${r.msg}`)
    console.log('')
    console.log(`${summary.projects} 个子项目 · ${summary.checks} 项检查：${summary.ok} 通过 / ${summary.warn} 警告 / ${summary.fail} 失败`)
  }

  process.exit(summary.fail > 0 ? 1 : 0)
}

main()

