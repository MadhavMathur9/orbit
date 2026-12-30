#!/usr/bin/env bash
set -euo pipefail

# Bootstrap Ubuntu 24.04 EC2 (t3.small) for ORBIT full-stack Docker Compose deployment
export DEBIAN_FRONTEND=noninteractive

apt-get update -y
apt-get install -y ca-certificates curl git gnupg

# Install Docker Engine + Compose plugin
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" > /etc/apt/sources.list.d/docker.list
apt-get update -y
apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin

# Add 2 GB swap so t3.small (2 GB RAM) builds & runs comfortably
if [ ! -f /swapfile ]; then
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

mkdir -p /opt/orbit
cd /opt/orbit
if [ ! -d .git ]; then
  git clone https://github.com/MadhavMathur9/orbit.git .
else
  git pull --ff-only
fi

echo "Bootstrap complete. Create /opt/orbit/.env from .env.example and run: docker compose up -d --build"
