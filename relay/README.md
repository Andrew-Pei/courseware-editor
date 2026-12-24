# 一键登录中转（可选）

目标：让编辑器**不用粘贴 Token**，点「用 GitHub 登录」→ 在 GitHub 页面输入一次性代码 → 自动登录。

## 为什么需要一个小中转

GitHub 的设备码登录接口 `https://github.com/login/device/code` **不返回 CORS 头**（实测浏览器会直接报
`blocked by CORS policy`），所以纯静态网页（GitHub Pages）没法直接调用它。
`cloudflare-worker.js` 只做一件事：把 `/device/code` 和 `/device/token` 两个请求转给 GitHub，并补上
`Access-Control-Allow-Origin`。**它不保存任何凭据**，也不需要 Client Secret（设备码流程不需要）。

## 部署步骤（约 3 分钟，免费）

### 方式 A：Cloudflare 网页控制台（不用装任何工具）

1. 打开 <https://dash.cloudflare.com/> → 左侧 **Workers & Pages** → **Create** → **Create Worker**。
2. 名字填 `courseware-editor-oauth`（或任意）→ **Deploy**。
3. 点 **Edit code**，把本目录 `cloudflare-worker.js` 的全文替换进去 → 右上角 **Deploy**。
4. 记住地址，形如 `https://courseware-editor-oauth.<你的子域>.workers.dev`。
5. （可选但推荐）**Settings → Variables and Secrets**：
   - `CLIENT_ID`：填你的 OAuth App Client ID，把中转锁定到这个应用；
   - `ALLOWED_ORIGINS`：默认已是 `https://andrew-pei.github.io`，要允许别的来源用逗号分隔添加，`*` 表示全部。
6. 浏览器打开 `https://courseware-editor-oauth.<你的子域>.workers.dev/`，看到
   `{"ok":true,"service":"courseware-editor-oauth-relay",...}` 就说明部署成功。

### 方式 B：命令行（已装 Node）

```bash
npx wrangler deploy relay/cloudflare-worker.js --name courseware-editor-oauth --compatibility-date 2026-01-01
```

## 再建一个 OAuth App（拿 Client ID）

1. GitHub 头像 → **Settings** → **Developer settings** → **OAuth Apps** → **New OAuth App**。
2. Application name：随意（如 `课件编辑器`）；
   Homepage URL：`https://andrew-pei.github.io/courseware-editor/`；
   Authorization callback URL：随便填一个网址（设备码流程用不到）。
3. **勾选 Enable Device Flow** → **Register application** → 复制 **Client ID**（形如 `Ov23li…`）。

## 在编辑器里启用

1. 打开编辑器页面 → 顶部点「一键登录设置」。
2. 中转地址填 `https://courseware-editor-oauth.<你的子域>.workers.dev`，Client ID 填刚复制的值 → 保存。
3. 顶部出现「用 GitHub 登录」：点击 → 弹出一次性代码（如 `ABCD-1234`）→ 点「打开 GitHub 授权页」→
   在 GitHub 输入代码并点 **Authorize** → 页面自动完成登录并列出课件。

## 说明

- 申请的权限是 `public_repo`（读写你的公开仓库），够用；授权得到的 Token 存在浏览器本地，可在
  GitHub → Settings → Applications 里随时撤销。
- 中转只转发两个固定地址，请求字段做了白名单，不存日志也不落盘。
- 不想折腾中转也完全没问题：编辑器支持粘贴一次 Token 并记住，或者用「免输入书签」，一样免去每次输入。
