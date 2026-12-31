# Changelog

## 2026-12-31 — 共享画廊与点赞

**本次发布需要执行数据库迁移**（此前几个发布不需要）：`npm run db:migrate`。迁移为纯增量，旧版本代码可继续运行。

### 共享画廊

- 用户在图库预览里把作品「发布到画廊」，可随时撤回；发布要求该图已有缩略图，避免瀑布流加载原图。
- 画廊视图：`.rd-grid` 瀑布流（CSS columns）、触底无限加载、`Lightbox` 大图左右翻页、复制提示词、下载、查看原图。
- 公开画廊**不显示作者用户名**：卡片与大图只展示模型与尺寸，`GET /api/gallery` 也不再返回 `authorName` / `authorId`；后台审核列表仍需要作者信息，通过 `includeAuthor` 显式开启。
- 入口：桌面顶栏第 5 段「画廊」、手机底栏第 5 格；画廊视图首次打开才挂载，不增加首页首屏请求；**每次切回画廊都会重新拉第一页**，别处下架/新发布的内容无需刷新整站即可看到。
- 图库新增「只看已发布」开关（与类型筛选叠加）与「画廊 / 已下架」角标。

### 审核

- 下架必须填写原因；下架后作品从画廊消失，作者图库里标注原因。
- `restore` 解除的是审核锁，与作品是否仍在画廊中无关：被下架后作者撤回的作品也能解锁重发。
- 管理员入口：画廊卡片（桌面 hover）、大图工具条、后台「画廊」Tab（状态筛选 + 作者/提示词搜索 + 恢复）。

### 点赞

- 新表 `gallery_likes`（复合主键 + 级联删除），接口 `POST /api/gallery/like` 显式传目标状态而非 toggle，重复点赞/取消幂等。
- 列表返回 `likeCount`（全局）与 `liked`（当前用户视角），聚合子查询实现，不额外往返、不改 keyset 分页。
- 前端乐观更新 + 失败回滚；卡片右下角常驻心形（0 也显示），大图工具条同名按钮联动。

### 安全

- `GET /api/images/[key]` 新增第四分支：仅当本人分支查空、无签名 token、无 `?owner=`、且是私有 storageKey 时才尝试；守卫条件抽成纯函数 `shouldTryGalleryBranch()`，16 种布尔组合穷举 + 变异测试覆盖。
- 画廊图片响应改为 `Cache-Control: private, max-age=60`（仅已发布且未下架）；私有图、下载、`check` 分支保持 `no-store`。
- 发布限流 30/小时，点赞限流 120/小时；只能给「已发布且未下架」的作品点赞。

### 画廊到期自动下架

- 后台「站点与内容 → 画廊审核」可设置「画廊作品自动下架 N 天」（0 = 关闭，上限 3650）。
- 到期只从画廊下架：记 `auto_retired_at`、清 `published_at`；**图片、点赞、作者图库全部保留**，也不加审核锁，作者可以再次发布。
- 人工下架（`takedown_at`，带审核锁）与到期下架刻意分开；后台「已下架 / 全部」都能看到并标注「到期自动下架」，管理员点「重新上架」即可恢复展示。
- 调度不引入 cron 或新密钥：画廊列表或后台审核列表被访问时机会式执行，同一进程每小时最多一次，并用 Postgres advisory lock 防并发。
- 迁移 `0036`：`site_settings.gallery_retention_days`（含 0-3650 的 check）、`image_generations.auto_retired_at`。

### 与既有清理流程的边界

- 后台「清理用户图片」**只清理未发布的作品**：已发布到画廊的作品会被保留，预览与弹窗会显示「保留的画廊作品 N 张」，需要先撤回才能清理。真实库验证：预览 `imageCount` 只算未发布，执行后已发布作品仍在。
- 作者删除自己的图、或管理员清理长时间未登录用户时，对应作品会正常从画廊消失（行被删、点赞随外键级联清除），这是预期行为。

### 数据模型

- `image_generations` 增 `published_at / takedown_at / takedown_by / takedown_reason` 与部分索引 `image_generations_published_idx`。
- 新增 `gallery_likes` 表；复合主键 `(image_id, user_id)` 的前缀已覆盖按图片查询，不再单建 `image_id` 索引（迁移 `0035` 删除了早期的冗余索引）。

### Verification

- `npm test` 665 个用例 658 pass / 0 fail / 7 DB 集成跳过。
- 新增数据库级回归 `src/app/api/images/gallery-gateway.integration.test.ts`：真实 Postgres + 真实文件，断言未登录 401、他人读私有图 404、已发布 200 且 `private, max-age=60`、下架后 404（含原图）、作者读自己未发布图 200 且 `no-store`。默认跳过，需要专用测试库：

  ```bash
  createdb deeproast_canvas_test_gallery
  DATABASE_URL=postgres://.../deeproast_canvas_test_gallery npm run db:migrate
  TEST_CANVAS_DATABASE_URL=postgres://.../deeproast_canvas_test_gallery npm test
  ```

  已验证它会真的变红：把 `canServeImageToViewer` 里的下架判断去掉，该用例立即失败。
- `tsc --noEmit` 0 错误（需 TypeScript ≥ 5.1；本仓库 `typescript: ^5`，5.0.2 会误报 `Response.json` / `AbortSignal.any` 等 38 条），ESLint 0 错误，`next build` 通过。
- 本机真实数据库 + 浏览器走查：发布/撤回/下架/恢复/审核锁/他人可见性/点赞幂等与视角隔离均通过；`next build` 通过。
- 发布前复核又修了三处入口/可达性问题：图库大图（`RedesignStudio`）此前没有发布按钮（只有没被引用的 `ImagePreviewModal` 有），后台审核页此前挂在「用户详情」的 Tab 里（实际操作上找不到），以及「已下架 + 作者撤回」的行在后台任何状态里都查不到导致作者永久无法重发。

## 2026-11-25 — UI/UX polish, brand unification and reliability fixes

Production release: `/opt/deeproast-releases/20261125-uiux-polish-v2` (BUILD_ID `SocmThaY5YN_4ySqoQRDT`). Previous rollback target: `20261125-uiux-polish` → `20261124-image26-ratio`.

### Reliability fixes

- Batch image generation now sends a per-slot `Idempotency-Key` (`<key>:<index>`), eliminating `409 IDEMPOTENCY_IN_PROGRESS` collisions between parallel slots.
- Retrying after a server-side failure uses a fresh `Idempotency-Key`; network-level retries keep the original key so they can safely replay.
- Single shared `pg.Pool` (`globalThis` guard, `max 10`, idle/connection timeouts) to prevent pool leaks on hot reload.
- Merged duplicate `users` queries in session resolution into one `SELECT`.
- Memoized the 2.8 MB prompt-library snapshot normalization.
- `sharp.cache(false)` + `sharp.concurrency(1)` in crop path to keep RSS under `MemoryMax=300M`.
- Store selectors wrapped in `useShallow` to stop root re-renders on every keystroke; image history now paginates with “加载更多历史作品”.
- Includes the `image26-ratio` capability/crop changes already running in production since 2026-11-24.

### Visual & UX

- Unified light “暖调画廊白” and dark “深焙暗房” tokens across Studio, Chat, Login, Canvas, Admin and all modals.
- Puppy brand mark (`brand-mark.png`) everywhere: top bar, mobile drawer, boot screen, chat empty state, canvas top bar, admin sidebar; new rounded favicons/PWA icons (`?v=puppy`).
- Replaced scattered emoji / text glyphs with a unified stroke icon set (`AppIcon`).
- Studio: removed the redundant kicker badge; mobile hides the inspiration example cards; style menu de-duplicated (single “无预设”); composer toolbar wraps instead of overflowing with long model names (character counter only shown at ≥ 500 chars).
- Infinite canvas: removed the prompt-library feature and placeholder toolbar buttons; added credit pill and theme toggle; removed accidental-click logout.
- Admin console: unified layout across all five modules, sticky breadcrumb top bar with refresh/theme toggle, grouped site settings with inline status, fixed negative credit input, Esc closes all admin modals.
- Inline conversation rename (no `window.prompt`), session-once skippable login intro, accessible dialogs.

### Verification

- `tsc --noEmit` 0 errors, ESLint 0 errors, `npm test` 571 pass / 6 DB-integration skipped, `test:uiux` 25/25, `test:interactions` 27/27, `next build` OK.
- Post-deploy browser check on `https://deeproast.sryze.cc` (desktop 1280/820 px, mobile 390 px, light & dark): 0 console errors.
- See `docs/operations/uiux-polish-release-2026-11-25.md` for deployment and rollback details.

## 2026-09-04 — Full production version recovery

### Restored product features

- Restored the complete mobile workspace and mobile administrator console from the preserved pre-hardening production source.
- Restored administrator-controlled registration IP limits, user/admin API Key management, multi-channel model routing, and announcement QR images.
- Restored the production image editing, invitation, donation, check-in, chat-history, and responsive administration flows that were absent from the incomplete Git snapshot.

### Security retained

- Kept authenticated private-image delivery, administrator owner-scoped image access, durable request idempotency, transactional credit reservations, bounded upstream requests, and public-HTTPS SSRF validation.
- Kept AES-256-GCM storage for user API Keys and the primary LLM Key, and extended the same encrypted-at-rest policy to model-channel API Keys.
- Restored bounded auth payloads, private legacy-image blocking, mandatory administrator seed passwords, signed v1 image URLs, and durable idempotency after an independent recovery review caught merge regressions.
- Added DNS-pinned, backpressure-aware outbound POST/stream transports for configurable channels, fail-closed channel routing, atomic channel/config updates, and transactional default-on registration IP enforcement.
- Preserved original error status during idempotent replay, refreshed signed v1 image URLs on replay, and propagated chat-image cancellation through the upstream call and credit refund path.
- Added fenced idempotency leases, stopped expired claims from being re-executed, and committed assistant messages with successful idempotency outcomes in one transaction.
- Preserved explicitly empty channel configurations through the browser and disabled chat/image actions when administrators have enabled no default model.
- Moved announcement QR, administrator contact, and donation uploads into the persistent data directory so immutable release switches do not discard them; public asset routes require a live database association.
- Added additive migrations `0021_model_channels.sql`, `0022_announcement_qr_image.sql`, and `0023_idempotency_leases.sql`; none drops or rebuilds production tables.

### Verification

- Passed all 249 Node tests, TypeScript checking, ESLint with zero warnings, and the default Next.js 16.3.2 Turbopack production build.
- See `docs/operations/production-version-recovery-2026-09-04.md` for the exact migration, deployment, verification, and rollback procedure.

## 2026-09-02 — Security hardening and repository cleanup

### Security and reliability

- Added durable request idempotency for chat, text-to-image, image-to-image, batch image editing, and the v1 image gateway.
- Moved new generated images outside `public/`, added authenticated ownership checks, and kept legacy image records behind the protected image route.
- Encrypted the administrator LLM API key with AES-256-GCM and added the migration command for legacy plaintext configuration.
- Closed administrator, model-catalog SSRF, credit-transaction, upstream-timeout, and private-image access gaps.

### Operations

- Added migrations `0018_request_idempotency_and_private_images.sql` and `0019_encrypt_llm_config_key.sql`.
- Added `docs/security-hardening.md` and `docs/operations/private-image-migration.md` with deployment, rollback, and environment-variable guidance.

## 2026-08-23 — Production security hardening

### Security and request boundaries

- Added bounded JSON request parsing and safer public error responses so internal provider and server details are not exposed to clients.
- Isolated model-catalog credentials, enforced enabled-model access, and added SSRF protections for outbound URLs and image downloads.
- Hardened chat and image service boundaries, including input-size limits, download validation, timeout handling, and safer upstream error mapping.
- Added application and reverse-proxy security headers, disabled the framework-identifying response header, and constrained proxy request sizes.

### Credit and data integrity

- Added atomic, durable credit reservations for chat and image operations, including precharge, settlement, and failure refunds.
- Added a persistent reservation identity to prevent duplicate credit operations during retries or concurrent requests.
- Added migrations `0015_checkin_reward.sql` and `0016_credit_reservation_identity.sql`.
- Made the daily check-in reward configurable from the admin settings and propagated the configured value through the API and user interface.

### Runtime and deployment

- Upgraded Next.js to 16.3.2 and Sharp to 0.35.3, refreshed the lockfile, and pinned the transitive Nano ID security override.
- Added versioned release directories with an atomic current-release symlink for safer deployments and rollback.
- Moved the application service to a dedicated low-privilege user with `NoNewPrivileges`, `PrivateTmp`, restart limits, and a memory cap.
- Added Cloudflare-only origin routing, trusted-proxy handling, Caddy security headers, and a persistent firewall service for published Docker ports.

### User-facing updates

- Added a donation shortcut in the main header when donation support is enabled.
- Updated wallet and sign-in state so the configured check-in reward is shown consistently before and after check-in.

### Upgrade notes

- Back up PostgreSQL data and uploaded images before applying the migrations.
- Install from the lockfile, run migrations and verification checks, build a fresh production bundle, then restart the application and proxy services.
- Review the supplied files under `ops/` before installing systemd, Caddy, or firewall configuration on a different host.

## 2026-08-22 — Invitation, announcements, and image editing

### User-facing updates

- Added end-to-end user invitations, including invitation links, invitation history, configurable rewards, and invitee rewards.
- Shortened newly generated invitation codes while preserving compatibility with legacy invitation links.
- Added an announcement bell with unread state and an announcement panel that works across desktop and mobile layouts.
- Refined the image-editing workbench with resizable panels, clearer input modes, mobile improvements, and a more consistent creation flow.
- Added support for per-image editing and target-image/reference-image editing, with batch results and partial-success reporting.

### Admin and API updates

- Added invitation management and reward configuration to the admin area.
- Added invitation-related registration and user APIs.
- Hardened invitation settings and history browsing.
- Refined image-editing endpoints, task handling, upstream error boundaries, and provider behavior.

### Data and reliability

- Added database migrations for the invitation system, short invitation codes, and invitee rewards:
  `0012_invitation_system.sql`, `0013_short_invitation_codes.sql`, and
  `0014_invitee_invitation_reward.sql`.
- Added and updated regression coverage for invitations, announcements, image-editing contracts and tasks, rate limits, provider behavior, and migration/seed policies.
- Added deployment hardening and verification checks.

### Documentation and deployment notes

- Refreshed the README and environment-variable guidance.
- Before deploying, run the database migrations, build the production bundle, and restart the application:

  ```bash
  npm run db:migrate
  npm run build
  npm start
  ```

- Keep production secrets out of Git and verify that the production build contains the latest source changes before restarting.
