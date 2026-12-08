# 一键部署到远程 Linux 服务器（配置通过环境变量或本地 .env.deploy 提供，不写入仓库）
# .env.deploy 示例（已加入 .gitignore）：
#   DEPLOY_HOST=1.2.3.4
#   DEPLOY_USER=ubuntu
#   DEPLOY_DIR=~/read-app
#   SITE_DOMAIN=your-domain.example.com
$ErrorActionPreference = "Stop"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path

$deployEnvFile = Join-Path $scriptDir ".env.deploy"
if (Test-Path $deployEnvFile) {
    Get-Content $deployEnvFile | ForEach-Object {
        $line = $_.Trim()
        if ($line -and -not $line.StartsWith("#") -and $line.Contains("=")) {
            $kv = $line.Split("=", 2)
            $k = $kv[0].Trim()
            $v = $kv[1].Trim()
            if (-not [Environment]::GetEnvironmentVariable($k)) {
                [Environment]::SetEnvironmentVariable($k, $v, "Process")
            }
        }
    }
}

$deployHost = $env:DEPLOY_HOST
$deployUser = if ($env:DEPLOY_USER) { $env:DEPLOY_USER } else { "ubuntu" }
$deployDir  = if ($env:DEPLOY_DIR)  { $env:DEPLOY_DIR }  else { "~/read-app" }
$siteDomain = $env:SITE_DOMAIN

if (-not $deployHost) {
    throw "缺少 DEPLOY_HOST。请在项目根目录创建 .env.deploy（已加入 .gitignore）或设置环境变量 DEPLOY_HOST 与 SITE_DOMAIN。"
}

$pkg = Join-Path $env:TEMP "read-web-deploy.tar.gz"

Write-Host "==> 1. 打包应用..."
& "$env:SystemRoot\System32\tar.exe" --exclude=node_modules --exclude=dist --exclude=data --exclude=.env --exclude=.env.local --exclude=.env.deploy --exclude=.git --exclude=测试内容 -czf $pkg -C $scriptDir .
if ($LASTEXITCODE -ne 0) { throw "tar 打包失败" }

Write-Host "==> 2. 上传到 $deployHost ..."
scp -o BatchMode=yes $pkg "${deployUser}@${deployHost}:~/read-web-deploy.tar.gz"

Write-Host "==> 3. 服务器重建并重启..."
$ensureDomainCmd = if ($siteDomain) {
    "if [ -f .env ] && ! grep -q '^SITE_DOMAIN=' .env; then echo 'SITE_DOMAIN=${siteDomain}' >> .env; fi && "
} else {
    ""
}
$remoteCmd = "mkdir -p ${deployDir} && tar -xzf ~/read-web-deploy.tar.gz -C ${deployDir} && cd ${deployDir} && ${ensureDomainCmd}sudo docker compose up -d --build && sudo docker compose restart caddy && sudo docker ps --format '{{.Names}}: {{.Status}}'"
ssh -o BatchMode=yes "${deployUser}@${deployHost}" $remoteCmd

if ($siteDomain) {
    Write-Host "==> 4. 健康检查 (https://$siteDomain) ..."
    Start-Sleep -Seconds 3
    $h = Invoke-RestMethod "https://${siteDomain}/api/health"
    Write-Host "✅ 上线成功:" ($h | ConvertTo-Json -Compress)
} else {
    Write-Host "✅ 部署命令已执行（未设置 SITE_DOMAIN，跳过 HTTPS 健康检查）"
}
