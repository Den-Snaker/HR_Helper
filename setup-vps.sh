#!/bin/bash

# HR Helper VPS Setup Script
# Run as root on fresh Ubuntu 22.04/24.04 server

set -e

SERVER_IP="83.166.245.83"
DOMAIN="hr.ctpco.ru"
APP_DIR="/var/www/hr-helper"

echo "=== HR Helper VPS Setup ==="
echo "Server IP: $SERVER_IP"
echo "Domain: $DOMAIN"
echo ""

# Require operator-provisioned configuration and runtime before touching the host.
if [ ! -f "$APP_DIR/package.json" ] || [ ! -f "$APP_DIR/.env" ]; then
    echo "Provision the checkout and a private .env under $APP_DIR before running this legacy installer." >&2
    exit 1
fi
if ! command -v node > /dev/null || ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) < 22 ? 1 : 0)'; then
    echo "Install a supported Node.js (24 LTS recommended) before running this legacy installer." >&2
    exit 1
fi
node --version
npm --version

# Update system
echo "[1/6] Updating system..."
apt update && apt upgrade -y

# Install PM2
echo "[2/6] Installing PM2..."
npm install -g pm2
pm2 startup systemd -u root --hp /root

# Install Nginx
echo "[3/6] Installing Nginx..."
apt install -y nginx

# Install Certbot for SSL
echo "[4/6] Installing Certbot..."
apt install -y certbot python3-certbot-nginx

# Configure firewall
echo "[5/6] Configuring firewall..."
ufw allow 22/tcp   # SSH
ufw allow 80/tcp    # HTTP
ufw allow 443/tcp   # HTTPS
ufw --force enable

# Use the operator-provisioned checkout.
echo "[6/6] Preparing application..."
cd "$APP_DIR"

# Install dependencies
echo "Installing dependencies..."
npm ci --omit=dev --ignore-scripts

# Configure Nginx
echo "Configuring Nginx..."
cat > /etc/nginx/sites-available/hr.ctpco.ru << 'NGINX_CONF'
server {
    listen 80;
    server_name hr.ctpco.ru;

    location / {
        proxy_pass http://127.0.0.1:5001;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_cache_bypass $http_upgrade;
        proxy_read_timeout 300s;
        proxy_connect_timeout 75s;
    }
}
NGINX_CONF

# Enable site
ln -sf /etc/nginx/sites-available/hr.ctpco.ru /etc/nginx/sites-enabled/
rm -f /etc/nginx/sites-enabled/default

# Test Nginx config
nginx -t

# Restart Nginx
systemctl restart nginx

# Start application with PM2
echo "Starting application..."
cd "$APP_DIR"
pm2 delete hr-helper 2>/dev/null || true
pm2 start src/server.js --name hr-helper
pm2 save

# Get SSL certificate
echo ""
echo "=== SSL Certificate Setup ==="
echo "Run this command to get SSL certificate:"
echo "certbot --nginx -d hr.ctpco.ru"
echo ""

echo "=== Setup Complete ==="
echo ""
echo "Application URL: https://hr.ctpco.ru"
echo "Local URL: http://localhost:5001"
echo ""
echo "Useful commands:"
echo "  pm2 logs hr-helper    # View logs"
echo "  pm2 restart hr-helper # Restart app"
echo "  pm2 status            # Check status"