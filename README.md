# 课件文字编辑器（在线版）

**在线地址：<https://andrew-pei.github.io/scitech-editor/>**

用来修改 `Andrew-Pei/scitech-edu`（初一科技课互动课件总仓）里课件的文字：把散落在 `steps` 数据、辅助函数、DOM 里的文字抽成表单，逐项修改；改完直接提交到 `main`，GitHub Pages 约 1 分钟自动重新部署。

整个应用是**单个零依赖的 HTML 文件**（`index.html`），直接跑在 GitHub Pages 上，不经过任何服务器。

---

## 30 秒上手

1. 打开 <https://andrew-pei.github.io/scitech-editor/>。
2. 登录 GitHub（下面三种方式任选其一，见下一节）。
3. 下拉框选一份课件（如 `drone · 动手造一台无人机 — index.html`）。
4. 左侧点站，右侧逐项改字；顶栏实时显示「已改 N 处」和语法校验结果。
5. 点「预览」看效果 → 点「提交到 GitHub」→ 写提交说明 → 提交。线上页面约 1 分钟后自动更新。

> 只在本地改字、不提交：切到「本地文件」→ 选 `index.html` → 改完点「下载 HTML」。也可以把 `index.html` 下载到本机双击打开（Chrome / Edge），功能完全一样。

## 登录方式（都不用反复输 Token）

| 方式 | 怎么做 | 说明 |
|---|---|---|
| **① 记住登录（默认，推荐）** | 点 Token 输入框旁的「创建 Token ↗」→ GitHub 会打开**已预填好**的表单（名称 courseware-editor、90 天、Contents = Read and write）→ Repository access 选 `Only select repositories` 勾 `scitech-edu` → Generate → 复制粘贴到 Token 框 → 连接。保持「记住」勾选。 | 凭据只存在这台电脑的浏览器里，下次打开**自动连接、自动回到上次编辑的课件**。 |
| **② 免输入书签** | 登录后点右上角 `?` → 第五节 → 「生成免输入书签链接」→ 把生成的网址存成浏览器书签。 | 书签网址形如 `…/scitech-editor/#token=xxx`；以后点书签打开就是已登录。`#` 片段不会发给服务器，但**等同于你的 Token，别外传**。 |
| **③ 用 GitHub 登录（可选，不碰 Token）** | 按 [`relay/README.md`](relay/README.md) 部署一个登录中转（Cloudflare Worker，免费，3 分钟）+ 建一个 OAuth App → 在编辑器里点「一键登录设置」填入地址与 Client ID → 顶部出现「用 GitHub 登录」。 | 点击后弹出一次性代码 → 在 GitHub 授权页输入 → 自动登录。只申请 `public_repo` 权限。 |

**为什么没有开箱即用的「用 GitHub 登录」按钮？** GitHub 的设备码登录接口 `github.com/login/device/code` 不返回 CORS 响应头（浏览器实测直接 `blocked by CORS policy`），纯静态页面（GitHub Pages）无法直接调用，必须有一个极小的中转。中转代码在 [`relay/cloudflare-worker.js`](relay/cloudflare-worker.js)，只转发两个固定请求、不保存任何凭据、不需要 Client Secret。另外，「完全不用登录就能写你仓库」的静态方案意味着把写权限暴露给所有访问者，所以不做。

## 能改什么

- **每站的标题、目录标签、引导语、答案揭示**（引导语支持「强调 / 加粗」两种格式）
- **交互区文字**：按钮、选项卡片、滑块标签、表格表头等
- **封面 / 结束页 / 浏览器标题 / 目录名称**
- **其他脚本文案**：提示语、反馈语、练习题题干与选项等散落文字

只替换对应文字片段，其余代码与数据一字节不动；每次改动自动做脚本语法校验，校验不过无法提交。

## 目录结构

```
index.html                 构建产物（Pages 直接发布它）
src/
  template.html            页面骨架
  app.css                  深色主题样式
  core.js                  解析 / 字节级回写 / 语法校验（自写 JS 词法器，不执行 eval）
  app.js                   界面与 GitHub 交互、登录（记住 / 书签 / 设备码）
build.py                   把 src/ 内联成单文件 index.html
relay/
  cloudflare-worker.js     一键登录中转（Cloudflare Worker）
  README.md                中转部署步骤 + OAuth App 创建步骤
```

本地构建：`python build.py`（重新生成 `index.html`）。开发期测试（解析往返、浏览器端到端、登录流程、中转单测等）在工作区 `courseware-editor/test/` 里维护。

## 边界与提醒

- 凭据（Token / OAuth 授权）只保存在浏览器 `localStorage`，不会发给 GitHub 以外的任何地址。
- 改「目录标签」含「第 N 站 · …」时请保留「第 N 站」前缀；带 `${…}` 的动态片段不在可编辑列表里。
- 提交冲突（文件刚在别处被改过）时会提示，重新载入该课件再改即可。
- 「免输入书签」不要把链接发到群里或存在公用电脑上；要作废就到 GitHub → Settings → Applications / Developer settings 撤销对应凭据。
