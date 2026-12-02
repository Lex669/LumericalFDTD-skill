# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## This is a multi-host skill plugin

This repository ships four **LumericalFDTD** skills for Claude Code, Codex CLI, and DeepSeek Harness.

| Skill | 用途 |
|-------|------|
| **lumerical-fdtd** | FDTD 全流程自动化 — 建模→仿真→分析→验收，端到端流水线 |
| **lumerical-fdtd-modeling** | FDTD 结构建模 — 几何、材料、光源、监视器，输出建模脚本 |
| **lumerical-fdtd-simulation** | FDTD 仿真执行 — 运行、自动debug、结果提取，输出 .fsp/.npz |
| **lumerical-fdtd-analysis** | FDTD 数据分析 — 读取 .npz、计算指标、绘图，输出 .png |

技能名必须是 **kebab-case**（`^[a-z0-9]+(?:-[a-z0-9]+)*$`）：这是 DeepSeek Harness 与 Claude Code 共同的命名约束，`LumericalFDTD` 这类驼峰名会被 DSH 直接跳过。目录名可以保留历史写法（`skills/LumericalFDTD/`），触发名以 `SKILL.md` frontmatter 的 `name` 为准。

| Claude Code 命令 | DeepSeek Harness 命令 | 说明 |
|------------------|----------------------|------|
| `/fdtd-model` | `/lumerical-fdtd-modeling` | 仅建模 |
| `/fdtd-simulate` | `/lumerical-fdtd-simulation` | 仅仿真 |
| `/fdtd-analyze` | `/lumerical-fdtd-analysis` | 仅分析 |
| `/fdtd-full` | `/lumerical-fdtd` | 全流程 |

DSH 通过 `/lumerical-fdtd` 等技能名加载技能正文。Claude Code 的命令定义位于 `commands/`。

**There is no build, lint, test suite, or traditional CI pipeline.** "Development" means editing skill files (`skills/*/SKILL.md`), command files (`commands/*.md`), and reference files (`skills/*/references/`). The only automated check is the website build: `node docs/scripts/build.mjs` (validates README install sections, changelog ↔ manifest version, template placeholders).

## Architecture

```
.claude-plugin/
  plugin.json                         # Claude Code 清单 — 注册所有 skills 和 commands
.codex-plugin/
  plugin.json                         # Codex CLI 清单 — 注册 skills/ 目录
package.json                          # DeepSeek Harness 清单 — dsh.bundle.patch 指向补丁
.dsh-plugin/
  cordis.patch.yml                    # 插入 id 为 lumerical-fdtd-skills 的插件行
  index.js                            # Host 插件 — 向 ctx.skills 注册只读 skill provider
  icon.svg                            # 插件页图标
  docs/DETAIL.md, docs/preview.svg    # detail 页（单张特性图）
locale/
  en.json, zh.json                    # 插件页标题、描述和详情路径
commands/
  fdtd-model.md                       # /fdtd-model 命令
  fdtd-simulate.md                    # /fdtd-simulate 命令
  fdtd-analyze.md                     # /fdtd-analyze 命令
  fdtd-full.md                        # /fdtd-full 命令
skills/
  LumericalFDTD/
    SKILL.md                          # FDTD 全流程 skill 定义（name: lumerical-fdtd）
    references/
      building-blocks.md              # 几何结构、光源、监视器、网格覆盖
      api-reference.md                # 会话管理、SimObject、数据传递、lumopt
      common-errors.md                # 已知 Lumerical API 陷阱（按错误类型分类）
      diffraction.md                  # 孔衍射、Airy环、近场/远场分析
    scripts/
      template.py                     # 仿真脚本骨架模板
    assets/                           # (预留)
  LumericalFDTD-modeling/
    SKILL.md                          # 建模 skill 定义（name: lumerical-fdtd-modeling）
  LumericalFDTD-simulation/
    SKILL.md                          # 仿真执行 skill 定义（name: lumerical-fdtd-simulation）
  LumericalFDTD-analysis/
    SKILL.md                          # 数据分析 skill 定义（name: lumerical-fdtd-analysis）
```

**How skills work on Claude Code / Codex CLI:**
1. `plugin.json` 的 `components.skills` 注册每个 skill 的路径
2. Host 启动时加载所有 skill 的 `name` + `description`（始终在上下文中）
3. 当用户请求匹配某个 skill 的 description 时，`Skill` 工具加载完整 `SKILL.md`
4. `SKILL.md` 中引用 `references/` 文件，模型按需读取（渐进披露）

**How commands work on Claude Code:**
1. `plugin.json` 的 `components.commands` 注册每个 command 的路径
2. 用户输入 `/fdtd-model` 等斜杠命令时加载对应 `.md` 文件
3. Command 文件引导模型调用对应的 skill

**How the plugin works on DeepSeek Harness:**
1. 根目录 `package.json` 声明 `dsh.bundle.patch`。GitHub 发布包包含插件入口、`skills/` 及配套资源，本地目录安装从仓库根目录链接。
2. `.dsh-plugin/cordis.patch.yml` 插入 `lumerical-fdtd-skills`，通过包的入口加载 `.dsh-plugin/index.js`。
3. `index.js` 用 `import.meta.url` 找到 `skills/`，在 `ctx.skills` 注册只读 provider。它发现各 `SKILL.md`、解析 frontmatter，并在每次调用时读取正文。
4. 会话可以看到 4 个 FDTD 技能。模型通过 `skill` 工具加载，用户可直接输入 `/lumerical-fdtd` 或相应的单阶段命令。

## Key Design Decisions

- **Simulation/analysis separation is mandatory.** Heavy FDTD runs go in `*_sim.py`; data processing and plotting go in `*_analysis.py`. The intermediate interface is `.npz` files. This lets users tweak plots without re-running simulations.
- **First-use environment probing.** Each session starts by probing the OS and locating the Lumerical Python interpreter (`python.exe` on Windows, `python` on Linux). Common paths are tried first; if none work, the user is asked.
- **Fixed directory structure per project.** Every simulation project must have `fsp/`, `data/`, `pic/` subdirectories. Analysis charts go in content-labeled per-run subfolders `pic/<label>_run_<NN>/` (one folder per analysis run; NN auto-increments per label). No output files in the root.
- **No `addmaterial` + `set("type",...)`.** Use built-in material name strings directly (e.g., `"SiO2 (Glass) - Palik"`, `"PEC (Perfect Electrical Conductor)"`). Several API methods have non-obvious names or don't exist — see `references/common-errors.md` for the full list.
- **Max 5 retries for error loop.** The simulation debug loop caps at 5 automatic retries. If all fail, escalate to user with a summary of attempts.
- **Skill granularity.** LumericalFDTD is split into 4 skills (full-pipeline + 3 phase-specific) so users can invoke only the phase they need without loading the full pipeline context.

## Common Operations

- **Editing FDTD full-pipeline skill:** Edit `skills/LumericalFDTD/SKILL.md`. The frontmatter `name` and `description` fields control when the skill triggers.
- **Editing phase-specific skills:** Edit `skills/LumericalFDTD-{modeling,simulation,analysis}/SKILL.md`.
- **Editing a command:** Edit `commands/fdtd-{model,simulate,analyze,full}.md`. Commands should be thin wrappers that delegate to skills.
- **Adding a new API quirk:** Add a row to the table in `skills/LumericalFDTD/references/common-errors.md`. Classify by type (语法/API/环境) and severity (阻塞/警告).
- **Adding a new geometry pattern:** Add a section to `skills/LumericalFDTD/references/building-blocks.md`. Update the TOC at the top.
- **Updating the FDTD template:** Edit `skills/LumericalFDTD/scripts/template.py`. Keep `__API_PATH__` and `__OUTPUT_DIR__` as placeholders.
- **Registering a new skill:** create `skills/<Name>/SKILL.md` with a kebab-case `name`; add an entry to `.claude-plugin/plugin.json` under `components.skills` for Claude Code; Codex CLI reads `skills/` automatically; DeepSeek Harness discovers it automatically through the bundle provider (visible in a new session).
- **Registering a new command:** Add an entry to `.claude-plugin/plugin.json` under `components.commands` and create the command `.md` file in `commands/`. DSH needs no command file — a user-invocable skill is already reachable as `/skill-name`.
- **Editing the DSH bundle.** Edit `.dsh-plugin/index.js`, `.dsh-plugin/icon.svg`, `.dsh-plugin/docs/`, or `locale/*.json`. For a directory install, reload the plugin after changing `index.js`.
- **Validating the bundle.** Run `npm pack --dry-run` at the repository root to inspect the package contents. Install it in DeepSeek Harness and check the four skills. Running a simulation requires a Lumerical FDTD installation and a valid license.
