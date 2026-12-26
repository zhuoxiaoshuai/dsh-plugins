# dsh-plugins（DSH 插件汇总仓）

DSH 的插件各自独立成仓（当前清单 7 个 + 插件模板仓）。本仓负责**清单**、**门禁**、**同步**；清单中的 7 个插件仓与 `dsh-plugin-template` 已全部作为 **git submodule 子仓**挂在父仓，GitHub 页面可直接点开（`dsh-api-workbench` 需仓库公开后外部访客才可访问）。插件源码不在本仓里，所以本仓体积小、克隆快。

## 一条命令拉齐

```powershell
git clone --recurse-submodules https://github.com/zhuoxiaoshuai/dsh-plugins.git
cd dsh-plugins
node scripts/sync-plugins.mjs
```

- 子仓（submodule）目录缺失或为空 → `git submodule update --init -- <目录>`，还原到父仓锁定的提交。
- 未挂载为子仓的目录缺失 → 按 `projects.json` 里的 `repo.remote` + `repo.ref` 执行 `git clone --single-branch`。
- 目录已存在 → `git fetch` 并报告「领先 / 落后 / 最新」，不动工作区。
- `--pull`：干净且落后时才 fast-forward。
- `--check`：只报告，不 clone、不 merge（已有仓库仍会 `git fetch` 更新远端引用）。
- `--only api-workbench,workset`：只处理指定项。

未配置远端的项会显示 `[SKIP]` 并给出原因，不会中断其它项。

## 目录与职责

```
projects.json              子项目清单（名称、包管理器、出包脚本、repo、同步开关）
scripts/verify-projects.mjs 门禁：目录/包名/依赖/锁/出包/授权/根目录护栏
scripts/sync-plugins.mjs    同步：子仓还原、clone 缺失、fetch 现状
docs/                      跨插件方案与记录
dsh-*                      各插件仓与模板仓：全部为 submodule（独立 git、独立锁、独立 node_modules）
```

## 已挂载子仓

| 子仓 | 定位 |
| --- | --- |
| [dsh-database](https://github.com/zhuoxiaoshuai/dsh-database) | 数据库工作台：10 类数据源 |
| [dsh-remote-exec](https://github.com/zhuoxiaoshuai/dsh-remote-exec) | 远程终端：SSH / Docker / 云容器 |
| [dsh-visualization](https://github.com/zhuoxiaoshuai/dsh-visualization) | 可视化：SVG/HTML 预览与 draw.io |
| [dsh-workset](https://github.com/zhuoxiaoshuai/dsh-workset) | 工作集：方案确认与执行记录 |
| [dsh-code-search](https://github.com/zhuoxiaoshuai/dsh-code-search) | 代码搜索：Zoekt 检索 |
| [dsh-api-workbench](https://github.com/zhuoxiaoshuai/dsh-api-workbench) | 接口工作台：Hoppscotch 集合与请求调试（仓库需公开后外部访客可访问） |
| [dsh-tool-search](https://github.com/Letter2025/dsh-tool-search) | 工具搜索：按需发现与 schema 折叠（第三方仓，MIT） |
| [dsh-plugin-template](https://github.com/zhuoxiaoshuai/dsh-plugin-template) | 插件模板与 dsh-plugin-kit |

## 门禁

```powershell
node scripts/verify-projects.mjs            # 0 失败才继续
node scripts/verify-projects.mjs --list     # 各子项目最新安装包
node scripts/verify-projects.mjs --require-tgz  # 发版/安装前，缺包算失败
```

门禁同时守住根目录：出现 `package.json`、`pnpm-workspace.yaml`、`node_modules`、`lerna.json`、`rush.json` 任一即失败；子仓须在 `.gitmodules` 登记并入库为 gitlink，未挂载为子仓的子项目目录仍须被 `.gitignore` 忽略。**本仓不是 workspace**：插件各自带锁与依赖树，混进 workspace 会破坏 peer 契约与 tgz 打包。

## 授权

自研插件统一 Apache-2.0，版权人 刘帅卓；每个仓自带 `LICENSE`、`NOTICE`，含第三方内容的仓另有 `THIRD_PARTY_NOTICES.md`。第三方仓 `dsh-tool-search` 保持原许可（MIT，版权人 Letter2025）。商标不在许可范围内。

## 单独使用某个插件

```powershell
git clone https://github.com/zhuoxiaoshuai/dsh-remote-exec.git
cd dsh-remote-exec
pnpm install && pnpm run check && pnpm run pack:tgz
dsh plugin --profile web add .\dsh-remote-exec-*.tgz
```

安装前关闭 DSH Desktop，装完重启才会出现页签。
