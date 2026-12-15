# dsh-plugins（DSH 插件汇总仓）

DSH 的 7 个插件各自独立成仓，本仓只做三件事：**清单**、**门禁**、**同步**。插件源码不在本仓里，所以本仓体积小、克隆快。

## 一条命令拉齐

```powershell
git clone https://github.com/zhuoxiaoshuai/dsh-plugins.git
cd dsh-plugins
node scripts/sync-plugins.mjs
```

- 目录缺失 → 按 `projects.json` 里的 `repo.remote` + `repo.ref` 执行 `git clone --single-branch`。
- 目录已存在 → `git fetch` 并报告「领先 / 落后 / 最新」，不动工作区。
- `--pull`：干净且落后时才 fast-forward。
- `--check`：只报告，不 clone、不 merge（已有仓库仍会 `git fetch` 更新远端引用）。
- `--only api-workbench,workset`：只处理指定项。

未配置远端的项会显示 `[SKIP]` 并给出原因，不会中断其它项。

## 目录与职责

```
projects.json              子项目清单（名称、包管理器、出包脚本、repo、同步开关）
scripts/verify-projects.mjs 门禁：目录/包名/依赖/锁/出包/授权/根目录护栏
scripts/sync-plugins.mjs    同步：clone 缺失、fetch 现状
docs/                      跨插件方案与记录
dsh-*                      各插件仓，独立 git、独立锁、独立 node_modules（本仓不跟踪）
```

## 门禁

```powershell
node scripts/verify-projects.mjs            # 0 失败才继续
node scripts/verify-projects.mjs --list     # 各子项目最新安装包
node scripts/verify-projects.mjs --require-tgz  # 发版/安装前，缺包算失败
```

门禁同时守住根目录：出现 `package.json`、`pnpm-workspace.yaml`、`node_modules`、`lerna.json`、`rush.json`、`.gitmodules` 任一即失败。**本仓不是 workspace**：插件各自带锁与依赖树，混进 workspace 会破坏 peer 契约与 tgz 打包。

## 授权

各插件统一 Apache-2.0，版权人 刘帅卓；每个仓自带 `LICENSE`、`NOTICE`，含第三方内容的仓另有 `THIRD_PARTY_NOTICES.md`。商标不在许可范围内。

## 单独使用某个插件

```powershell
git clone https://github.com/zhuoxiaoshuai/dsh-remote-exec.git
cd dsh-remote-exec
pnpm install && pnpm run check && pnpm run pack:tgz
dsh plugin --profile web add .\dsh-remote-exec-*.tgz
```

安装前关闭 DSH Desktop，装完重启才会出现页签。
