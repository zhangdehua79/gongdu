#!/usr/bin/env bash
set -euo pipefail

echo "==> 1. 检查 Docker 与 Docker Compose..."
if ! command -v docker >/dev/null 2>&1; then
  echo "正在安装 Docker..."
  curl -fsSL https://get.docker.com | sh
  sudo systemctl enable --now docker
fi

if [ ! -f .env ]; then
  echo "==> 2. 初始化 .env 配置..."
  cp .env.example .env
  SECRET=$(openssl rand -hex 24)
  sed -i "s|SESSION_SECRET=.*|SESSION_SECRET=${SECRET}|" .env
  echo "已生成 .env（默认邀请码：READ2026,FRIENDS）。如需配置全局 AI Key，请稍后编辑 .env 并执行 docker compose restart app"
fi

echo "==> 3. 构建并启动服务（含 Caddy 自动申请 HTTPS 证书）..."
sudo docker compose up -d --build

SITE_DOMAIN=$(grep -E '^SITE_DOMAIN=' .env 2>/dev/null | tail -n 1 | cut -d= -f2- || true)
SITE_DOMAIN=${SITE_DOMAIN:-your-domain.example.com}

echo ""
echo "✅ 部署完成！稍等 10-20 秒让 Caddy 签发 HTTPS 证书，然后访问："
echo "   https://${SITE_DOMAIN}"
