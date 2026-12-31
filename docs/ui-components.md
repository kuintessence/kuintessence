# Web 组件库与接入约定

Web 默认试用 Microsoft Fluent 2。顶栏主题菜单的「界面风格」可在 Fluent 2 与经典之间切换，当前浏览器通过 `kq.appearance` 记忆选择，明暗偏好单独保存。切换外观保留当前表单与列表筛选。

`ThemeProvider` 接入 Fluent UI React v9 的 Web 主题，登录、作业提交、运行状态徽标和用户头像使用现成组件。已有交互继续使用 Radix UI、cmdk 和 TanStack Table。
组件放在 `packages/web/src/components/ui/`，业务页面组合这些组件，颜色与明暗主题仍由 `app.css` 的语义 token 控制。

Fluent 2 的字号、行高和字族集中在 `packages/web/src/styles/fluent-type.css`。页面、面板和分组标题分别用 `.kq-page-title`、`.kq-panel-title`、`.kq-section-title`，多行说明用 `.kq-prose`。用 `.kq-metric` 与 `.kq-metric-unit` 区分指标数值和单位。字体由本地依赖提供，许可附在 Web 的 `public/licenses/` 下。

### 三条核心流程

- 工作流创建页使用步骤条切换编辑、输入、资源和预览。小屏可点选节点，再从画布的属性按钮进入编辑区，收起面板返回画布。改变屏幕尺寸时保留拖放坐标，使用格式美化可按当前屏宽重新布局。
- 在独立页 `/jobs/new` 选择软件用例或填写命令。桌面端并排显示表单和作业概览，窄屏将概览放在表单下方。修改资源或切换队列后，旧预检结果随即失效。提交成功后可从列表回执打开作业详情抽屉。
- 算力运营概览的失败作业、异常代理和离线代理入口分别打开已筛选列表。作业和传输指标统计最近 24 小时，代理状态反映当前接入情况。健康代理占比以健康、异常和离线代理总数为分母。预装软件识别审核按待审映射计数，从待办进入可定位到对应代理的映射记录。队列、软件策略和算网资源表在窄屏按记录显示带标签的字段。启用移动端只读策略时保留查询和历史记录，隐藏受限写操作。桌面软件运维与策略管理继续按各自权限展示。

## 选型

| 方案 | 适合的场景 | 在 KQ 中的取舍 |
| --- | --- | --- |
| Ant Design | 希望直接使用完整后台表格、复杂表单和日期选择器的新项目 | 能减少复杂业务控件实现，但当前需要迁移已有 Tailwind、Radix 的样式与交互，或长期维护两套系统 |
| MUI | 采用 Material Design 的产品 | 组件丰富，当前 KQ 的界面语言与其不同，主题适配和迁移成本较高 |
| Radix UI + shadcn/ui 组合方式 | 已有 Tailwind 主题，按需组合无障碍交互组件 | 与现有 Tailwind 主题兼容；Radix 处理焦点、键盘与弹层 |

shadcn/ui 通过源码分发，公共组件由项目维护，沿用已有接口。公共层只负责样式与产品约束；不要在页面重新实现菜单、焦点陷阱或方向键导航。

## 使用现成组件

| 场景 | 组件 | 使用边界 |
| --- | --- | --- |
| 操作和链接 | `Button` / `asChild` | 使用既有尺寸和语义变体；表单内非提交操作显式设置 `type="button"` |
| 页面骨架 | `PageShell`、`PageHeader` | 页面只传标题、说明和操作，复用间距、标题层级及窄屏折行 |
| 搜索框 | `SearchInput` | 组合现有 `Input` 与 Lucide 图标；`containerClassName` 控制外层宽度，`className` 控制输入框；保留原生事件、ref、name 和外部 label |
| 翻页按钮 | `PaginationControls` | 组合现有 `Button`；页面传入 `previous` / `next` 的禁用条件、点击回调及可选文案，继续管理服务端页码或游标 |
| 输入、多行文本 | `Input`、`Textarea` | 页面只提供布局、业务状态和必要的字体变体，错误时关联错误文本并设置 `aria-invalid` |
| 资源选择 | `ResourceSelect` / `ResourcePickerDialog` / `ResourceSelectField` | 使用 Radix Popover + cmdk 或 Dialog；业务提供稳定 ID、标签、禁选原因和候选；支持自定义条目或表格列 |
| 统一列表 | `CollectionView` / `DataTable` / `Table` | 共用工具栏、状态、计数和表格视觉；显式区分本地完整集合与服务端查询 |
| 简单选择 | `NativeSelect` | 统一样式的原生 select，保留 `onChange`、空值、`optgroup`、`name`、required、FormData 和移动端系统选择器 |
| 单选按钮组 | Radix `ToggleGroup`、`ToggleGroupItem` | 作业、工作流、文件传输状态和外观选择采用 `type="single"`；非空选项忽略取消选择返回的空值；单选使用 `aria-checked` |
| 菜单、弹窗、侧栏、页签 | 现有 Radix `DropdownMenu`、`Dialog`、`Sheet`、`Tabs` | 复用现有业务关闭策略、焦点恢复和 reduced-motion 支持 |
| 客户端表格 | TanStack `DataTable` | 库负责排序、过滤和分页；排序按钮显示方向；多页时可调整每页条数；服务端列表仍由页面的服务端分页管理 |
| 工作流、图表、编辑器、终端 | React Flow、ECharts、Monaco、xterm | 继续使用现有专用库，不另造通用 UI 替代品 |

公共控件覆盖登录、作业、工作流、文件、软件、算网、算力中心控制台和设置。运行 `bun scripts/check-ui-surfaces.ts --write` 可在本地 `artifacts/ui/` 查看资源选择、固定枚举及自由输入的逐项清单。复选框、单选框、文件上传及画布内特殊输入保留既有语义；没有把所有原生 HTML 都包装一层。

`NativeSelect` 用于少量固定枚举。资源候选使用 `ResourceSelect` 或 `ResourcePickerDialog`；不要在业务页重新编写搜索浮层或焦点管理。`ResourceSelectField` 为已有 select 表单保留原生提交、事件与校验契约。

Biome 的 `noLabelWithoutControl` 将 `Input`、`Textarea`、`NativeSelect`、`ResourceSelect`、`ResourceSelectField` 识别为真实表单控件，规则仍为 error。浏览器 `color-scheme` 随主题变化，使原生选项和滚动条匹配明暗主题。

`DataTable` 的 `cell` 回调返回单元格内容。需要使用 Hook 时，在回调内返回独立组件，例如 `cell: (context) => <ManagedQueueActions {...context} />`。有行内操作的列表应通过 `getRowId` 提供稳定的业务标识。关闭弹窗时，焦点回到原行的触发按钮。

## 资源选择与查询模式

方案 A 使用 Popover + Command，搜索、最近、次要信息、清空、展开由业务按需启用。最近最多五条，按用户/组织/资源类型隔离且重新校验候选。方案 B 使用 Dialog 和统一表格，选择暂存在弹层中，确认后回填；取消保持原值。自定义内容用 `renderOption` / `renderSelected` 或 `columns`，不覆盖公共键盘及焦点逻辑。

`queryMode` 默认 `local`，只有完整候选集合才允许本地搜索、排序及分页；受控 `search` / `onSearchChange` 不隐式改变查询模式。服务器分页必须用 `server`：CollectionView 的 `table` 或选择器的 `tableQuery` 接收受控 sorting/pagination/rowCount 及回调，业务发起查询并在条件变化时复位页码。服务器页内不再次过滤、排序或分页。加载失败显示重试，不能把失败当空列表。部分候选目录继续使用外部服务器搜索和翻页，关闭菜单内搜索/展开，防止只搜当前页。

## 单层容器

普通业务功能区使用平面布局；Dialog/Sheet 自身是外壳，里面使用透明 section、间距、文字层级和 1px 分隔线。不得用普通 div、底色、圆角或阴影拼回内层卡片。Card 的 Surface 上下文防止跨组件组合生成第二层装饰容器；静态检查同时检查普通结构元素。输入框、按钮保留必要边界和焦点；React Flow 节点保留必要外轮廓及选中提示。工作流创建和编辑使用独立 `WorkflowCreationLayout`／`WorkflowPanel`，步骤导航、输入、资源、预览和画布保持任务面板边界，不受通用 Card 扁平化影响。详见 [DESIGN.md](../DESIGN.md)。

## 复用约定

带图标搜索框使用 `SearchInput`，列表翻页使用 `PaginationControls`，覆盖作业、工作流、软件目录、算力中心和审计／成员列表。工作流与文件传输状态筛选使用现有 `ToggleGroup`，软件标签操作使用现有 `Button`；不要复制选中态、焦点样式和按钮尺寸。

搜索框必须提供可见 label、`aria-label` 或 `aria-labelledby`。公共组件不添加防抖、不转换搜索词、不发起请求；清空搜索和重置页码仍由业务处理。分页按钮固定为 `type="button"`，避免嵌在表单中意外提交；总数、页码、每页条数等通过组合展示，公共控件不推断能否翻页。

```tsx
<SearchInput
  aria-label={t("jobs.searchPlaceholder")}
  value={search}
  onChange={(event) => setSearch(event.target.value)}
  containerClassName="w-full sm:max-w-80"
/>
<PaginationControls
  previous={{ disabled: page === 1 || loading, onClick: () => setPage(page - 1) }}
  next={{ disabled: !hasNext || loading, onClick: () => setPage(page + 1) }}
/>
```

先查找 `components/ui/` 和同业务目录的现有组件。只提取已经重复出现、语义一致的组合；步骤导航、画布交互和卡片选择按各自语义处理，避免为统一外观引入万能表单或万能列表配置。

## 验证

运行 `bun run lint`、`bun run typecheck` 和 `bun run test:web`。
组件浏览器检查使用离线夹具，加载真实组件与构建 CSS，所有数据明确标注为演示；不启动业务服务或提交计算任务：

```sh
cd packages/web
bun run build
bunx --no-install patchright test --config=e2e/ui-components.config.ts
```

可通过 `KQ_UI_CHROMIUM_EXECUTABLE` 指定本机 Chromium。测试覆盖桌面、平板、窄屏和明暗主题，验证排序、分页、键盘选择、原生表单及空状态的横向溢出。截图输出到 `packages/web/test-results/ui-components/`。

## 业务组合与响应式页面

- `ListToolbar` 组合现有 `SearchInput`、筛选内容和操作区，已用于作业、工作流及软件目录。通过 `search` 传输入框属性，筛选传 `children`，按钮传 `actions`；查询、清空、重置页码和权限判断由页面负责。
- `FormField` 统一 label、说明和错误布局，用于软件创建和版本表单。子函数接收自动生成的 `id`、`aria-describedby`、`aria-invalid`，展开到已有 `Input`、`Textarea` 或 `NativeSelect`；需要稳定 ID 时传 `id`。校验规则仍在业务表单中。
- `LoadingState`、`ErrorState`、`EmptyState` 统一列表状态，分别提供 status、alert 和空状态标题／说明／操作组合。`CatalogEmptyState` 只保留软件目录的创建链接语义，视觉复用公共空状态。
- `SoftwareCardGrid` 按实际内容区宽度排列透明条目，每列至少 20rem；窄于 20rem 时占满容器。模板、Spack 目录、脚本目录共用，不根据整个视口盲目增加列数。
- 手机只读策略生效时，算力中心软件页优先显示策略、Agent 状态和配置摘要。运行环境及材料映射保留 Agent 筛选和现有记录，省去禁用的编辑表单；材料管理区默认折叠，仍可展开查询。允许写入的桌面视图保留编辑流程。

```tsx
<FormField label={t("software.manage.templateName")} description={help} error={error}>
  {(field) => <Input {...field} value={name} onChange={onNameChange} />}
</FormField>
```

## 字段与弹窗

- 单个输入优先使用 `FormField`，通过渲染参数把标签、说明和错误关联到控件。组合字段用 `kq-form-field`，直接子标签为 `label` 或 `.kq-field-label`。标签行高 20 px，标签、控件和反馈间隔 6 px。相邻字段用 `kq-field-grid` 拉开到 16 px。多列时按实际可用宽度换行，跨行反馈不能推偏另一列。
- 日期和时间输入使用 `Input` 的原生控件，保留窄面板中的日历入口。需要核准目标全名的选择框使用 `ResourceSelectField wrapLabel`。工具栏可保持紧凑。
- 展示日期和时间时，向格式化函数传入 `useTranslation()` 提供的 `i18n.language`。切换界面语言时保留业务时区、时间精度和原始时间戳。模板卡片显示月日和时分，详情显示完整日期和时间。
- 申请、审批和结果回查共用相同的容量单位。同一组比较数据用 `dl.kq-summary-grid` 标出名称与数值，申请说明和审批意见分开显示。涉及申请人的信息，审批前标出谁能看到。
- 用户、成员等管理表单同一时间只处理一次提交。使用 React Query 的表单可复用 `useFormMutation`，由 `mutate` 同步拦截重复点击和回车，等待请求及回调中的列表刷新结束后再允许提交。用 `isPending` 禁用操作按钮，失败时保留输入和具体错误。
- `DialogFooter` 和 `SheetFooter` 在 Fluent 2 下按按钮内容宽度靠右排列，经典外观沿用整行布局。具有多个决策的审批弹窗将取消与决策按钮分组。窄屏可换行或纵向排列，保留明确的关闭入口。

## 换行后的比例布局

公共 `kq-fill-row` 样式用于筛选、状态选项和操作组：每行控件按内容基础宽度分摊剩余空间，最后一行同样填满容器。组内控件按内容分配宽度。`Button size="icon"` 保持固定宽度；需要独立尺寸的子项可用 `flex-none`，组内搜索可用 `basis-full` 独占一行。

`ListToolbar`、`PageHeader` 按实际容器宽度决定筛选和操作区何时换行。`PaginationControls` 在手机上占满宽度，状态组和标签页逐行平铺。软件目录与版本／编译器／来源筛选、算力中心搜索、文件传输按钮、终端审计筛选、互联筛选和卡片操作共用该样式。静态徽章、正文、表格和图标内部布局保持各自语义，不应用伸展规则。

浏览器检查在 320 / 360 / 390 / 480 / 640 / 768 / 1024 / 1280px 测量换行后每行的左右边界，同时验证菜单点击与键盘选择；作业空列表截图覆盖搜索、筛选、主操作及分页。

## CI 截图回归

CI 的 Static checks 在每个 PR 上构建真实 Web 样式并执行 `e2e/ui-components.config.ts`。已有组件交互测试与关键页面截图一起执行；作业、软件、工作流页面覆盖 320 / 768 / 1280px 和明暗主题，算力中心运行环境摘要覆盖手机明暗主题。

页面夹具在应用外壳外挂载真实页面组件，覆盖经典外观。Fluent 2 需要另在完整应用中检查主题切换、窄屏导航、筛选与弹窗归焦。夹具查询缓存预填固定演示数据，不连接业务服务。左侧仅模拟导航占用的宽度，导航本身由预览运行检查覆盖。固定时间、时区和测试字体，本地截图基线保存在 `packages/web/e2e/snapshots/ui/`；字体约束只用于测试。CI 上传截图差异及失败 trace，保留 7 天。没有基线或像素差异超过 1% 时检查失败。

CI 在独立检出中读取参考版本的基线；该版本无图片时，使用它的源码、样式和夹具生成。PR 使用目标提交，推送使用推送前提交，其他运行使用父提交。可用仓库变量 `KQ_UI_BASELINE_REF` 指定已审核的 40 位提交 SHA。

首次本地验证时，在独立的参考版本检出中，安装相同 Chromium 和字体，运行以下命令，再将生成的 `e2e/snapshots/ui/` 复制到待测检出的同名目录。截图只保存在本地或 CI artifact。

```sh
cd packages/web
bun run build
bunx --no-install patchright test --config=e2e/ui-components.config.ts ui-pages.spec.ts --update-snapshots
```

普通验证不加 `--update-snapshots`；不要用更新基线掩盖非预期变化。预览站仍需检查登录、真实接口、权限和筛选，这些不由离线截图替代。

## 工作区与作业交互

经典外观保持平面区域。Fluent 2 将工作区切换放在顶栏，单列侧栏显示当前可访问的页面。算力中心及有运营权限的平台管理共用组织选择器，放在侧栏上方，组织范围的权限和查询失效行为保持统一。

`ListPageHeader` 组合页面标题、主操作、面包屑和可选的功能示意图入口。作业和工作流列表在宽屏上将状态筛选与搜索并排展示，窄屏改用系统下拉框。提交作业时可逐位编辑资源，CPU 数至少为 1，内存至少为 64 MiB。

`ResourceSelect` 在 Dialog/Sheet 中仍使用文档级 Portal，搜索框接收真实键盘输入，Escape 只关闭最上层。Popover 固定为与现有 Dialog/Menu 共用 focus-scope、dismissable-layer 的 1.1.15 版本；升级 Radix 时需要一起验证这些模块的版本及嵌套交互，避免多个独立焦点栈争夺焦点。

作业用例同时展示执行输入槽和类型化声明，按类型渲染数字、枚举、布尔及文件控件，读取标量默认值并检查格式、范围与必填状态。没有声明输入的用例显示明确空态；缺少执行材料绑定的输入显示发布错误并阻止提交，不把未绑定参数当作执行参数。输入值继续沿用服务端的字符串/文件引用契约，Dataset 使用独立的数据选择与授权检查。

提交前保留按需“检查可用资源”，不在表单中常驻空的调度流水线；用例物化失败在本地检查区域显示错误。作业概览复用平面示意图，展示已记录的集群、Agent、软件、输入输出及申请资源，集群信息只来自匹配的持久选址记录，缺失值显示未记录。图在手机宽度隐藏，节点详情使用受视口约束的弹窗。

本地夹具与浏览器检查（虚构数据，不连接平台）：

```sh
bun node_modules/vite/bin/vite.js build --config packages/web/visual/function-maps.config.ts
bun packages/web/visual/verify-job-controls.mjs
```

### 示意图展示与统一偏好

`PageHeader` 的 `mapAction` 将图表入口放在标题旁边。`FunctionMaps` 过滤权限、定位节点并导航到业务控件。`FunctionMapRegion` 按需打开弹窗，同一区域有多张图时在弹窗内选择。业务流程按步骤展示名称与简介，窄屏改用带前序条件的列表，资源关系与运行状态图仅在 768px 及以上显示。页面本身始终保留数据、筛选与操作。从作业流程进入资源选择或提交确认时，焦点分别落在“资源与调度”和“作业概览”，不自动预检或提交。算网一览的同页入口保留机构范围和当前筛选。`MapPreferencesPanel` 在个人中心「外观与界面」配置连线效果。账号隔离和旧链接兼容规则见[功能示意图说明](architecture/function-maps.md)。

浏览器夹具 `e2e/map-workflow.spec.ts` 使用正式组件和构建 CSS，离线检查工作流编辑、输入、资源、预览四步，以及标题入口、节点详情、逐层回焦和全局外观；不启动平台服务或提交业务变更。
