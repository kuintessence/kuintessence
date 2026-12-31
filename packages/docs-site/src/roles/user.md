# 用户手册

科研用户和 Compute Consumer 可按本手册登录平台、查找资源、提交任务及排查运行问题。

## 入口

- Web 控制台：`/`
- 登录页：`/login`
- 作业列表：`/jobs`
- Workflow：`/workflows`
- 文件：`/files`
- 数据市场：`/data-market`
- 软件目录：`/software`
- SSH 终端：`/terminal` 与 Agent 详情 SSH 入口

本地开发环境默认使用 dev login。生产环境应通过平台配置的 OIDC/SSO 登录。

## 日常流程

1. 登录系统，确认右上角账户与当前角色。
2. 在 `/software` 搜索需要的软件、软件用例或 workflow template。
3. 进入详情页查看 trusted source、lifecycle、版本、依赖和节点可用性。
4. 如果页面提示缺少 `view`、`use` 或 `install` 权限，发起 access request。
5. 在 `/workflows/new` 创建 workflow，或从 template 启动。
6. 运行前检查 placement preview，确认软件、队列、数据 locality 和权限没有阻断项。
7. 提交后在 `/jobs` 或 `/workflows/:runId` 查看状态、日志和输出文件。

## 作业提交

在作业列表打开“更多选项 → 上传 JSON 文件”，选择本地 JobSubmit 文件。确认前可核对作业名、资源、运行时限、队列及完整命令，展开高级配置可查看工作目录和暂存输入等字段的实际提交值。队列读取失败时可在原处重试。提交失败时，弹窗保留所选文件和错误提示。

CLI 常用流程：

```bash
kq login --server https://<平台地址>
kq submit docs/manuals/examples/job-smoke.json
kq list
kq status <job-id>
kq logs <job-id>
```

远程 `kq submit` 接收 JSON spec 文件，不支持 `--agent` 或 `--command` 选项。提交成功后，记录输出的 Job ID，用它查询状态和日志。失败时先保留返回码与首个错误，排查原因后再重试。

如果系统部署在 Web 反向代理后，Server URL 使用平台运营提供的 API 地址。

### 桌面与命令行的本地作业

在已配置 Slurm 的登录节点上，可将以下内容保存为 `job.json`。桌面模式也可在作业页选择“更多选项 → 上传 JSON 文件”导入同一份文件。

```json
{ "name": "sample", "command": "echo hello", "resources": { "cpus": 1, "memoryMb": 1024 } }
```

```bash
kq submit job.json --local --scheduler slurm
kq list --local --scheduler slurm
kq status <job-id> --local --scheduler slurm
kq logs <job-id> --local --scheduler slurm
```

保存提交回执里的编号，用它替换 `<job-id>`。本地列表显示调度队列，作业结束后请按编号查询。需要停止运行中的作业时，使用 `kq cancel <job-id> --local --scheduler slurm`，再查询状态确认。旧版文件可把资源字段放在顶层，不能与 `resources` 混写。

## Workflow

Workflow 使用控制流 DSL，Web 编辑器提供 YAML 与 React Flow 双向编辑：

- `when`：条件执行。
- `Switch`：分支。
- `Loop`：有界循环。
- `Reduce`：聚合。
- `SubWorkflow`：复用子流程。
- `Generate`：批量生成节点。

以下情况会影响运行：

- ACL：缺少软件资产的 `use` 或 `install` 权限。
- 算力中心策略：目标算力中心禁止安装、命中 deny list 或 lock。
- Lifecycle：资产被 `revoked` 或 `hidden` 会阻断；`deprecated` 只提示风险。

## 文件与数据

打开“我的工作台 → 文件”。个人云盘中的文件可以用于不同站点。集群文件只展示管理员允许访问的目录。两边的文件需要通过传输任务复制。

### 上传文件夹和子目录

打开“我的工作台 → 文件”，在“平台文件空间”中选择上传方式。

<!--@include: ../../../../docs/manuals/user-manual.md#cloud-files-->

浏览器会依次上传文件，计算摘要时需要读取整个文件。大文件上传前请检查网络和可用内存。此页面暂不支持断点续传。

### 个人云盘重命名与移动同名文件

打开“我的工作台 → 文件”，在“平台文件空间”中查找文件。给同名文件改名或归档前，请先核对所在目录。

<!--@include: ../../../../docs/manuals/user-manual.md#cloud-move-->

### 申请云盘扩容、撤回与重提

未完成的上传和跨机构传输可能预留云盘空间。文件页和“配额申请与记录”会显示传输预留和剩余可用空间。可用空间已扣除预留部分。上传时若提示空间不足，请先检查未完成的传输，再清理文件或申请扩容。

进入“我的工作台 → 文件 → 配额申请与记录”。扩容填错了，先在“申请记录”核对当前状态。

<!--@include: ../../../../docs/manuals/user-manual.md#cloud-quota-->

### 作业数据集权限不足，如何申请访问

进入“我的工作台 → 数据市场”。若所需版本已经就绪，先核对当前机构和访问状态。申请数据权限与申请软件权限分开办理。

<!--@include: ../../../../docs/manuals/user-manual.md#dataset-access-->

### 同名数据集如何核对数据版本和文件

例如，两个数据集都叫“测温记录”，且都有 v1。先在“我的工作台 → 数据市场 → 我的私有数据”对照文件名和资产编号末八位，再回到作业页用对应编号查找版本。

<!--@include: ../../../../docs/manuals/user-manual.md#dataset-versions-->

工作流输入文件已有镜像记录时，调度器会考虑数据所在站点。

### 新建私有数据或添加版本

进入“我的工作台 → 数据市场”。已有可用版本时，直接在作业或工作流中选择即可。只有要创建数据集或更新内容时才上传。

<!--@include: ../../../../docs/manuals/user-manual.md#dataset-upload-->

## 软件权限申请

软件详情页或 catalog 卡片会显示当前用户是否可 `view/use/install`。缺权限时：

1. 点击申请入口。
2. 选择需要的 capability：通常运行需要 `use`，自动安装需要 `install`。
3. 填写用途说明。
4. 等待资产管理员或平台运营审批。

审批通过后，授权写入 `software_asset_grants`，resolver 和调度器据此校验权限。

## 命令会话

在 `/terminal` 打开命令会话后，先选择在线接入代理，再确认对应的集群账号。列表读取失败时可在该字段下重试。关闭会话失败时，页面保留当前会话，并显示关闭失败的账号与站点。

点击会话工具栏中的“打开审计”查看数据帧。可按类型或内容筛选，展开长记录查看全文。底栏汇总所有帧的正文大小；导出 JSONL 包含本次读取的全部记录。

## 常见问题

### 在哪里查看通知和公告？

在工作台查看通知，打开消息后核对它关联的作业、审批或数据。个人中心的通知设置用于选择接收方式。单位公告的发布渠道由所在单位确定，通知为空时可向管理员确认。

### 怎样提交求助工单？

先在侧边栏查找“联系支持”，查看平台提供的邮箱或服务台入口。未配置联系方式时，请联系提供登录网址的单位管理员。提交工单时附上操作时间、所在组织、作业或申请编号、失败步骤和已去除敏感内容的错误提示。请勿发送登录凭据、私钥或受限材料。

### 为什么受限材料还在审核？

私有受限材料的自用申请由平台管理员处理。数据市场中打开原条目可查进度。申请仍在等待处理时可以撤回。普通数据的使用申请由数据提供方处理。

### 登录后又回到登录页

先刷新页面。若仍失败，检查浏览器是否禁用了同站 cookie。开发环境可用：

```bash
curl -i http://localhost:15173/api/auth/oidc/config-public
curl -i -X POST http://localhost:15173/api/auth/login \
  -H "Content-Type: application/json" \
  --data '{"email":"dev@example.com","role":"user"}'
```

### 任务没有可用节点

打开 placement preview 或软件详情页的 availability 区域，按阻断类型处理：

- `acl`：申请软件权限。
- `cp-policy`：联系算力中心调整 allow/deny、install mode 或 lock。
- `agent-status`：等待节点在线，或选择其他队列。
- `lifecycle`：改用 official fork 或更新 workflow template。

### SSH 连接失败

确认目标 Agent 在线，且平台或算力中心管理员已配置 SSH credential vault。生产环境还应确认 host-key pinning 和并发会话限制。
