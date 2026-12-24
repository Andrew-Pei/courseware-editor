/**
 * 课件编辑器 · 一键登录中转（Cloudflare Worker，免费版即可）
 *
 * 为什么需要它：GitHub 的设备码登录接口（github.com/login/device/code）不返回 CORS 头，
 * 浏览器里的网页无法直接调用；这个 Worker 只做一件事——替你转发这两个请求并补上 CORS 头。
 * 它不存储任何凭据，也拿不到用户的 Token（Token 由页面直接向 GitHub 轮询，不经过这里落盘）。
 *
 * 接口：
 *   GET  /              健康检查
 *   POST /device/code   body: { client_id, scope }                → GitHub 的 { device_code, user_code, verification_uri, expires_in, interval }
 *   POST /device/token  body: { client_id, device_code, grant_type } → GitHub 的 { access_token } 或 { error }
 *
 * 环境变量（Cloudflare 控制台 → Worker → Settings → Variables）：
 *   ALLOWED_ORIGINS  允许调用的页面来源，逗号分隔，默认 https://andrew-pei.github.io
 *   CLIENT_ID        可选；设置后强制使用这个 OAuth App 的 Client ID，忽略请求里的 client_id
 */

const DEFAULT_ORIGINS = 'https://andrew-pei.github.io';
const GITHUB_DEVICE_CODE = 'https://github.com/login/device/code';
const GITHUB_ACCESS_TOKEN = 'https://github.com/login/oauth/access_token';

function corsHeaders(origin, allowed) {
  return {
    'Access-Control-Allow-Origin': allowed ? origin : 'null',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
    'Cache-Control': 'no-store'
  };
}

function json(obj, status, headers) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, headers)
  });
}

export default {
  async fetch(request, env) {
    env = env || {};
    const url = new URL(request.url);
    const route = url.pathname.replace(/\/+$/, '') || '/';
    const origin = request.headers.get('Origin') || '';
    const list = String(env.ALLOWED_ORIGINS || DEFAULT_ORIGINS).split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    const allowed = list.indexOf('*') >= 0 || list.indexOf(origin) >= 0;
    const cors = corsHeaders(origin, allowed);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: allowed ? 204 : 403, headers: cors });
    }
    if (request.method === 'GET' && route === '/') {
      return json({ ok: true, service: 'courseware-editor-oauth-relay', routes: ['/device/code', '/device/token'] }, 200, cors);
    }
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, cors);
    if (!allowed) {
      return json({ error: 'origin_not_allowed', error_description: '来源 ' + origin + ' 不在 ALLOWED_ORIGINS 白名单内' }, 403, cors);
    }

    let body = null;
    try { body = await request.json(); } catch (e) { body = null; }
    if (!body || typeof body !== 'object') return json({ error: 'bad_request', error_description: 'body 必须是 JSON 对象' }, 400, cors);

    let target, payload;
    if (route === '/device/code') {
      target = GITHUB_DEVICE_CODE;
      payload = {
        client_id: env.CLIENT_ID || body.client_id,
        scope: typeof body.scope === 'string' && body.scope ? body.scope : 'public_repo'
      };
    } else if (route === '/device/token') {
      target = GITHUB_ACCESS_TOKEN;
      payload = {
        client_id: env.CLIENT_ID || body.client_id,
        device_code: body.device_code,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
      };
    } else {
      return json({ error: 'not_found' }, 404, cors);
    }
    if (!payload.client_id) return json({ error: 'missing_client_id', error_description: '缺少 client_id' }, 400, cors);
    if (!payload.device_code && route === '/device/token') return json({ error: 'missing_device_code' }, 400, cors);

    let up;
    try {
      up = await fetch(target, {
        method: 'POST',
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json',
          'User-Agent': 'courseware-editor-relay'
        },
        body: JSON.stringify(payload)
      });
    } catch (e) {
      return json({ error: 'upstream_unreachable', error_description: String((e && e.message) || e) }, 502, cors);
    }
    const text = await up.text();
    return new Response(text, {
      status: up.status,
      headers: Object.assign(cors, { 'Content-Type': 'application/json; charset=utf-8' })
    });
  }
};
