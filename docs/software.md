# 软件治理、生态与 Sandbox

Server 负责授权、审核、运行策略和调度判定；Registry 负责 catalog、不可变发布、
OCI 与 Spack buildcache；Agent 执行已授权的软件操作和计算。
目录条目记录软件信息；目标环境的安装状态和软件、数据许可需分别确认。

工作流模板、软件用例和 Spack 软件可分别收藏。收藏后，在对应目录选择“只看收藏”，可继续按名称、标签或来源筛选。当前账号和机构的收藏保存在本浏览器中。切换账号或机构后独立保存。旧版收藏没有归属信息，不自动迁入任何账号。

用例目录、版本详情、作业提交和工作流编辑使用当前机构的可见范围。收藏不会授予访问权限。目录先检查可见范围和筛选条件，再统计数量并分页。Spack 搜索优先展示名称完全匹配的软件包。自建软件包和官方资产的详情链接携带 `packageId`。只含来源和名称的旧链接仍可访问唯一匹配的条目，同名冲突时请回到目录重新选择。用例引用的版本与当前配方分开展示，当前配方不再列出原版本时会提示核对，原用例内容保持不变。

新建软件用例时可在表单里选择发布机构，已有输入会保留。机构管理员只能在所属机构发布。平台管理员可选择平台目录。发布机构自建的 Spack 软件包时必须明确所属机构，只有平台管理员可以发布官方软件包。

- [资产与发布](#governance)
- [算力中心软件操作](#spack)
- [签名生态与数据](#ecosystem)
- [Sandbox 脚本](#sandbox)
- [Kubernetes 隔离](#kubernetes)

Registry JWT、namespace 和 artifact 回收见[安全指南](security.md#registry)，
工作流执行见[工作流指南](workflow-schema/README.md)，对象与计量见[存储指南](storage.md)。

<a id="governance"></a>
## 资产与发布

资产、版本和授权分别保存在 `software_assets/software_asset_revisions/software_asset_grants`。
`app_templates/usecase_packages/workflow_templates` 保存对应 API 数据，
写入时同步资产和 revision，工作流使用同一套 DSL。

| 来源 | 初始状态 |
|---|---|
| official-upstream Spack | `published/platform-public/trustedForGlobalUse`，来自本地 catalog metadata |
| platform-fork | 平台公开发布，默认公共 view/use/install |
| cp-private | provider 私有 draft。默认组织授权在发布后生效，普通成员不能查看未发布的配方或申请安装。 |
| usecase / workflow template | 固定发布内容，记录 package/usecase 依赖 |

### 不可变版本

Workflow template 仅允许数据库当前角色为 `platform_admin/super_admin` 的有效用户写入。
发布前执行工作流 Schema 和跨字段静态校验，不允许 `advanced.skipStaticValidation`。
发布新版本创建新 template ID，原版本供 `SubWorkflow ByVersion` 与历史 run 解析。
相同 name/version 且 YAML、说明、标签一致时幂等复用，否则返回 409。
首次创建返回 201，重放返回 200；均包含 Location。
已发布 template 不允许删除。

Usecase 按 namespace、owner、name/version 做同样的不可变发布。
新版本使用新 package ID，已发布版本不可删除；内容冲突返回 409。
读可见性由 canonical principal 和 active organization 决定，不可见详情返回 404。
运行预检、preview、提交、恢复和叶子执行都会重查 scope。
退组、停用或权限撤销后，已有 ID 也受当前权限限制。

行、asset、revision 和 grant 在同一数据库 transaction 内提交。
通用 `/api/app-templates` 的写入仅限平台管理员，且排除 `spack-catalog` 行；
custom Spack 由 `/api/spack/catalog/packages` 管理，vendor 创建须显式传 `orgId`。
平台管理员、所属机构管理员及仍在机构内的所有者可查看范围内的草稿。相同来源、机构和包名的自建条目不能重复创建。解析 package.py 时保留手填标签并补充许可和能力标签。创建官方派生后，从“官方”筛选查看公开快照，原配方后续修改不影响该快照。

从目录编辑工作流模板、软件用例或 Spack 软件包时，修改只保留在当前页面。按 Esc、点关闭或取消时，需确认才会放弃修改。点击遮罩不会关闭有修改的编辑区。返回上一页、离开目录或切换机构前也会提示。提交失败后可继续修改。窗口缩窄至只读模式时，恢复桌面宽度即可继续编辑。

发布或申请安装时，如果浏览器已离线，页面保留输入，联网后须手动提交。请求已发出后若连接中断，请先回目录或申请记录核对结果。同一申请人在同一机构对同一资产、目标主体和权限的待审申请会复用原记录。

目录查询：

```text
GET /api/workflow-templates?page=1&pageSize=24&q=...&tag=...
GET /api/workflow-templates/:id
```

列表返回 templates、tags、total、分页信息；无效 page/pageSize 返回 400。
目录超过默认首 100 条时，需按返回的分页信息继续查询。

### 固定上游版本

`official-upstream/<name>/upstream` 是 catalog identity，不满足 exact workflow selector。
平台管理员调用：

```text
POST /api/spack/catalog/upstream/:name/versions/:version/snapshot
```

源必须是唯一、active、公开且 trusted 的 asset，包名与版本须精确匹配 metadata。
创建 `official-upstream/<name>/<version>`、revision 1、`defaultSpec=<name>@<version>`、
provenance、公开 grant、AuthZ outbox 和 audit。相同 identity 由 transaction advisory lock
串行化；重放返回原结果，不新增 revision。无权限 403、源不存在 404、
无效版本/源 422、冲突 409。grant 行写入后，还须等待 outbox 投递完成才能使用授权。

已存在的历史 direct-SQL fixture 不被 snapshot 自动领养。
经管理员逐项核对后，才使用显式接口：

```text
POST /api/spack/catalog/upstream/:name/versions/:version/supersede-legacy
{"legacyAssetId":"<uuid>","legacyRevisionId":"<uuid>","reason":"<reason>"}
```

它仅接受严格匹配的已知 fixture 形状，原子归档隐藏旧 asset、撤销旧投影、创建
canonical snapshot 和审计。旧 ID、payload、revision 与 provenance 保留，
相同参数重放幂等，不同参数或不符事实返回 409。
按名解析只取唯一 published 对象；不能删除 immutable revision 作为回滚。

### 审核与授权

生命周期为 `draft → submitted → approved/forked → published`，
随后可 hidden、deprecated、revoked 或 archived。
approve 仅表示审核通过；全平台可信 revision 由 official fork 创建并公开。
deprecated 通常只提示，revoked、hidden、缺 use grant 或 算力中心拒绝会阻断运行。

只有草稿可提交上架。审核列表按页显示，优先列出待审资产，已通过的资产保留创建官方版本的入口。审批、弃用或撤销时需核对资产名称和版本，填写处理意见。

`GET /api/software/review-queue` 支持 `limit` 和 `offset`，返回列表 `data`、总数 `total` 和待审数 `pending`。审核列表中的操作以当前条目的 `updatedAt` 为准。审核与生命周期更新在请求体中发送 `expectedUpdatedAt`，创建官方版本时通过同名查询参数发送。若资产已变化，服务端返回 409。重复创建同一官方版本时返回已有记录。

| API | 用途 |
|---|---|
| `GET /api/software/review-queue` | 待审队列 |
| `POST /api/software/assets/:assetId/submit` | owner 或获准发布者提交 |
| `POST /api/software/assets/:assetId/review` | 平台审核 |
| `POST /api/software/assets/:assetId/fork-official` | 平台可信 fork |
| `POST /api/software/assets/:assetId/lifecycle` | 状态变更，拒绝/下架/撤销须 reason |
| `GET/PUT /api/software/assets/:assetId/grants` | view/use/install/edit/publish/review/admin |
| `POST /api/software/grants/complete-downstream` | 幂等补齐依赖 use grant |
| `GET/POST /api/software/access-requests` | 申请 view/use/install |
| `POST /api/software/access-requests/:requestId/review` | 批准后写 grant，拒绝保留原因 |
| `GET /api/software/assets/:assetId/review-detail` | revision、diff、依赖与 fork |
| `GET /api/software/assets/:assetId/impact` | 下游、授权、请求和 cache 影响 |
| `GET /api/software/mirror-cache/status` | mirror/cache 状态 |

对相同清单再次发起软件镜像同步时，Server 检查已缓存文件的状态。缺失或发生变化的文件会重新排队，后台按清单中的大小和 SHA-256 校验并修复。下载时，文件状态与上次校验记录不符会触发摘要复核。文件缺失或内容不符时，接口返回 HTTP 404。

普通 owner 提交自己的 draft 需要 `software_provider` capability；
平台管理员可维护所有资产。审核、fork、发布和撤销属于平台管理员。
运行时逐项检查 root asset、usecase、package、算力中心 policy、Agent 和安装能力。
分享根资产后，下游依赖仍需分别授权。

<a id="spack"></a>
## 算力中心软件操作

`software_policy_overlays` 按 provider → cluster → agent 合并：

- `installMode/trustedPublicAutoInstall` 取最具体值。
- allow/deny/mirror/preinstall 名单去空、合并、去重；deny 优先。
- 任一层 `lockEnabled=true` 即锁定。
- `usecaseDefaultAllow/usecaseAllowList/usecaseDenyList` 控制用例准入。
  同一 spec 或 usecase 不可同时出现在 allow 与 deny 名单。
- 裸包名和 `name@version` 通配均可匹配；variant/compiler 不改变 name/version head 判定。

保存后生成 Agent effective policy，重连补推最新策略。
每次保存使用独立版本号；即使同一毫秒内连续修改，也不会因版本重复而被 Agent 忽略。同版本的重复推送仍只应用一次。
Server 与 Web 的 availability、preview、operation precheck，以及 Agent 守卫使用一致语义。

| 算力中心 API | 用途 |
|---|---|
| `GET /api/cp/software/overview` | policy、installed ledger、心跳与实时控制通道 |
| `PUT /api/cp/software/policies/provider` | provider 默认策略 |
| `PUT /api/cp/software/policies/clusters/:clusterId` | cluster 覆盖 |
| `PUT /api/cp/software/policies/agents/:agentId` | agent 覆盖 |
| `POST /api/cp/software/availability-preview` | spec/usecase 可用性 |
| `GET/POST /api/cp/software/operations` | 查询/创建单操作 |
| `POST /api/cp/software/operations/batch` | 批量 install/import_preinstalled |

| Action | 语义 |
|---|---|
| `install` | 默认材料准备/预检及可选 source audit 后仍 `rejected`；实验性 `AGENT_SPACK_INSTALL_ENABLED` opt-in 才进入持久化安装编排；需满足本站运行时与资源要求 |
| `uninstall` | 策略通过并确认后删除；受管安装以 DAG root 为单位清理独占 store 及其私有依赖 |
| `load` | 返回一次性 shell fragment，不改变未来作业环境；受管 root 须为当前 site profile 的 `ready` 记录，并经 readonly runtime 复验 |
| `import_preinstalled` | 验证现存 spec 并刷新 ledger，不安装 |

批量请求最多 2000 条原始行，trim/去空/去重后最多 200 个唯一 spec。
响应摘要包含 input、nonEmpty、unique、ignoredEmpty、ignoredDuplicate 计数。
先验证 Agent 存在及算力中心作用域，再逐 item 返回结果；批量请求可能部分成功、部分失败。
Web 保留失败输入，重试只回填待确认表单，不自动重放非幂等操作。

operation 使用 `queued → running → succeeded/failed/rejected` 单调状态机。
result 必须匹配 operation、Agent 与 action；已终态不被乱序消息覆盖。
安装/删除/导入成功后刷新 inventory：保留宿主 `spack find --json`，
并合并当前 site profile 下的 managed `ready` roots。
即使执行成功，ledger 刷新失败也会将 operation 记录为 failed。
已发布的受管安装复验失败会撤下 `ready` 状态及 Agent 后续心跳中的对应条目，
保留文件供诊断；显式复验通过后才能恢复，不把失败软件继续上报为可用。

Agent 断线期间的结果写 SQLite outbound queue，重连回放；Server 已 push 却未收到 running
时保持 queued，不自动判为失败或重发。离线时新操作直接 failed。
算力中心页面应同时观察 DB 心跳与 live stream；“投递状态不确定”时先恢复连接、核对历史。
操作详情保留 error/stderr/stdout 和退出码。

Recipe 仓库支持本地 Git 持久化、初始化与 Web 导入 Git bundle、静态诊断、快照激活/回滚
和鉴权导出，见 [Spack Recipe 仓库](spack-recipe-repositories.md)。
源码/lock 支持本地材料 manifest 初始化及批量导入，先完成 recipe bootstrap，再复用
上传/发布校验。平台与算力中心门户可使用同一材料包 Web 上传，支持未完成项重试、
取消及按 binding 查阅；发布响应丢失显示结果待确认，不当作回滚。
材料目录支持按当前权限发现已有发布、精确仓库筛选、刷新和分页查阅；
单次最多返回 200 项，超限明确失败并提示缩小查询，不静默截断。
成功 binding 需显式配置到 Server，不自动激活 recipe、启用安装或执行内容。
Agent 已接入经 Server 下载固定 recipe archive 和源码、SHA-256 校验及持久缓存，
并提供默认关闭、固定 digest SIF 内的 source audit。默认仅审计路径通过后保留报告，
安装仍为 `rejected`；审计报告不代表 recipe 可信、完整依赖已正确求解或目标集群已就绪。

默认关闭的实验性 `AGENT_SPACK_INSTALL_ENABLED` 要求同时开启 source audit，
使用 host backend、非 Kubernetes adapter 和固定 site profile digest。
TypeScript 已接入 **隔离 build → 独立 readonly verify → ready**；
每次新安装事务独占共享持久化 `storeRoot/releases/<installation-id>/`，不共用可写依赖树。
managed inventory/load/uninstall 为 root-only，这里的 root 是 DAG root，不是系统 root 用户；
依赖不独立列出或管理，卸载清理该 root 的整个事务 store。
site profile 固定 target、runtime、宿主文件和 external 绑定；
shared storage、compute ABI、quota、recipe trust 的人工声明不等于自动验证。
Python install worker 在固定 SIF 中执行；`ready` 表示当前 site profile 下验证通过，不覆盖其他集群的 ABI、共享存储或许可条件。配置与限制详见 [材料发布与 Agent 下载](spack-material-delivery.md)。

平台阻断未受管 install/buildcache 导入；安装须经过受管材料与隔离执行链路。
Recipe 激活尚不自动应用到 Agent；静态诊断不等于实际 concretize 或安装成功。
受控 HTTP/SOCKS 上游代理见[上游导入](spack-upstream-import.md)，额外读取限制见[材料可见策略](spack-material-visibility.md)。受限厂商安装包授权、大规模材料索引与物理删除不由这些入口提供；每个科学工作流仍须独立准备目标 Linux 材料、lock 和运行输入。
自建包支持源码编辑和声明字段编辑，保存时验证编辑者权限与源码摘要。离线交付支持整份清单签名，接收端逐项校验并记录回执。[离线交付](offline-delivery.md)

Server 按资产清单同步源文件和原生 buildcache，Registry 按上传回执及发布清单回收材料。操作入口见[软件治理](../packages/docs-site/src/operate/software-governance.md)。

<a id="ecosystem"></a>
## 签名生态与数据

生态内容从签名 OCI bundle 导入。
软件、usecase、Sandbox script、workflow template 由 active release 和不可变 revision
管理。[示例目录](../examples/workflows/) 用于说明 DSL，使用时需绑定已发布的生态资产。
导入不触发 Spack install、script 执行或科学数据下载。

| 配置 | 含义 |
|---|---|
| `ECOSYSTEM_RELEASE_TRUSTED_KEYS` | `keyId -> base64 DER/SPKI` 公钥 JSON |
| `BLOB_STORE_DIR` | 持久 OCI blob 目录 |
| `ECOSYSTEM_RELEASE_OCI_REPOSITORY` / `ECOSYSTEM_RELEASE_OCI_DIGEST` | 成对指定启动同步来源，digest 不可变 |
| `ECOSYSTEM_RELEASE_AUTO_ACTIVATE` | 默认 false，显式开启才自动激活 |

```text
POST /api/ecosystem-releases/import
{"oci":{"repository":"public/scientific-ecosystem","digest":"sha256:<digest>"}}
POST /api/ecosystem-releases/<release-id>/activate
POST /api/ecosystem-releases/<release-key>/rollback/<target-release-id>
```

bundle layer 限制 32 MiB。导入先验 Ed25519 与 schema；
缺少可选 `specDigest` 时从已签名 canonical spec 推导，已有错误 digest 则拒绝。
激活时重新校验持久化 payload，即使内容已经 staged 也须通过检查。
data-product 只生成 metadata 与 immutable version placeholder，不携带数据 bytes。

### 数据引用与受限材料

治理能力包（`GovernedUsecasePackage`）的 Dataset 输入引用 Data Market；`dataInputs/dataRequirements`
在提交前匹配 selector、版本、schema、format、tags、大小、access mode、敏感级别、
许可与元素集合。未知 descriptor、latest、零匹配或多匹配均拒绝。
Server 冻结 asset/version/digest、selected entries、delivery policy 和 location，
历史 run 不重新解析浮动版本。

算力中心本地副本 必须 available、digest 一致且 `verifiedAt` 未超过 24 小时；
调度器取全部输入可用中心的交集。

Agent 使用 `AGENT_DATASET_ROOT/AGENT_JOB_WORK_ROOT` 受管根；
算力中心 import 传 `agentId + managedRootId + relativePath`，不把算力中心绝对路径写入 Server。
非受限对象走短时 URL object-download，非受限本地数据走 stage-copy，
受限本地数据只走可信 readonly-mount。

POTCAR 仅由 Agent 本地 selector 或获 entitlement 的受限 runtime 解析，
只传 selector 与证明，不进入 Server、Registry、NetDrive、公共下载或任务输出。
licensed mapping 的 `auditMetadata` 只允许说明性字段且总量不超过 16 KiB，
拒绝 bytes、base64、content、path、credential、key、token、secret 类内容。

`licensed-material`，以及禁止 download/redistribution 的 restricted/regulated binding
冻结为 `restrictedNoEgress`。仅 active signed release 的可信 usecase/exact script
revision 可执行；禁止 raw command、日志/stdout 导出、普通 symlink 和 artifact 发布。
身份、签名、release、revision、source hash、grant、location 或 mount 不符均拒绝，
禁止回退 SelfAccount 或普通 Job。

联邦 `Script` 节点的 `licensedMaterials` 可指定 selector、requiredElements、targetPath。使用已发布的可信脚本修订和可续期作业租约。targetPath 为文件名或 `inputs/<文件名>`，脚本读取 `/kq/inputs/<文件名>`。Agent 在自己的材料根解析 selector 并核对摘要。计算节点的 wrapper 以映射账号重新核对来源的规范路径、root 所有权、只读权限及摘要，再交给 Apptainer 在作业内只读绑定。站点须已授权该 Unix 账号读取原材料；Agent 不调整来源的访问权限。脚本没有输出挂载，标准流指向 /dev/null，容器退出时内核释放绑定。撤权、失联和租约到期使用联邦作业的停止与恢复流程。

受保护 delivery 的清理上下文会持久化，正常结束和重启恢复时均执行清理，
清理失败必须记录并处理。

<a id="sandbox"></a>
## Sandbox 脚本

Workflow `Script` 使用受管 Python、Node.js 或 Bash runtime。
镜像经扫描、签名并固定 OCI/SIF digest，运行时不允许 pip/npm 安装或外网下载。
Slurm/PBS/Torque 使用 Apptainer，与宿主共享 kernel，不提供 microVM 级多租户隔离。
Kubernetes 的网络边界见[下一节](#kubernetes)。

### 从 Git 导入 Sandbox 脚本

在已登录的 CLI 所在机器准备 `definition.json`。使用 `GET /api/sandbox/runtime-profiles` 查找语言匹配且状态为 `active` 的运行环境，将示例中的 `runtimeProfileId` 换为该环境的 ID。

```json
{
  "name": "normalize",
  "version": "1.0.0",
  "language": "python",
  "runtimeProfileId": "10000000-0000-4000-8000-000000000001",
  "entrypoint": "normalize.py",
  "inputs": { "raw": { "type": "Text" } },
  "outputs": { "normalized": { "type": "Text" } }
}
```

```sh
kq software import-script https://git.example.org/team/tools.git "$COMMIT" scripts/normalize.py --definition definition.json
```

`COMMIT` 填写完整的 40 位或 64 位小写 Git 对象 ID。仓库参数也接受本地仓库目录，可用于离线导入或已经通过 SSH 获取的仓库。CLI 从提交树读取一个至多 1,000,000 字节的 UTF-8 普通文件。HTTPS 仓库使用本机 Git 凭据助手，URL 中不能包含凭据或查询参数。

命令返回资产 ID、修订号和脚本内容的 SHA-256。加上 `--asset "$ASSET_ID"` 可向草稿追加修订。指定已发布脚本时，命令另存为私有草稿。继续编辑请使用返回的新资产 ID。Server 校验上传字节的 Git blob ID，保存 CLI 提供的提交、仓内路径及远端仓库 URL（如有）。发布与共享账号签署沿用脚本工作室流程。运行时读取该修订保存的脚本内容。

### DSL 与执行契约

节点固定 `AssetRevision`、asset ID、revision、SHA-256、runtime 与 I/O；
创建器从受管脚本库选择，不生成 Inline/Git 占位内容。
I/O 类型为 `Text/JSON/File/FileBatch`。
`locality` 可选 Auto/FollowInput/FollowConsumer/TargetSite/TargetStorage，
`durability` 可选 Ephemeral/Checkpoint/Persistent。
字段细节见[工作流规范](workflow-schema/README.md#dsl)。

| 容器路径 | 用途 |
|---|---|
| `/kq/context.json` | Job 与强类型 I/O context |
| `/kq/inputs/<descriptor>` | 只读输入 |
| `/kq/outputs/<descriptor>` | 独立可写输出 |

Agent 先验证 manifest 签名、nonce、runtime、identity 和 policy，再写入数据。
下载禁止 redirect，按签名上限 streaming 处理并校验 size/hash、entry 与 symlink。
输出只有在退出码为 0 且 required output 的路径、类型、大小、hash 和逃逸检查通过后成功。
stdout/stderr 有容量上限；受限 no-egress 路径不返回日志。

### 身份与受限执行

Inline/draft/AI 生成内容及实际 test run 只能使用 MappedAuto/MappedAccount。
published revision 仅在 source hash、runtime digest、扫描和有效 platform/provider
attestation 都匹配时可用 SharedService；attestation 不跨 revision 或算力中心继承。
原始 command 与 terminal 只用映射账号，执行前核对 username/uid/gid，拒绝 root 身份。

SelfAccount 默认关闭，支持 Slurm 和 PBS Pro；映射的 Unix 用户名、UID、GID 必须精确匹配 Agent 自身非 root 身份。
须有匹配 runtime、签名、compute node、有效 evidence ID/有效期的 attestation；
Torque 与 restrictedNoEgress 不支持 SelfAccount；该模式不授予 root impersonation 权限。
另须配置 `AGENT_SANDBOX_CGROUP_CHECK_PATH`、`AGENT_SANDBOX_CGROUP_CHECK_SHA256` 和
`AGENT_SANDBOX_ATTESTATION_QUEUE`。检查器须为 root 管理的规范绝对路径，完整父目录链
不可被组或其他用户写入；节点提供 Python 3.8+。启动探测在该明确队列申请 1 CPU/128 MiB，
实际核对本作业内核 CPU、内存及 swap 上限，再检查运行时隔离，不接受仅匹配 cgroup 路径。
证明 ID 绑定检查器路径/摘要及队列。队列随运行时能力上报，Server 签发前核对实际选中队列；
联邦续租还核对原 Job 与原 outbox 的队列。SelfAccount 需显式选择已探测队列，不能依赖
可能变化的调度器默认队列；Agent 也会在提交前核对。

运行时镜像须提供 `/bin/bash`、`/bin/true`、`/bin/uname`、`/usr/bin/timeout`。
启动探测先在相同隔离参数、未加载待测 seccomp 文件的条件下执行固定对照命令：
`uname` 成功，回环 TCP 连接因无监听或无路由返回明确错误。加载正式策略后，socket
必须返回 EPERM；专用 probe 策略须令 `uname` 返回 EPERM。正式策略无需禁止 `uname`。
两类错误检查均固定 C locale 并核对退出码，命令缺失、超时或容器启动失败不能当成通过。
同时检查容器 `/proc/net/dev` 只能包含回环接口；探测不访问公网。
证明 ID 也绑定 probe 策略摘要。切换策略或升级探测实现后须重新获取证明。

SIF 签名验证支持两种互斥的信任配置：PEM 使用现有
`AGENT_SANDBOX_SIF_PUBLIC_KEY_PATH`/`AGENT_SANDBOX_SIF_PUBLIC_KEY_SHA256`；
OpenPGP 使用 `AGENT_SANDBOX_SIF_PGP_FINGERPRINT`（40 位指纹，大小写归一化）。
OpenPGP 通过 `apptainer verify --all --local --json` 离线验证全部对象，要求文件系统对象
及所有验证记录均匹配固定指纹，签名和数据校验全部成功。全局受信 keyring 中的密钥
可能报告 `KeyLocal=false`，该字段不代表验证失败；禁止依赖在线 keyserver 临时获取信任。

root 原生探测接口已支持 `AGENT_SANDBOX_ATTESTATION_ACCOUNT`：明确指定已存在的非 root
Unix 账户，getent 返回的用户名、UID、GID 和 home 须合法。调度 CLI 通过 setpriv 和最小环境
以该身份执行，脚本再核对实际 UID/GID。root 探测要求 OpenPGP 指纹及固定 ECL 文件摘要、
结构合法的未签名反例 SIF。计算节点核对 Apptainer buildcfg 的实际配置目录、ECL 文件和
反例 SIF 摘要；只有明确的 ECL 签名拒绝及预期退出码才通过，普通启动失败不能替代。
证明 ID 绑定探测账户、PGP 指纹、ECL 和反例摘要。
首次探测会创建受保护的沙箱目录，再核对规范路径、所有权及权限。
Agent 的 HPC root 启动、周期刷新和能力发布现统一使用实际运行证明，不再以布尔开关或
手填 `signatureVerified` 作为就绪依据。首次探测失败仍保留派发处理器，后续证明通过后可恢复；
每次验签和提交仍独立检查有效性。受限执行 profile 随证明重新验证并同步更新。
Server 首次签发、Agent 验签/提交及联邦续租均绑定相同证明；续租同时核对原 Job 与原派发消息
中的队列，并把租约期限限制在证明到期前。已有旧作业可继续监控和停止，缺证明的新提交会拒绝。

所有 HPC 作业均固定已验证 Apptainer、seccomp 与 cgroup 检查器；普通 root 作业直接加载策略，
受限 profile 继续由可信 wrapper 加载本地固定策略。提交 CLI 清除继承环境，作业不传入用户环境变量。
Slurm 使用 nodelist，PBS Pro 使用 host 资源，Torque 使用 nodes，选择证明中的首个节点；
执行前再次核对 hostname。当前证明来自单节点探测，尚不表示整个队列或其他节点通过验证。
PBS host/Torque 节点名须与实际 hostname 一致；别名不一致会拒绝执行，不能去掉节点约束绕过。
PBS Pro 的 SelfAccount 同样要求已证明的队列／节点、逐作业 cgroup 检查、签名派发和联邦续租约束；不扩大 Torque 或 root 权限。Kubernetes 保持其独立的 OCI/节点策略验证路径。

Slurm 与 PBS 的签名任务需要有效启动证明、受限执行身份及逐作业隔离。Torque、跨节点与掉电后的适用性需按实际站点条件确认。

原生探测通过实际调度器适配器提交 1 CPU/128 MiB、最长运行 120 秒的作业，
逐次 CLI 调用最多 10 秒，完成观察窗口为 150 秒。只有原作业成功终止且输出合法节点标记，
才生成证明。等待超时或状态查询异常时取消原 Job，并要求正向停止确认后才删除文件；
取消请求成功本身不作为停止证明。
未取得提交结果、无法确认停止或 Agent 中断时，保留 `AGENT_SANDBOX_ROOT/.attest-active/`
内的脚本及版本化 `job.json` 收据（原 KQ UUID、调度器、队列、执行账号、提交时间、阶段和已知 scheduler ID）。
Linux Agent 需要 util-linux `flock`；同一 root 的 `.attestation.lock` 持久文件串行化恢复、提交和清理，
进程退出释放内核锁。不得删除或替换锁文件；存储必须支持可靠的文件锁、原子 rename 和文件/目录 fsync。
收据先同步到磁盘，再提交原生作业；未提交的准备目录和已确认停止的清理目录可继续回收。

重启或周期刷新会按原 UUID、名称、提交时间与执行身份查询原任务；队列、账号和调度器必须保持一致。
只有唯一匹配原作业且正向确认停止，才能清理并重新运行探测；旧输出不会成为新证明。
提交响应丢失时也使用原 UUID 查找，查无结果、查询不确定、原生编号不匹配、停止未确认或收据损坏均保留现场，
不会因等待时间较长而重复提交。旧版无版本收据及其他遗留 `.attest-*` 仍需管理员核对原任务，不能直接删除后重投。
普通任务仍使用既有持久 inbox。本机制不构成跨主机锁、共享存储故障或实际掉电运行检查。

每次 SelfAccount 作业执行均通过系统 Python 的 `-I` 模式读取 root 管理的检查器，
核对权限与摘要后执行同一份已核验字节，使用已签名 CPU/内存和原生 Slurm Job ID。
检查失败时，作业在用户脚本启动前退出 126。运行时证明绑定队列和检查器，签名清单固定 `executionMode`。

Sandbox 清单必须包含签名 `resources: { cpus, memoryMb }`，内存单位为 MiB。
Server 取实际持久化 Job 的资源值；追加只读数据挂载及续签保留这些值。
Agent 在消费 nonce、下载输入及清理重试目录前核对派发值，在 Slurm/PBS/Torque/Kubernetes
提交入口再次核对实际调度参数。联邦续期还要求持久化 Job、原始 outbox 与签名资源一致，
即使改动后仍低于政策上限也不接受。CPU 必须为正 int32，内存必须为正整数且换算字节不丢精度。

受限 HPC 任务使用 signed `executionProfile` 固定 Apptainer、SIF 和 trusted wrapper 的
canonical path/SHA-256。compute node 的 root-owned
`/usr/libexec/kuintessence/kq-sandbox-wrapper` 读取
`/etc/kuintessence/restricted-execution-profile.conf`，在 exec 前核对全部文件、
owner、权限、path 和摘要。Agent 上的 lstat 检查只覆盖 Agent 本机，
compute node 仍须独立校验。
每台承接受限任务的节点均须部署
[`kq-sandbox-wrapper`](../packages/agent/scripts/kq-sandbox-wrapper)：
wrapper 为 `root:root/0755`，profile 不得被非特权用户写入。

节点 profile 另须配置 `KQ_SECCOMP_PATH` 和 `KQ_SECCOMP_SHA256`，固定本地 seccomp
JSON 的规范绝对路径和摘要。策略文件及其全部父目录必须由 root 所有且不可被组或其他用户
写入；SIF 必须只读。可采用仓库的
[`seccomp-kubernetes-no-network.json`](../deploy/schedulers/k3s/seccomp-kubernetes-no-network.json)
作为 amd64 Apptainer 策略，禁止非 Unix socket、io_uring 和列出的特权系统调用；
其他架构需提供对应策略并实际验证。wrapper 在执行前强制传入
`--security no-new-privs,seccomp:<本地策略>`，拒绝重复安全参数、可写挂载和附加命令。
Agent 启动时调用 wrapper 的 `--check-profile`，本地检查失败则不发布可用的受限执行 profile。
该检查验证文件配置，不替代每台计算节点上的真实调度执行、安全策略或 cgroup 运行检查。

同一 profile 还须设置 `KQ_CGROUP_CHECK_PATH`、`KQ_CGROUP_CHECK_SHA256` 和
`KQ_SCHEDULER`（`slurm`、`pbs-pro` 或 `torque`）。检查器及其父目录须由 root 管理；
wrapper 在执行前使用 `/usr/bin/python3 -I` 调用固定摘要的检查器，将 Agent 从签名清单
传入的 CPU/内存值与本作业内核限额核对。原生 `SLURM_JOB_ID` 或 `PBS_JOBID` 必须
匹配当前进程的 cgroup；父容器限额或伪造环境编号均不足以通过。检查失败退出 126，
用户脚本不会启动；`--check-profile` 不运行这项逐作业核验。详见
[节点资源检查](../deploy/federation/sandbox-cgroup-lab.md)。

每个受限执行节点均须配置原生逐作业 cgroup，并在 Agent 及节点上登记相同的 wrapper 摘要。
本约束适用于带签名 `executionProfile` 的受限 HPC 任务。其他执行路径须按各自的 wrapper、seccomp 与运行时证明要求配置，不能只凭 `AGENT_SANDBOX_SECCOMP=true` 推断节点已具备隔离能力。

相关 Agent 配置为 `AGENT_RESTRICTED_EXECUTION_PROFILE_ID`、
`AGENT_RESTRICTED_EXECUTION_APPTAINER_PATH`、`AGENT_RESTRICTED_EXECUTION_SIF_DIGEST`、
`AGENT_RESTRICTED_EXECUTION_WRAPPER_PATH`、
`AGENT_RESTRICTED_EXECUTION_WRAPPER_SHA256`，缺失时拒绝 restricted dispatch。

### 规划、Artifact 与管理

Global 用 beam-search 联合规划静态可见图（默认 width 64），Lookahead 看节点及直接
消费者，Greedy 看当前输入、队列和候选成本。Require、禁止搬运和合规策略为硬约束。
软计划在 dispatch 前重查全部硬过滤，保存 plan version、目标分解与替代原因，
预算超 cap 进入 awaiting_approval。

Ephemeral 副本默认从数据库记录的工作流结束时间起保留 24 小时。Server 重启后，回收扫描会补上遗漏的到期时间。同一来源的登记重放会沿用已定期限。回收前，Server 重新核对工作流终态、副本状态和到期时间，并锁定当前记录。Agent 只清理受管目录内的本地路径，Server 收到确认后才将副本标为过期。Agent 离线或确认超时会留到下轮重试。

Checkpoint 可先供同站任务使用。工作流在完成前会等待持久化，包括等待期间登记的检查点。Persistent 须上传并通过大小和哈希校验才算成功。跨站和最终输出走 NetDrive。

`/software/scripts` 提供目录、draft 和 revision 编辑。
脚本私有草稿仅向所有者、所属机构管理员和平台管理员开放。普通成员在目录、详情、工作流选择器中均需有可见的已发布版本。编辑内容只保留在当前页面，退出登录（包括在其他标签页退出）会清除未保存的内容。
草稿可在原资产上追加修订。编辑已发布、审核中、已批准或已完成官方派生的脚本时，选择“另存为私有草稿”，编辑器会打开新资产的修订 1。新草稿不继承原授权、信任状态或共享账号签署。API 调用方请使用 `POST /api/sandbox/scripts/:id/revisions` 返回的 `data.assetId` 继续编辑。已下架、弃用、撤销或归档的脚本不能通过保存修订恢复。

发布同名脚本的新版本前，请更改版本号。送审和创建官方派生时会核对已发布版本，避免工作流中的名称和版本匹配多个官方脚本。旧版链接和固定修订继续指向原资产，脚本撤销后普通用户不能再查看或运行该版。只有草稿可由所有者、所属机构管理员或平台管理员删除。隔离测试使用已保存的最新修订，沿用正式的身份、调度和审计流程。
当前 Prompt 功能只生成文本，不调用 LLM。
非 restricted Data Market Sandbox mount 未实现时，placement 会拒绝请求，不会带空 mount 执行。

| Server 配置 | 用途 |
|---|---|
| `SANDBOX_ENABLED` | 默认 false |
| `SANDBOX_SIGNING_KEY_ID/SANDBOX_SIGNING_PRIVATE_KEY_PEM` | 签名身份与私钥 |
| `SANDBOX_IMPERSONATION_ENABLED/SANDBOX_SELF_ACCOUNT_ENABLED` | 默认关闭的身份模式 |
| `SANDBOX_DEGRADED_IMPERSONATION_ALLOWED/SANDBOX_SHARED_SERVICE_ALLOWED` | 默认关闭 |
| `SANDBOX_MAX_CPU_CORES`、`SANDBOX_MAX_MEMORY_MB`、`SANDBOX_MAX_WALL_TIME_SEC` | CPU、内存与运行时长限制 |
| `SANDBOX_MAX_PIDS`、`SANDBOX_MAX_OUTPUT_BYTES`、`SANDBOX_MAX_LOG_BYTES` | 进程、输出与日志限制 |
| `SANDBOX_ARTIFACT_GC_INTERVAL_SEC` | 默认 300 |

Agent 使用 `AGENT_SANDBOX_ENABLED`、专用绝对 `AGENT_SANDBOX_ROOT`、
`AGENT_SANDBOX_PUBLIC_KEYS_JSON`、`AGENT_SANDBOX_RUNTIME_CACHE_JSON`，
以及 `AGENT_SANDBOX_ROOT_IMPERSONATION`、`AGENT_SANDBOX_SHARED_SERVICE_ALLOWED`、
`AGENT_SANDBOX_NETWORK_ISOLATION`、`AGENT_SANDBOX_CGROUPS`、`AGENT_SANDBOX_SECCOMP`、
`AGENT_SANDBOX_SIF_SIGNATURE_VERIFICATION`、`AGENT_SANDBOX_ECL`。
Kubernetes 文件输入或输出另配 `AGENT_SANDBOX_K8S_ARTIFACT_PVC`。PVC 位于执行账号的 namespace，须预先绑定到已证明 seccomp 的执行节点，并允许受信任镜像的非 root UID 写入。使用 `WaitForFirstConsumer` 的存储类时，应由部署配置完成节点选定与卷绑定；Sandbox 固定 nodeName，不会触发默认调度器替它选卷。

每次准备在 PVC 中分配 `jobs/<jobId>/<随机准备ID>/`，该路径随原作业快照保存；业务 Pod 只挂载自己的输入和输出目录。输入经原摘要校验后复制，输出准备器只创建目录，不制造空的可选文件。产物收集到 Agent 本地后按原大小、摘要及类型规则检查，Text/JSON 从本地受管目录读取，File/FileBatch 通过产物服务发布，不读入普通日志。未生成的可选输出跳过；收集命令失败仍报错。准备器和收集器沿用禁网、非 root、只读根目录和固定节点要求，辅助 Pod 退出宽限为 5 秒。

Agent 在准备卷数据前把 PVC UID、执行身份和本次准备目录记入 SQLite。Sandbox 执行器在产物登记完毕或收到失败、取消终态后，将回收请求写入 PostgreSQL。Agent 待本机作业停止后核对卷 UID，通过受限辅助 Pod 删除本次准备目录。断线或删除失败时保留记录，在后续心跳重试。
任何 capability、签名、账号、隔离或 policy 不满足时拒绝，不降级普通 command。
用例节点可通过 `hooks.pre` 和 `hooks.post` 指定固定的 Sandbox 修订，输入与结果按 descriptor 衔接。[工作流钩子](workflow-schema/README.md#usecase-hooks)

<a id="kubernetes"></a>
## Kubernetes 网络隔离

OCI cache location 必须为 `name@sha256:<digest>` 且与 cache key 一致。
离线导入 containerd 要建立精确 digest alias。
script/context ConfigMap 使用只读 `0444`，不为未知 non-root UID 增加写权限。

NetworkPolicy 的生效时机无法保证脚本从第一条指令起就禁止外联。
网络隔离依赖内核限制，固定 sleep 或 init probe 不提供这一保证。
当前 Localhost seccomp 契约只信任一个 Agent 本机 kubelet 节点：

```dotenv
AGENT_SANDBOX_K8S_SECCOMP_PROFILE=kuintessence/kq-no-network.json
AGENT_SANDBOX_K8S_SECCOMP_PROFILE_SHA256=<64-lowercase-hex>
AGENT_SANDBOX_K8S_SECCOMP_NODE_NAME=<agent-hostname-and-kubernetes-node-name>
AGENT_SANDBOX_K8S_SECCOMP_ROOT=/var/lib/kubelet/seccomp
AGENT_SANDBOX_NETWORK_ISOLATION=true
AGENT_SANDBOX_SECCOMP=true
```

Agent 核对 canonical regular-file/non-symlink、root ownership、父目录写保护、
SHA-256、唯一 x86-64 architecture 和 EPERM。profile 只允许 AF_UNIX，
拒绝其余 socket family，并无条件拒绝 `io_uring_setup`。
资产位于
[`seccomp-kubernetes-no-network.json`](../deploy/schedulers/k3s/seccomp-kubernetes-no-network.json)。

Agent 周期刷新证据，漂移即降级 capability；启动时未绑定 profile 的情况需要 restart。
workload、stager、collector 固定同一 node/profile，每次创建资源前重查 identity，
没有 RuntimeDefault fallback。无 WriteOnly output 的 OCI Sandbox 不创建 collector。
Sandbox 当前只使用上述已验证节点；其他节点需要独立 attestation。

Agent 保持非 root。若 kubelet root 不可遍历，不放宽宿主目录或把 Agent 加入 root group；
使用 systemd namespace 中的同目录只读 bind view：

```ini
[Service]
BindReadOnlyPaths=/var/lib/kubelet/seccomp:/opt/kuintessence-agent-seccomp
```

目标 mount point 预建为 root:root/0755，再设置 `AGENT_SANDBOX_K8S_SECCOMP_ROOT`。
这必须是同一目录树，不能用可能漂移的副本或 symlink。
隔离条件未满足时保持 `AGENT_SANDBOX_NETWORK_ISOLATION=false` 和 critical capability；
不能借普通 Job、SelfAccount 或 RootImpersonation 绕过。

### 工作流缺包自动安装

正式 `SoftwareUsecaseComputing` 在 named refs 解析时冻结软件和用例 revision。
签名用例的 `usecasePackageRevisionId` 指向不可变 spec；执行前数据输入校验也使用冻结引用。
Registry 普通 API 写入资产时，在同一事务内更新权限 outbox；须由既有 outbox worker
处理后才能在 enforce 模式使用，新建、替换与归档均不需要手工补资产关系。

缺包需求经资产 use/install 权限、算力中心策略和许可证判断后，调度器选择节点并复用
现有 software operation 和精确 spec 的材料 binding。作业保持 `pending`，
`softwareRequirements[].operationId` 关联安装；同一 Agent/spec 的并发需求复用在途操作。
安装成功且库存确认后重新调度，Agent 按受控 `spackExecution` 激活并执行。
安装失败、拒绝或等待超时会使节点失败；取消作业停止等待，不取消其他作业共享的安装。
等待超时沿用 `SERVER_JOB_COMPLETION_TIMEOUT_SEC`。Server 重启后的运行恢复仍受现有
工作流恢复机制限制，不提供独立安装调度器或持久工作流恢复器。

`NOASSERTION`/unknown 不默认允许自动安装。签名 LicensePolicy 的 `autoInstall` 必须是
`review-required`，并且同一资产同时具备以下未过期、未撤销的平台审批：

- 算力中心组织的 `provider-source-install` claim；
- 使用者用户或其当前组织的 `consumer-use` claim。

Registry 正式入口为 `POST /api/license-entitlement-claims`（经 Server 代理时加 `/software`），
请求包含 `assetId`、`entitlement`、`claimantKind`、`claimantId`、证据引用和说明，建议设置
`expiresAt`。算力中心 claim 还应填写 `providerOrgId`，并由对应组织管理员提交。
`expiresAt` 使用 UTC 时间，填写时须晚于当前时间。相同软件许可、主体、用途、证据与期限的
待审或已批准声明重复提交返回 HTTP 409，不同证据独立记录。

平台管理员通过 `GET /api/license-entitlement-claims` 核对软件版本、申请主体、提交人、
期限和证据。使用 `POST /api/license-entitlement-claims/<id>/approved` 批准待审声明，
同一路径的 `/rejected` 拒绝待审声明，`/revoked` 撤销已批准声明。请求体可含非敏感的
`reason`。撤销保留原审核人、时间与意见，列表另返回撤销时间、撤销人和原因。
状态冲突或批准已到期的声明返回 HTTP 409，客户端应重新读取记录。不存在的记录返回 HTTP 404。
审批按资产和主体匹配，不改变 signed policy；
`autoInstall: denied` 不能通过 entitlement 绕过。

审批也不替代资产安装权限、Agent operate 权限、安装策略、受信 release、精确材料 binding
及 Agent 的安装开关/site profile 配置。用户脚本无需也不得注入可信加载 shell；
后续 Bash Script 节点仍使用自己的签名 runtime。

### 算力方本地数据导入的根目录配置

平台的文件传输根目录不自动成为数据导入根目录。先登记专用数据目录，
再把其 UUID 写入 Agent 的 `AGENT_DATASET_ROOTS_JSON`，值为相对于
`AGENT_DATASET_ROOT` 的子目录（例如 `{"00000000-0000-4000-8000-000000000001":"public"}`）。
平台登记的绝对路径应与该目录相同。数据目录与作业工作区、受限材料目录不得重叠。
重启或重连 Agent 后，注册消息会上报配置的根目录 ID；导入页仅展示双方匹配的启用目录，
服务端在创建版本和扫描请求前再次检查。旧 Agent 未上报时需升级并重新注册。
导入的相对路径必须指向包含材料文件的目录，而非单个文件。

### 工作流版本与作业输出

工作流定义允许导出器携带 `schemaVersion: 2`，也兼容未声明版本的现有定义；
其他版本及未知字段仍会被拒绝，节点和连线仍需通过静态校验。

`expectedOutputs` 默认收集文本到作业的 `collectedOutputs`。
需要发布为云盘文件的输出还须在 `fileOutputDescriptors` 中声明相同的 descriptor。
文件页分别展示文本内容和文件下载状态；文本输出没有云盘文件不属于发布失败。

隔离运行环境页面将 Agent 明确关闭 Sandbox 的状态展示为“未启用”；
已启用但不满足安全条件的节点仍显示降级或严重异常，调度安全检查不变。
