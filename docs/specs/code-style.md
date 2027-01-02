# 代码规范与 Lint / Format（含提交钩子）

> 工具链：ESLint 9 + Prettier（TS/JS）· Ruff（Python）· rustfmt + clippy（Rust）· husky + lint-staged + commitlint

## 1. 总原则

1. **机器能管的一律交给机器**：格式问题零讨论，review 只关注设计与正确性。
2. **钩子报错就修，不要 `--no-verify` 绕过**。确属规则误报，调整配置并说明理由。
3. 保持轻量：规则集使用 `recommended` 档位，新增规则必须对应真实问题。

## 2. TypeScript / React

| 项     | 配置                                                                             | 文件                 |
| ------ | -------------------------------------------------------------------------------- | -------------------- |
| Lint   | ESLint 9 flat config：`@eslint/js` recommended + `typescript-eslint` recommended | `eslint.config.js`   |
| Format | Prettier：printWidth 100 / 双引号 / 分号 / 尾逗号 all                            | `.prettierrc.json`   |
| 严格度 | `strict: true` + `noUnusedLocals` + `noUnusedParameters`                         | 各包 `tsconfig.json` |

约定：

- 命名：变量/函数 `camelCase`，类型/组件 `PascalCase`，常量枚举对象大写蛇形（见 `@mochi/protocol`）。
- 事件协议常量必须从 `@mochi/protocol` 导入。
- React 组件一律函数式 + hooks；ESLint 不管格式，格式以 Prettier 为准。

## 3. Python

| 项       | 配置                                                                                                 | 位置                                |
| -------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Lint     | Ruff：E/W/F/I/UP/B/SIM/RUF，line-length 100，target py311；豁免 RUF001–003（中文注释天然含全角标点） | `server/pyproject.toml [tool.ruff]` |
| Format   | Ruff format（双引号、空格缩进）                                                                      | 同上                                |
| 导入排序 | isort 规则内置于 Ruff，`mochi_server` 为 first-party                                                 | 同上                                |

约定：

- 公共函数与 pydantic 模型字段须有完整类型标注。
- 边界数据（协议帧、配置、REST 请求/响应）使用 pydantic 模型校验。
- sidecar I/O 路径优先 `async`，避免阻塞事件循环。

## 4. 提交钩子（husky + lint-staged）

| 钩子         | 动作                                                                    | 涉及文件                             |
| ------------ | ----------------------------------------------------------------------- | ------------------------------------ |
| `pre-commit` | lint-staged：Prettier 格式化 → ESLint 修复                              | `*.{ts,tsx,js,mjs,json,md,yaml,yml}` |
| `pre-commit` | lint-staged：`uv run --project server ruff check --fix` + `ruff format` | `server/**/*.py`                     |
| `commit-msg` | commitlint 校验 Conventional Commits                                    | 提交信息                             |

首次生效前提：`pnpm install`（自动执行 `prepare: husky`）。

## 5. Rust 与其他文件

- **Rust**：`cargo fmt` + `cargo clippy --locked --all-targets -- -D warnings`。
- **JSON / Markdown / YAML**：交给 Prettier；`assets/` 与 LICENSE 文件已排除。

## 6. CI 门禁

GitHub Actions 每 PR 执行前端 lint/typecheck/vitest、Python ruff/pytest 与 Rust clippy/test；tag 发布流水线见 `.github/workflows/release.yml`。
