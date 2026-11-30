# 技能格式（format 2）

状态：**已实现**。核心在 `packages/skills/`，MindLink 的运行时适配在 `apps/workbench/src/skills/`，内置内容在
`skills/`。本文取代旧的积木格式（MindLink#5）；旧格式的 `BLOCK.md` / `WORKFLOW.md`、旧的四个级别名和
format 1 仍然可以读，但新内容一律写 `SKILL.md` 和 format 2。

依据：MindLink 产品规格（SAIR-club/Episteme#65）第 1.2 节 D7、D8，第 2.4、2.5 节；Anthropic Agent Skills 的
`SKILL.md` 约定（YAML frontmatter + 正文 + 按需读取的附件）。

## 1. 总览：五个级别

技能是**声明式内容**，不是代码。一个技能就是一个目录，主文件固定叫 `SKILL.md`。级别只决定它能引用什么。

| 级别（`level`） | 秩 | 是什么 | 可以 `uses` |
| --------------- | -- | ------ | ----------- |
| `action` 动作 | 1 | 最小的教学动作 | — |
| `technique` 技巧 | 2 | 在动作之上组成一个可复用的做法 | `action` |
| `lesson` 学习环节 | 3 | 一次完整的学习环节，有结果字段 | `action`、`technique` |
| `module` 模块 | 4 | 几个学习环节组成的可复用片段 | `lesson` |
| `flow` 流程 | 5 | 一次学习的安排 | `lesson`、`module` |

规则只有一条：**引用目标的秩必须严格小于引用者的秩，并且在该级别允许的列表里**。所以 `flow` 不能直接
`uses` 一个 `action`；要先把动作包装成 `lesson` 或 `module`。同级引用和反向引用都报 `level-not-lower`。

工具不是技能，不参与级别比较。只有 `action`、`technique`、`lesson` 可以声明 `tools`。

用户组合学习工作流的方式，就是写一个 `flow`：`uses` 一串 `lesson` / `module`，可以给每一步设强度、
参数、`optional`，也可以引用模块并用 `overrides` 调整模块里的某一步。所有级别都是普通内容，用户可以把
自己的流程保存成普通技能。

## 2. 目录结构

```text
skills/
├── <name>/
│   ├── SKILL.md         主文件：YAML frontmatter + 正文
│   ├── references/      可选。按需读取的资料，只放 .md
│   └── examples/        可选。教学技能的示例对话，同时是测试数据，只放 .md
```

- 目录名就是技能的 `name`；两者必须一致（`dir-name-mismatch`）。
- `references/`、`examples/` 下不能有子目录。文件名只能有小写字母、数字、`-`，以 `.md` 结尾。
- 文本一律 UTF-8、不带 BOM、换行 `\n`（读入时 `\r\n` 会规整）。
- 目录里出现脚本或其它文件报 `forbidden-file`：技能只当文本读，从不执行。
- 内置技能平铺在根目录 `skills/<name>/`。检查命令是 `pnpm modules:check`，运行
  `apps/workbench/dist/skills/check-library.js`。
- 课程技能和用户技能存在场景记录里，记录内容是“路径 → 文本”的映射，走同一个解析器。

## 3. Frontmatter

### 3.1 通用字段

所有技能都有。未知字段报 `unknown-field`，不静默忽略。

| 字段 | 类型 | 必填 | 说明 |
| ---- | ---- | ---- | ---- |
| `format` | 整数 | 是 | 本版本写 `2` |
| `name` | 字符串 | 是 | `^[a-z][a-z0-9-]{0,63}$`，必须等于目录名；旧文件写 `id` 也可以 |
| `level` | 枚举 | 是 | `action` / `technique` / `lesson` / `module` / `flow` |
| `title` | 字符串 | 是 | 1–40 个字符，单行 |
| `description` | 字符串 | 是 | 1–200 个字符，单行；写“做什么、什么时候用”。旧文件写 `summary` 也可以 |
| `origin` | 字符串 | 否 | 复制来源，例如 `builtin:guide` |
| `origin_digest` | 字符串 | 否 | `sha256:` 加 64 位小写十六进制；有它必须同时有 `origin` |
| `play` | 映射 | 否 | 交互式应用怎么播放这个技能，见第 7 节 |

### 3.2 各级别的字段

| 字段 | `action` | `technique` | `lesson` | `module` | `flow` |
| ---- | -------- | ----------- | -------- | -------- | ------ |
| `dimensions` | 可选 | 可选 | 必填（可为 `[]`） | — | — |
| `intensities` | 必填 | 必填 | 必填 | — | — |
| `tools` | 可选 | 可选 | 可选 | — | — |
| `params` | 可选 | 可选 | 可选 | — | — |
| `uses` | — | 必填 | 可选 | 必填 | 必填 |
| `result` | — | — | 必填（可为 `{}`） | — | — |
| `cost` | — | — | 必填 | — | — |
| `orchestration` | — | — | — | — | 必填 |

- `dimensions` 写这个技能主要推动的学习维度。不推动维度的写 `[]`。
- `intensities` 取自 `tell` / `hint` / `ask`，非空、不重复；第一个是默认强度。
- `cost` 是 `low` / `medium` / `high`，精简模式据此跳过高成本步骤。
- `orchestration` 是 `fixed`（按顺序）或 `agent`（`uses` 是候选，由引擎排序）。
- 旧的四个级别名仍可读：`primitive` → `action`，`activity` → `lesson`，`fragment` → `module`，
  `workflow` → `flow`。

### 3.3 结果字段（`result`）

`result` 是“字段名 → 声明”的映射，只出现在 `lesson` 上。字段名规则 `^[a-z][a-z0-9_]{0,31}$`。

| `type` | 其它键 | 统计 |
| ------ | ------ | ---- |
| `enum` | `values`：非空、不重复的字符串列表 | 每个取值的次数和占比 |
| `boolean` | — | 为真的占比 |
| `integer` | `min`、`max`，`min ≤ max`，范围不超过 100 | 平均值和每个取值的次数 |

每个字段可以有 `required: true`，或 `required_when: { <另一个 enum 字段>: [取值, …] }`，二者只能有一个；
都不写就是可选。`label` 是显示用的中文名。第 1 版没有自由文本结果。

### 3.4 参数（`params`）

```yaml
params:
  max_questions: { type: integer, min: 2, max: 5, default: 3, label: 预测几个问题 }
```

参数名和结果字段名规则相同。类型只有 `enum`、`boolean`、`integer`；`default` 必填且必须合法。正文里用
`{{max_questions}}` 引用参数，返回给 agent 前替换成实际值。只做这一种替换，没有条件、循环或表达式。

## 4. 正文

正文由二级标题 `## ` 切分。小节标题必须完全匹配，区分大小写；每个小节最多一次、不能为空。

### 4.1 教学技能（`action` / `technique` / `lesson`）

| 小节 | 何时需要 | 内容 |
| ---- | -------- | ---- |
| `## 通用` | 可选 | 三档都适用的说明 |
| `## tell` | `intensities` 有 `tell` 时必有 | 直接讲怎么做 |
| `## hint` | `intensities` 有 `hint` 时必有 | 给线索、不给结论 |
| `## ask` | `intensities` 有 `ask` 时必有 | 只提问，不给答案 |
| `## 结果` | `lesson` 的 `result` 非空时必有 | 每个结果字段怎么填 |
| `## 结束条件` | 必有 | 什么时候算这一步做完 |

每一档都写成完整、可单独执行的说明；agent 只看得到当前强度那一节。`##` 之前只能有一级标题和空行。

### 4.2 组合技能（`module` / `flow`）

| 小节 | 何时需要 | 内容 |
| ---- | -------- | ---- |
| `## 说明` | 可选 | 给人看的介绍 |
| `## 编排说明` | `orchestration: agent` 时必有，否则不允许 | 告诉 agent 怎么在候选之间取舍 |

### 4.3 附件和示例

- 正文用相对链接指向附件：`[同课卡点怎么用](references/hotspots.md)`。附件必须存在、只能从主文件链接、
  不能写 `..` 或绝对路径；`references/` 里的每个文件都必须被链接到。
- `examples/` 不从正文链接。教学技能每一档至少一份示例；内置技能缺示例报 `example-missing`。
- 示例的 frontmatter 只有 `intensity`、`params`、`result`；正文是 `### learner` / `### agent` /
  `### tool <工具名>` 的对话。`lesson` 的示例必须写 `result`。

## 5. 引用与步骤

`uses`（旧文件写 `steps`）是步骤列表：

```yaml
uses:
  - use: goal
  - id: check
    use: retell-check
    optional: true
    intensity: hint
    params: { count: 3 }
```

| 键 | 说明 |
| -- | ---- |
| `use` | 必填。写 `name`、`builtin:name`、`course:name` 或 `user:name`；不加前缀只指内置 |
| `id` | 可选，默认等于引用的名字部分；同一步骤列表里不能重复 |
| `intensity` | 可选，只能写在 `module` / `flow` 的步骤上，必须在目标支持的强度里 |
| `params` | 可选，键必须是目标声明的参数，值必须合法 |
| `overrides` | 只能用在引用 `module` 的步骤上：按模块里的步骤 id 调整 `intensity` / `params` |
| `optional` | 可选，默认 `false`；agent 可以视情况跳过 |

计划把 `flow` 和 `module` 展开成扁平的 `lesson` 列表。步骤路径是从流程到这一步的 id 用 `.` 连起来，
例如模块步骤 `learn` 里的 `guide` 是 `learn.guide`。步骤路径用于调整、报告结果和统计。

## 6. 来源与可见性

| 来源 | 完整 id | 谁能看到 | 可以引用 |
| ---- | ------- | -------- | -------- |
| `builtin` | `builtin:guide` | 所有人 | 只有内置 |
| `course` | `course:hotspot-drill` | 同课的人 | 课程和内置 |
| `user` | `user:my-guide` | 只有自己 | 三者都可以 |

- 文件里的 `name` 不带来源；来源由加载位置决定。
- 同一来源里 `name` 重复报 `duplicate-id`；课程和用户技能不能使用内置技能的名字（`shadows-builtin`）。
- 课程技能不能引用用户技能（`source-not-visible`），因为同学看不到。
- 定制内置技能的做法是复制一份成 `user:my-guide`，用 `origin` / `origin_digest` 记录来源；不维护继承。

## 7. `play`：交互式应用的播放信息

`play` 是可选的呈现信息；不播放技能的应用忽略它。它有两种形状。

教学技能（`action` / `technique` / `lesson`）的一段：

```yaml
play:
  interaction: dialog        # tell / dialog / practice / report
  weight: 2                  # 这一段在所在单元里的时间份额
  instruction: 学习者刚说了自己的理解……
  opening: 先别看材料，用你自己的话说说“{focus}”是怎么回事。
  max_rounds: 3
  kinds: [choice, cloze]
```

流程（`flow`）的整体布局：

```yaml
play:
  interaction: flow
  opening: [overview]
  per_focus: [explain, check]
  closing: [summary]
  minutes_per_focus: 15
  skips_understood: true
```

`play` 里的引用写成技能名，由播放它的应用按注册表解析。其它键报 `unknown-field`。

## 8. 格式版本与兼容

- 新内容写 `format: 2`、`SKILL.md`、五个级别名。
- format 1、`BLOCK.md` / `WORKFLOW.md`、旧级别名仍然可读；读写都以 `SKILL.md` 为准。
- 格式号比本版本新报 `format-too-new`。内置技能不是最新格式时 `pnpm modules:check` 报 `format-outdated`。
- 每次改格式都升格式号，并加 `migrate(from N to N+1)`；课程和用户技能在内存里迁移，内置技能在同一个 PR 里
  改写成新格式。

## 9. 校验

`checkSkills(inputs, vocabulary, options)` 是纯函数，返回 `{ registry, issues }`。问题以值返回，不抛出；
一次尽量报出全部问题。错误带 `code`、`file`（例如 `builtin:guide/SKILL.md`）、`line`、`column`、中文
`message`，以及涉及其它位置时的 `related`。

主要错误码：

| 组 | 代码 |
| -- | ---- |
| 文件 | `missing-main-file`、`both-main-files`、`forbidden-file`、`file-too-large`、`encoding`、`dir-name-mismatch` |
| frontmatter | `frontmatter-missing`、`frontmatter-syntax`、`unknown-field`、`field-not-allowed`、`missing-field`、`field-type`、`field-format`、`level-file-mismatch` |
| 版本 | `format-too-new`、`format-unsupported`、`format-outdated` |
| 词汇与引用 | `unknown-dimension`、`unknown-tool`、`unknown-source`、`unknown-skill`、`source-not-visible`、`level-not-lower`、`cycle` |
| 强度 | `unknown-intensity`、`intensity-not-supported`、`intensity-not-covered`、`intensity-section-missing`、`intensity-section-extra` |
| 正文 | `unknown-section`、`duplicate-section`、`section-missing`、`section-not-allowed`、`section-empty`、`content-before-section`、`unknown-param-ref`、`broken-link`、`unlinked-reference`、`nested-reference-link` |
| 步骤与结果 | `duplicate-step-id`、`unknown-override-step`、`unknown-param`、`param-value`、`param-default`、`result-field`、`required-when` |
| 示例 | `example-format`、`example-intensity`、`example-result`、`example-tool`、`example-missing` |
| 注册表 | `duplicate-id`、`shadows-builtin` |

有问题的技能不注册；引用它的技能会得到 `unknown-skill`，消息说明“存在但未通过校验”。

## 10. 完整例子

- 动作：`skills/predict-questions/SKILL.md`、`skills/retell-check/SKILL.md`
- 学习环节：`skills/guide/SKILL.md`、`skills/diagnose/SKILL.md`
- 流程：`skills/speedrun/SKILL.md`

`speedrun` 的 `uses` 依次是 `goal`、`diagnose`、`map`（`intensity: tell`）、`explain`（`intensity: tell`）、
`guide`（`intensity: hint`）、`recall`、`distill`。展开后的计划、每一步的强度和来源、结果统计都按第 5 节
的步骤路径工作。

## 11. 与旧积木格式的对应

| 旧积木 | 新技能 |
| ------ | ------ |
| `primitive` / `BLOCK.md` | `action` / `SKILL.md` |
| `activity` / `BLOCK.md` | `lesson` / `SKILL.md` |
| `fragment` / `WORKFLOW.md` | `module` / `SKILL.md` |
| `workflow` / `WORKFLOW.md` | `flow` / `SKILL.md` |
| `id` / `summary` / `steps` | `name` / `description` / `uses`（旧写法仍可读） |
| `apps/mindlink/src/blocks/` | `packages/skills/` + `apps/workbench/src/skills/` |
| `apps/mindlink/blocks/<id>/` | `skills/<id>/` |
| `workflow_next` / `workflow_report` / `block_read` | `workflow_next` / `workflow_report` / `skill_read` |

`technique` 是新增的一级：当一个做法只组合动作、但还没有完整到能声明结果时用它。现有的内置内容还是
`action` / `lesson` / `flow`；以后新增的复用做法可以落在 `technique`，不必都做成 `lesson`。
