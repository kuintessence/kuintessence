# E2E 冒烟测试

这些测试通过 HTTP 访问 Server，并读写测试数据库。

## 前置条件

1. 启动基础设施：

   ```bash
   bun run infra:up
   ```

2. 创建专用数据库，并在当前 shell 指定同一个 URL 供迁移、Server 和测试使用：

   ```bash
   docker compose --project-directory . -f deploy/compose/docker-compose.dev.yml exec postgres createdb -U kq kuintessence_unit_smoke
   export DATABASE_URL=postgres://kq:kq@localhost:5432/kuintessence_unit_smoke
   bun run db:migrate
   ```

3. 启动 Server：

   ```bash
   JWT_SECRET=dev-secret-at-least-32-chars-long-aaa \
   bun packages/server/src/index.ts &
   ```

基于 Testcontainers 的用例会创建独立的 PostgreSQL，并通过平台迁移入口初始化。要针对已有 Server 运行 HTTP 冒烟测试，请使用与该 Server 配对的专用测试数据库。

## 运行

```bash
bun run test:e2e
```

## 覆盖 Server URL

```bash
SERVER_URL=http://localhost:3097 bun run test:e2e
```

## 覆盖 Database URL

```bash
DATABASE_URL=postgres://user:pass@host:5432/kuintessence_unit_smoke bun run test:e2e
```

## 覆盖范围

| 步骤 | 检查内容                                                       |
| ---- | -------------------------------------------------------------- |
| 1    | `GET /api/health` 返回 `{ status: "ok" }`                      |
| 2    | `POST /api/auth/login` 返回 JWT 和当前配置的有效期 `expiresIn` |
| 3    | 受保护路由在无 Authorization header 时返回 401                 |
| 4    | `POST /api/jobs` 提交作业，返回 `status: pending`              |
| 5    | `GET /api/jobs/:id` 按 ID 获取作业                             |
| 6    | `GET /api/jobs` 列表包含已提交作业                             |
| 7    | `GET /api/agents` 返回数组（可为空，不要求 Agent）             |
| 8    | `POST /api/jobs/:id/cancel` 将作业转为 `cancelled`             |
| 9    | 查询未知 UUID 的 `GET /api/jobs/:id` 返回 404                  |
| 10   | 非法 email 登录返回 400                                        |
| 11   | 非法 role 登录返回 400                                         |

## 说明

- 显式设置 `SERVER_URL` 时，健康检查失败会使 smoke 失败。仅使用默认本地地址且服务不可用时才跳过。
- 测试通过 `afterAll` 清理创建的 jobs 和 user 记录。
- 上述 smoke 流程可在没有 Agent 的环境运行；未配置 dispatcher 时，作业可能保持 pending。
- Agent 与调度器交互由全栈 fixture 和集成测试覆盖。CLI → Server → Agent → scheduler → results 全链路需使用 Slurm 容器 fixture 或测试集群。
- `bun run test` 不包含 E2E，使用 `bun run test:e2e` 单独运行。
- GitHub Actions 中手动触发 `CI` 并启用 `run_runtime_checks`，会运行完整 E2E slice。
  全栈 fixture 按需启动 `rustfs/rustfs:1.0.0`，使用 `rustfs/rc:v0.1.36`
  执行与部署相同的初始化脚本，不再依赖 MinIO server/mc 镜像。
- 通用工作流 E2E 的 `kq-e2e-shell` 是测试专用 Spack 替身，不执行真实安装。
  仅对该包的合法 `load --sh` 返回固定激活变量，stdio 作业断言该变量已传入；
  未知包和不支持的调用返回失败。生产 Agent 的空激活脚本拒绝规则不变。
  真实 recipe/source 交付、受管安装和科学结果由
  [Spack 专项验收](../../deploy/pr-test/README.md#spack-工作流闭环)独立验证。
- Slurm 容器显式配置 `host.docker.internal:host-gateway`，让 Linux Docker Engine
  上的文件 staging 能访问宿主发布的 RustFS 端口；保留预签名 URL 的原始 Host。
- `rustfs-storage.test.ts` 使用普通 IAM 用户验证 multipart、Range、COMPLIANCE copy、
  version ID、direct PUT/delete 拒绝，以及重复初始化和密钥轮换。
- QoS 传递用例在作业运行期间用 `scontrol write batch_script` 保存 Slurm 实际接收的
  脚本，验证 partition/QoS 指令。此 fixture 未启用 QoS accounting，不验证 QoS 限额策略。
- 缺失 ByVersion 模板或模板 YAML 无效时，Server 在提交阶段返回 HTTP 400；
  E2E 同时检查 CLI 失败退出、错误信息以及没有新建 workflow run/job。
