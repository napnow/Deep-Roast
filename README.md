# 深焙 Deep Roast

> 2026-09-04：已恢复完整的手机端工作台、手机管理端、注册 IP 限制、模型通道、API Key 管理和公告二维码，同时保留私有图片、请求幂等、事务扣费、SSRF 防护及密钥加密。升级生产环境时需依次执行 `npm run db:migrate`、`npx tsx scripts/migrate-llm-config-key.ts` 和 `npm run db:migrate-channel-keys`。完整说明见 `docs/operations/production-version-recovery-2026-09-04.md`。

深焙（Deep Roast）是一个面向个人和小团队的自托管 AI 创作工作台，支持文生图、图生图、反推提示词、对话和图库管理。

项目地址：[github.com/napnow/Deep-Roast](https://github.com/napnow/Deep-Roast)

## 功能

- 文生图：提示词、风格预设、尺寸、批量生成
- 图生图：
  - 逐图编辑：每张输入图可以使用独立修改提示词
  - 参考图模式：一张目标图配合一张或多张参考图
  - 最多 5 张输入图，批量输出最多 5 张
  - 参考图模式目前仅支持 gpt-image-2
- 反推提示词：从图片生成可编辑的提示词
- 图库：缩略图、原图预览、下载、删除和历史记录；「只看已发布」筛选与发布状态角标
- 画廊：登录用户把作品手动发布到站内共享画廊，瀑布流浏览、大图翻页、复制提示词、下载、点赞
- 画廊审核：管理员在画廊就地或后台下架/恢复，下架需填原因，作者不能自行解除
- 对话：流式聊天和会话历史
- 积分：签到、消费记录和管理员调配
- 管理后台：用户、图片、画廊、公告、风格、站点设置和 API Key 管理
- 安全保护：密码策略、登录失败锁定、IP/用户限流、API Key 加密存储
- OpenAI 兼容上游：可接入豆包、Grok、GPT Image、Gemini 以及其他兼容网关

> 项目默认按单实例、小团队场景设计。图像推理由外部 API 或网关完成，服务器不需要 GPU。

## 技术栈

- Next.js App Router
- React
- TypeScript
- PostgreSQL
- Drizzle ORM
- Node.js
- 可选 Redis（多实例部署时共享限流计数）

## 环境要求

| 依赖 | 要求 |
| --- | --- |
| Node.js | 18+，推荐 20 LTS |
| npm | 9+ |
| PostgreSQL | 14+ |
| Redis | 可选；多实例部署建议配置 |

## 快速开始

### 1. 安装项目

```bash
git clone https://github.com/napnow/Deep-Roast.git
cd Deep-Roast
npm install
```

### 2. 配置环境变量

```bash
cp .env.example .env.local
```

至少配置：

```env
DATABASE_URL=postgres://USER:PASSWORD@localhost:5432/deep_roast
JWT_SECRET=replace-with-a-long-random-string
ADMIN_PASSWORD=replace-with-a-strong-password
```

生成随机密钥示例：

```bash
openssl rand -base64 32
```

### 3. 初始化数据库

创建 PostgreSQL 数据库后执行：

```bash
npm run db:migrate
npm run db:seed
```

首次 seed 创建管理员时，必须设置 ADMIN_PASSWORD。项目不会使用默认管理员密码；如果管理员账号已经存在，后续 seed 不会修改现有密码。

默认管理员用户名为：

```text
admin
```

### 4. 启动开发环境

```bash
npm run dev
```

打开 <http://localhost:3000>。

### 5. 构建生产环境

```bash
npm run build
npm start
```

生产环境建议使用 systemd、Docker 或其他进程管理器，并在前面配置 HTTPS 反向代理。

## 环境变量

### 核心配置

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| DATABASE_URL | 是 | PostgreSQL 连接串 |
| JWT_SECRET | 是 | JWT 签名密钥，生产环境必须使用强随机值 |
| ADMIN_PASSWORD | 首次 seed 时 | 新建管理员时使用；已有管理员不会被修改 |
| API_KEY_ENCRYPTION_KEY | 使用 API Key 功能时 | 32 字节 Base64 密钥，用于 AES-256-GCM 加密 |
| DEEPROAST_DATA_DIR | 使用私有图库时 | `public/` 之外的持久化数据目录，例如 `/var/lib/deeproast` |
| IMAGE_URL_SIGNING_KEY | API 网关返回图片 URL 时 | 独立随机密钥；未设置时暂回退到 `JWT_SECRET` |
| PUBLIC_APP_URL | API 网关/邀请链接时 | HTTPS 根域名，例如 https://example.com |
| REGISTRATION_BYPASS_IPS | 否 | 允许单 IP 注册多个账号的 IP，逗号分隔 |

### 限流与上游服务

| 变量 | 说明 |
| --- | --- |
| REDIS_URL | 可选。配置后使用 Redis 共享限流；未配置时单实例自动使用内存限流 |
| ARK_API_KEY | 通用 OpenAI 兼容模型密钥 |
| GROK_API_KEY / GROK_BASE_URL | Grok 上游配置 |
| GPT_IMAGE_KEY / GPT_IMAGE_BASE_URL | GPT Image 上游配置 |
| GEMINI_API_KEY / GEMINI_BASE_URL | Gemini 上游配置 |
| TELEGRAM_BOT_TOKEN | 可选，Telegram 相关功能使用 |

LLM 和图像上游也可以在应用管理设置中配置。生产环境不要把真实密钥提交到 Git。

## 图片访问与请求幂等

新图片写入 `DEEPROAST_DATA_DIR/images`，通过 `/api/images/<key>` 按用户归属读取；不要直接把图片放入 `public/images`。产生上游调用或扣费的请求应发送稳定且唯一的 `Idempotency-Key`，重试同一业务时复用原值。

## 图生图 API

单图编辑：

```http
POST /api/image-edit
```

逐图编辑示例：

```json
{
  "mode": "per-image",
  "items": [
    {
      "image": "data:image/png;base64,...",
      "prompt": "把背景改成黄昏海边",
      "targetIndex": 0
    }
  ],
  "model": "gpt-image-2",
  "size": "1024x1024"
}
```

目标图 + 参考图示例：

```json
{
  "mode": "reference",
  "targetImage": "data:image/png;base64,...",
  "referenceImages": [
    "data:image/png;base64,..."
  ],
  "prompt": "参考参考图的色彩和构图修改目标图",
  "model": "gpt-image-2",
  "size": "1024x1024"
}
```

批量图生图：

```http
POST /api/image-edit/batch
```

批量接口返回 images、total、succeeded、failed 和 lastError，支持部分成功结果。上游 5xx 详情不会直接返回给客户端。

其他常用接口：

| 接口 | 用途 |
| --- | --- |
| POST /api/image | 文生图 |
| POST /api/reverse-prompt | 图片反推提示词 |
| POST /api/v1/images/generations | OpenAI 兼容文生图网关 |
| GET /api/image-history | 当前用户图库历史 |

默认保护限制包括：普通生图每用户每分钟 10 次、图生图每分钟 10 次、批量图生图每分钟 3 次、反推提示词每分钟 10 次。具体业务限制以后端实现为准。

## 常用命令

| 命令 | 说明 |
| --- | --- |
| npm run dev | 启动开发服务器 |
| npm run build | 构建生产版本 |
| npm start | 启动生产服务器 |
| npm test | 运行测试 |
| npm run lint | 运行 ESLint |
| npm run db:generate | 根据 schema 生成迁移 |
| npm run db:migrate | 执行数据库迁移 |
| npm run db:seed | 初始化默认配置和管理员 |
| npm run db:studio | 打开 Drizzle Studio |

提交修改前建议至少运行：

```bash
npm test
npx tsc --noEmit
npm run lint
```

## 生产安全清单

- 使用强随机 JWT_SECRET
- 新数据库首次 seed 时设置强 ADMIN_PASSWORD
- 不要把 .env.local、.env.production、API Key 或用户图片提交到仓库
- API_KEY_ENCRYPTION_KEY 必须长期保存，轮换前先规划旧数据迁移
- 公开部署前评估是否关闭开放注册
- 使用 HTTPS，并正确设置 PUBLIC_APP_URL
- 单实例可以使用内存限流；多实例部署应配置 Redis
- 定期备份 PostgreSQL 和 public/images
- 为磁盘、内存、Swap、上游错误和请求延迟设置监控

## License

[MIT](./LICENSE)


## 安全开发与发布

- 推荐 Node.js 22 LTS（当前生产为 22.22.2）；使用 `npm ci` 安装锁文件指定的依赖，不复用旧版本 `node_modules`。
- 提交前执行 `npm test`、`npm run typecheck`、`npm run lint`；测试默认最多使用两个并发进程。
- 低内存生产机器不要运行安装、测试或构建。应在 Linux 开发机/CI 构建并验证产物，再发布到独立 release 目录。
- 不覆盖运行中的 release；保留旧 release 和回滚入口，且不得把 `.env.production`、用户图片、数据库备份、开发快照提交到仓库。
- 对外生图 API 的部分成功响应保留标准 `created` / `data`，并增加 `partial`、`requested`、`errors`。只对成功结果计费；同一请求 ID 可重放结果。
- 图生图结果的 `refundPending: true` 表示仍有积分退款待处理，客户端必须展示提示，不能将其当作已经完成退款。

发布前必须同时确认运行目录、构建版本和源码提交，不能把服务器工作仓库等同于正在运行的 release。
