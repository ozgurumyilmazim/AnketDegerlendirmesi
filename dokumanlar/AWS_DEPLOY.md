# AWS Üzerinde Üretim Kurulumu (Tek EC2 + Docker Compose)

Bu doküman projeyi **tek bir EC2 sunucusunda, mevcut Docker Compose yapısıyla** (PostgreSQL container + PostgREST + nginx + upload_service + mail_service + Cloudflare Tunnel) çalıştırmak için adım adım runbook'tur.

Veritabanı yönetilen bir servis (RDS) değil, projenin kendi `db` container'ıdır. Bu sayede:

- kurulum herhangi bir Docker host'una (AWS, Hetzner, kendi sunucun) aynı şekilde taşınır,
- projedeki `db_backup` yan servisi (otomatik `pg_dump`) aynen çalışır,
- maliyet düşer (~**20–24 USD/ay**), 200 USD kredi ~**9 ay** yeter.

> AWS'in yeni ücretsiz modeli kalıcı değildir: yeni hesaplara 100 USD hemen + 100 USD ekstra (toplam 200 USD) verilir; **Free plan** hesabı 6 ay sonra kapanır. Uzun vadeli kullanım için hesabı **Paid plan**'a yükselt ve **AWS Budgets** alarmı kur. Krediler kullanımı karşılar.

---

## 0. Mimari

```text
İnternet
   │  (Cloudflare DNS + TLS + WAF)
   ▼
Cloudflare Tunnel (yalnızca dışa bağlantı, inbound port yok)
   │
   ▼
EC2 t4g.small (Ubuntu 24.04, 2 GB RAM, 40 GB gp3)
  ├─ nginx           → frontend/ (statik) + /api proxy + /uploads
  ├─ api (PostgREST) → :3000   (yalnızca Docker ağı)
  ├─ upload_service  → :3099   (yalnızca Docker ağı)
  ├─ mail_service    → :3100   (yalnızca Docker ağı)
  ├─ db (postgres:15) → pg_data volume (EBS üzerinde)
  ├─ db_backup       → ./backups içine gecelik pg_dump
  ├─ setup_runner    → yalnızca ilk şema kurulumu (dışarı kapalı)
  └─ cloudflared
```

| Bileşen | Aylık (yaklaşık, eu-central-1) |
|---|---|
| EC2 t4g.small (2 vCPU / 2 GB) | ~13.0 USD |
| EBS gp3 40 GB | ~3.3 USD |
| Public IPv4 / Elastic IP | ~3.65 USD |
| EBS snapshot (~40 GB) | ~2.0 USD |
| S3 (yedek + uploads, <5 GB) | ~0.5 USD |
| Veri transferi | ~1 USD |
| **Toplam** | **~22–24 USD** |

200 USD ÷ ~23 USD ≈ **8–9 ay**.

> `t4g.small` 2 GB RAM ile Postgres + Docker birlikte çalışır ama rahat değildir. Aşağıdaki **2 GB swap** adımını atlama. Daha rahat bir kurulum istersen `t4g.medium` (4 GB, ~26 USD/ay) seçebilirsin.

---

## 1. Hesap, bölge ve maliyet koruması

1. AWS hesabına gir → sağ üstten bölgeyi **Europe (Frankfurt) `eu-central-1`** yap.
2. **Root hesabına MFA ekle**: Account → Security credentials → MFA.
3. Günlük işler için root kullanma. **IAM → Users → Create user**:
   - Ad: `mmpi-admin`
   - Console access aç, güçlü parola + MFA
   - `AdministratorAccess` policy'si ekle (küçük proje için pratik; ileride daraltılabilir)
4. **Billing → Budgets → Create budget**:
   - Aylık maliyet bütçesi: **15 USD** ve **30 USD** için iki uyarı
   - E-posta adresini gir
5. **Billing → Cost Anomaly Detection**'ı aç (ücretsiz).
6. Free plan'daysan **Plans → Upgrade to Paid plan** yap (kart gerekir). Aksi halde 6. ayın sonunda hesap kapanır.
7. (Önerilir) **CloudTrail → Create trail** (management events; ilk kopya ücretsiz).

---

## 2. Ağ ve güvenlik grupları

Varsayılan VPC yeterli.

### 2.1. EC2 güvenlik grubu

EC2 → Security Groups → Create security group:

- Name: `mmpi-ec2-sg`
- VPC: default
- Inbound:
  - SSH (22) → **My IP** (Cloudflare Tunnel kullanacağımız için 80/443 gerekmez)
  - İstersen SSH'ı hiç açma, **SSM Session Manager** kullan (bölüm 3.1)
- Outbound: All traffic (varsayılan)

> 80 ve 443'ü **açma**. Trafik Cloudflare Tunnel üzerinden outbound gelir; sunucunun dışarıdan gelen HTTP bağlantısı kabul etmesi gerekmez.

---

## 3. EC2 sunucusu

EC2 → Instances → **Launch instance**:

| Ayar | Değer |
|---|---|
| Name | `mmpi-app` |
| AMI | Ubuntu Server 24.04 LTS (64-bit ARM) |
| Instance type | `t4g.small` |
| Key pair | Yeni oluştur (`mmpi-key.pem`) ve güvenli sakla |
| Network | default VPC, public subnet |
| Auto-assign public IP | Enable |
| Security group | `mmpi-ec2-sg` |
| Storage | **40 GB gp3**, encryption: **on** |
| IAM instance profile | `mmpi-ec2-role` (aşağıda) |

### 3.1. IAM instance role (SSM + S3)

IAM → Roles → Create role → AWS service → EC2:

- `AmazonSSMManagedInstanceCore` (SSH'sız yönetim için)
- S3 yedekleri kullanacaksan inline policy:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:ListBucket"],
      "Resource": "arn:aws:s3:::mmpi-backups-<ACCOUNT_ID>"
    },
    {
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
      "Resource": "arn:aws:s3:::mmpi-backups-<ACCOUNT_ID>/*"
    }
  ]
}
```

Rolü `mmpi-ec2-role` olarak kaydet ve instance'a ata.

### 3.2. Elastic IP

EC2 → Elastic IPs → Allocate → Associate → `mmpi-app`. (Public IPv4 zaten ücretli; sabit IP operasyonu kolaylaştırır.)

---

## 4. Sunucu hazırlığı

SSH (veya SSM Session Manager) ile bağlan:

```bash
ssh -i mmpi-key.pem ubuntu@<ELASTIC_IP>
```

### 4.1. Sistem, swap ve Docker

```bash
sudo apt-get update && sudo apt-get upgrade -y
sudo apt-get install -y ca-certificates curl gnupg git unzip awscli \
  postgresql-client fail2ban unattended-upgrades

# 2 GB swap (2 GB RAM'li instance için önemli)
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
sudo sysctl vm.swappiness=10
echo 'vm.swappiness=10' | sudo tee /etc/sysctl.d/99-swappiness.conf

# Docker resmi repo (arm64 destekli)
sudo install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg \
  | sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
sudo chmod a+r /etc/apt/keyrings/docker.gpg

echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] \
https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo $VERSION_CODENAME) stable" \
  | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null

sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io \
  docker-buildx-plugin docker-compose-plugin

sudo usermod -aG docker ubuntu
newgrp docker
```

### 4.2. Docker log rotasyonu

```bash
sudo tee /etc/docker/daemon.json > /dev/null <<'JSON'
{
  "log-driver": "json-file",
  "log-opts": { "max-size": "10m", "max-file": "3" }
}
JSON
sudo systemctl restart docker
```

### 4.3. Kodu çek

```bash
sudo mkdir -p /opt/mmpi
sudo chown ubuntu:ubuntu /opt/mmpi
git clone https://github.com/ozgurumyilmazim/AnketDegerlendirmesi.git /opt/mmpi
cd /opt/mmpi
mkdir -p uploads backups
cp env.example .env
chmod 600 .env
nano .env
```

`.env` içine şunları yaz:

- `DB_USER`, `DB_PASSWORD`, `DB_NAME`
- `JWT_SECRET` (en az 32 karakter, rastgele: `openssl rand -base64 48`)
- `CLOUDFLARE_TUNNEL_TOKEN` (bölüm 5'te alınacak)
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` (e-posta gönderimi için)
- `APP_BASE_URL` (e-postalardaki bağlantılar için, örn. `https://www.selmaogulturk.com`)
- İsteğe bağlı: `APP_TIMEZONE` (`Europe/Istanbul`), `EMAIL_JOB_INTERVAL_MS` (`60000`),
  `PASSWORD_RESET_TTL_MINUTES` (`60`)
- `BACKUP_BUCKET` (S3 kullanacaksan)

> `DB_PASSWORD` içinde `@ : / ? #` gibi karakterler kullanma; `postgres://` URI'si bozulur. Harf/rakam/`-`/`_` kullan veya `openssl rand -hex 24` üret.

### 4.4. Frontend API adresi

`frontend/assets/js/pg-config.js` içinde üretim dalı **`/api`** olmalı:

```js
apiUrl: window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
    ? 'http://postgrest:3000'
    : '/api',
```

Bu repo'da bu değişiklik yapıldı. Sunucudaki klon eskiyse `git pull` yap veya satırı elle düzelt.

---

## 5. TLS ve alan adı (Cloudflare Tunnel)

Cloudflare Zero Trust → Networks → Tunnels → **Create a tunnel**:

- Name: `mmpi-aws`
- Connector: Docker (token'ı kopyala)
- Public hostname:
  - Subdomain: `www`, Domain: `selmaogulturk.com`
  - Service: **`http://nginx:80`**
  - İkinci hostname: `selmaogulturk.com` → `http://nginx:80`
- Token'ı EC2'deki `.env` içine yaz:

```bash
nano /opt/mmpi/.env
# CLOUDFLARE_TUNNEL_TOKEN=...
```

Cloudflare TLS'i sonlandırır; sunucuda sertifika yönetimi gerekmez. **80/443 portlarını internete açma**; tunnel outbound çalışır.

> Kesintisiz geçiş için önce `aws.selmaogulturk.com` gibi bir test hostname'i ekle, doğrula, sonra `www`'yi bu tunnel'a çevir.

---

## 6. Veritabanı kurulumu

Projenin kendi `setup_runner` servisi şemayı doğru sırayla uygular. Sıra önemlidir:

1. `/execute/00` → `00_create_anon.sql`
   - `pgcrypto` eklenir, `anon` / `authenticated` rolleri **tablolardan önce** oluşturulur.
   - Betik idempotenttir; dump geri yüklemesinden sonra eksik rolleri de tamamlar.
2. `/execute` → `01_schema.sql`, `02_postgrest_setup.sql`, `03..15`
   - `01_schema.sql` rollerine grant yapabilir; `02_postgrest_setup.sql` API şemasını/fonksiyonlarını kurar.
3. `/execute/02` → yalnızca API onarımı
   - Dolu bir veritabanında (`public.system_init` veya temel tablolar mevcut)
     `02_postgrest_setup.sql` yeniden çalıştırılır; `api` fonksiyonları ve `anon` /
     `authenticated` izinleri tazelenir. Veri betiklerine dokunmaz.

`setup_runner` dışarıya açık değildir (nginx'te route'u yoktur); script Docker ağı içinden konuşur. Bu yüzden `/execute` ve `/reset` internete kapalıdır.

### 6.1. Kurulumu çalıştır

```bash
cd /opt/mmpi
bash scripts/init-db.sh
```

Script şunları yapar:

- `db` servisini başlatır ve `pg_isready` ile bekler,
- `setup_runner` servisini başlatır (kod değiştiyse yeniden derler),
- her durumda `/execute/00` ile `pgcrypto` + `anon`/`authenticated` rollerini doğrular,
- daha önce kurulum yapılmışsa (`public.system_init` veya temel tablolar varsa) veri betiklerini **tekrarlamaz**;
  `/execute/02` ile API nesnelerini ve `GRANT` izinlerini her zaman doğrular/onarır,
- yeni kurulumda `/execute` ile `01..15` betiklerini çalıştırır,
- `/execute/migrations` ile `15_*.sql` ve sonrası artımlı migration'ları her kurulumda uygular,
- işlem sonunda PostgREST şema önbelleği ve `PGRST_DB_SCHEMAS` değişiklikleri için `api` servisini yeniden oluşturur (henüz yoksa başlatır),
- `questions` ve `users` tablolarını doğrular.

### 6.2. JWT secret nerede?

`docker-compose-prod.yaml` PostgREST'e JWT secret'ı iki yerden verir:

- `PGRST_JWT_SECRET` (token doğrulama),
- `PGRST_DB_URI` içindeki `options=-c app.jwt_secret=...` (SQL içindeki `api.login()` token üretirken kullanır).

Bu yüzden RDS'li kurulumdaki gibi ayrıca `ALTER DATABASE ... SET app.jwt_secret` çalıştırmana gerek yok. `.env` içindeki `JWT_SECRET` yeterli.

### 6.3. Elle doğrulama

```bash
cd /opt/mmpi
docker compose -f docker-compose-prod.yaml exec -T db \
  psql -U super_admin_user -d mmpi_db \
  -c "SELECT count(*) AS soru_sayisi FROM public.questions;" \
  -c "SELECT email, role FROM public.users ORDER BY created;"
```

> Varsayılan admin `admin@psikolog.com` / `admin123` ise **hemen değiştir**.

API'nin anonim isteklere açık olduğunu da kontrol edin (HTTP 200 dönmeli).
Varsayılan PostgREST şeması `public` olduğu için ek header gerekmez:

```bash
curl -sS -o /dev/null -w '%{http_code}\n' \
  'https://www.selmaogulturk.com/api/page_content?page_key=eq.ana-sayfa'
```

### 6.4. Mevcut veriyi taşıma

Eski ortamdan dump alıp bu sunucuya taşıyacaksan:

```bash
# Eski sunucuda
docker compose exec -T db sh -c \
  'PGPASSWORD="$POSTGRES_PASSWORD" pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' \
  > mmpi.dump

# Yeni sunucuya kopyala
scp -i mmpi-key.pem mmpi.dump ubuntu@<ELASTIC_IP>:/opt/mmpi/

# Yeni sunucuda (temiz db üzerine)
cd /opt/mmpi
docker compose -f docker-compose-prod.yaml exec -T db sh -c \
  'PGPASSWORD="$POSTGRES_PASSWORD" pg_restore --no-owner --clean --if-exists \
   -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < mmpi.dump
```

> **Önemli:** `pg_restore` tabloları getirir ama `anon` / `authenticated` gibi
> cluster rollerini **getirmez**. Restore sonrası mutlaka rolleri onarın:

```bash
cd /opt/mmpi
bash scripts/init-db.sh
```

Bu komut rolleri oluşturur, eksikse `api` fonksiyonlarını onarır ve PostgREST'i
yeniden oluşturur. Ardından gerekirse servisleri kontrol edin:

```bash
docker compose -f docker-compose-prod.yaml restart api upload_service mail_service
```

---

## 7. Stack'i başlat

```bash
cd /opt/mmpi
docker compose -f docker-compose-prod.yaml up -d --build
docker compose -f docker-compose-prod.yaml ps
docker compose -f docker-compose-prod.yaml logs -f --tail=100
```

Sağlık kontrolleri:

```bash
curl -fsS http://127.0.0.1:8080/ >/dev/null && echo "frontend OK"
curl -fsS http://127.0.0.1:8080/api/ >/dev/null && echo "api OK"
docker compose -f docker-compose-prod.yaml exec upload_service \
  node -e "fetch('http://localhost:3099/health').then(r=>r.text()).then(console.log)"
docker compose -f docker-compose-prod.yaml exec mail_service \
  node -e "fetch('http://localhost:3100/health?verify=1').then(r=>r.text()).then(console.log)"
```

Login testi:

```bash
curl -s -X POST http://127.0.0.1:8080/api/rpc/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"admin@psikolog.com","password":"admin123"}'
```

JWT dönüyorsa API + DB + JWT zinciri çalışıyor demektir.

E-posta akışları için `scripts/init-db.sh` çalıştırıldığında
`database/16_email_flows.sql` ve `database/17_email_logs.sql` migration'ları da
uygulanır (`participants.email`, şifre sıfırlama token tablosu/RPC'si, bildirim
ayarları, gönderilen e-posta kayıt tablosu ve `settings-notifications` /
`email-logs` sayfa izinleri). `mail_service` sağlık kontrolünde
`configured: true` ve `logging: true` görünmeli; ayarlar
`/admin/settings-notifications.html`, gönderim kayıtları ise
`/admin/email-logs.html` sayfasından yönetilir (yalnızca admin).

### 7.1. `docker-compose-prod.yaml` farkları

| Konu | `docker-compose-dev.yaml` (dev) | `docker-compose-prod.yaml` |
|---|---|---|
| nginx config | `nginx/default.conf` | `nginx/prod.conf` |
| pgAdmin | var | **yok** (RAM + saldırı yüzeyi) |
| `/execute`, `/reset`, `/dbcheck`, `/status` | dışarı açık | **kapalı** |
| `/admin/setup.html` | erişilebilir | **404** |
| db tuning | yok | `shared_buffers=256MB`, `max_connections=50` |
| nginx portu | `127.0.0.1:8080` | `127.0.0.1:8080` (aynı) |

> `docker-compose.yaml`, isteğe bağlı yerel bir kolaylık symlink'idir ve `.gitignore` içindedir; üretimde her zaman `-f docker-compose-prod.yaml` kullanılır.
>
> `setup_runner` prod compose'da vardır ama **hiçbir porta publish edilmez ve nginx route'u yoktur**. Sadece ilk kurulumda Docker ağı içinden kullanılır.

### 7.2. Güncelleme

`scripts/update.sh` varsayılan olarak `docker compose up` (dev compose) çalıştırır; bu sunucuda **kullanma**. Onun yerine:

```bash
cd /opt/mmpi
git pull --ff-only
docker compose -f docker-compose-prod.yaml up -d --build
bash scripts/init-db.sh   # yeni migration'ları uygular ve PostgREST'i yeniler
docker image prune -f
```

> Yeni bir `database/15_*.sql` (veya sonrası) eklendiğinde `scripts/init-db.sh`
> çalıştırılmadan sütun/tablo değişiklikleri canlıya yansımaz; API `PGRST204`
> hatası vermeye devam eder.

---

## 8. Yedekleme

### 8.1. Projenin kendi yedeği (aktif)

`db_backup` servisi `scripts/backup-sidecar.sh` ile her gün `BACKUP_CRON` saatinde (`varsayılan 03:00`) `./backups` içine `pg_dump -Fc` + `pg_dumpall --globals-only` yazar, yanına `.sha256` checksum dosyası koyar ve `BACKUP_RETENTION_DAYS` (varsayılan 14 gün) sonrası eskileri siler. Dosyalar `0600` izniyle oluşturulur; başarılı çalışma `/backups/.last_success` (JSON manifest), hata ise `/backups/.last_failure` dosyasına yazılır.

Bildirimler (`.env` içinde `SMTP_*` ayarlarıyla birlikte):

- `BACKUP_ALERT_EMAILS="admin1@example.com,admin2@example.com"`: yedek başarılı/başarısız olduğunda e-posta gönderir (`BACKUP_NOTIFY_SUCCESS=false` sadece hataları gönderir).
- `BACKUP_HEARTBEAT_URL`: Healthchecks.io / Uptime Kuma gibi bir servise başarıda ping atar, hatada `<url>/fail` adresine gider. Konteyner hiç çalışmazsa bu servis uyarı verir.
- `db_backup` healthcheck'i `.last_success` dosyası `BACKUP_HEALTH_MAX_AGE_HOURS` (varsayılan 26 saat) yaşından büyükse `unhealthy` olur.

Kontrol:

```bash
cd /opt/mmpi
docker compose -f docker-compose-prod.yaml logs --tail=50 db_backup
docker compose -f docker-compose-prod.yaml ps db_backup
ls -lh backups/
cat backups/.last_success
```

Elle yedek:

```bash
bash scripts/backup.sh
```

Geri yükleme:

```bash
bash scripts/restore.sh mmpi_db_YYYYMMDD_HHMMSS.dump
```

> `backups/` EBS volume üzerindedir. Sunucu/volume kaybında yedek de gider; bu yüzden aşağıdaki **S3 offsite** ve **EBS snapshot** adımlarını atlama.

### 8.2. S3 offsite kopya (önerilir)

S3 → Create bucket:

- Name: `mmpi-backups-<ACCOUNT_ID>`
- Region: eu-central-1
- Block all public access: **açık**
- Bucket Versioning: **enable**
- Default encryption: SSE-S3
- Lifecycle: 30 gün sonra Glacier Instant Retrieval, 365 gün sonra expire

`.env` içine `BACKUP_BUCKET` yaz, sonra cron kur:

```bash
cd /opt/mmpi
chmod +x scripts/backup-s3.sh
crontab -e
```

Ekle:

```cron
30 3 * * * /opt/mmpi/scripts/backup-s3.sh >> /var/log/mmpi-s3-sync.log 2>&1
```

İlk çalıştırmayı elle test et:

```bash
/opt/mmpi/scripts/backup-s3.sh
aws s3 ls "s3://mmpi-backups-<ACCOUNT_ID>/backups/"
```

### 8.3. EBS snapshot (instance düzeyi)

EC2 → Lifecycle Manager → Create lifecycle policy:

- Target: `mmpi-app` instance (veya `pg_data` volume)
- Schedule: günlük 04:00
- Retention: 7 gün
- (İsteğe bağlı) haftalık 30 gün

Bu, Docker volume'ları, `.env` ve yüklenen dosyalar dahil tüm diski kapsar — S3 kopyasından bağımsız ikinci bir güvence.

### 8.4. Otomatik restore testi

`db_backup` sidecar'ı varsayılan olarak **haftalık Pazar 04:00** (`BACKUP_RESTORE_TEST_CRON`, kapatmak için `off`) `scripts/restore-test.sh` çalıştırır:

1. `backups/` içindeki en yeni `.dump` dosyasını seçer (veya argümanla verilen dosyayı).
2. Varsa `.sha256` checksum'ını ve `pg_restore --list` çıktısını doğrular.
3. Canlı veritabanına dokunmadan aynı PostgreSQL cluster'ında geçici bir veritabanı oluşturur, yedeği oraya geri yükler.
4. `questions`, `users`, `participants`, `test_results`, `reports`, `page_content`, `settings`, `sessions` tablolarını, satır sayılarını ve `api.login`/`public.login` fonksiyonlarını kontrol eder.
5. Geçici veritabanını her durumda siler; sonucu `BACKUP_ALERT_EMAILS` adreslerine e-posta ile bildirir.

Elle çalıştırma (host'tan; komut `db_backup` konteynerine yönlendirir):

```bash
cd /opt/mmpi
bash scripts/restore-test.sh
# veya belirli bir yedek:
bash scripts/restore-test.sh mmpi_db_YYYYMMDD_HHMMSS.dump
```

Son çıktı ve hatalar:

```bash
docker compose -f docker-compose-prod.yaml logs --tail=100 db_backup
cat backups/.last_failure
```

---

## 9. İzleme ve maliyet

CloudWatch → Alarms (SNS e-posta aboneliği oluştur ve onayla):

- EC2 `StatusCheckFailed` ≥ 1
- EC2 CPU > 80% (10 dk)
- EBS burst balance / disk kullanımı (CloudWatch Agent ile)

Disk kullanımı için agent:

```bash
sudo apt-get install -y amazon-cloudwatch-agent
sudo /opt/aws/amazon-cloudwatch-agent/bin/amazon-cloudwatch-agent-config-wizard
sudo systemctl enable --now amazon-cloudwatch-agent
```

Ek olarak:

- **AWS Budgets** alarmları (15/30 USD) açık olmalı.
- Haftada bir **Cost Explorer**'a bak; kullanılmayan snapshot/EIP/volume sil.
- Basit uptime kontrolü için Cloudflare Health Checks veya harici bir servis kullan.

---

## 10. Güvenlik sertleştirme

- [ ] `env.example` / eski `.env` içindeki gerçek görünen parola ve JWT'yi **rotate et**.
- [ ] `.env` için `chmod 600`; repo'ya commit etme.
- [ ] SSH'ı yalnızca kendi IP'ne aç veya SSM Session Manager'a geç.
- [ ] Security group'ta 80/443 kapalı; yalnızca tunnel outbound.
- [ ] `nginx/prod.conf` içinde `/execute`, `/reset`, `/dbcheck`, `/status`, `/pgadmin` yok.
- [ ] `/admin/setup.html` 404 dönüyor.
- [ ] Cloudflare'de WAF + rate limiting + Bot Fight Mode aç.
- [ ] `unattended-upgrades` ve `fail2ban` aktif.
- [ ] EBS encryption açık.
- [ ] Admin parolasını değiştir; gerekiyorsa psikolog hesaplarını gözden geçir.
- [ ] S3 bucket public değil, versioning açık.

---

## 11. Go-live kontrol listesi

- [ ] `pg-config.js` üretimde `/api` kullanıyor
- [ ] `.env` güçlü `DB_PASSWORD` + `JWT_SECRET` içeriyor
- [ ] `bash scripts/init-db.sh` başarılı, `system_init` yazıldı
- [ ] `docker compose -f docker-compose-prod.yaml ps` tüm servisler up/healthy
- [ ] `/api/rpc/login` JWT dönüyor
- [ ] Ana sayfa + test akışı uçtan uca çalışıyor
- [ ] Cloudflare tunnel + DNS + TLS çalışıyor
- [ ] `db_backup` gecelik yedek üretiyor (`backups/` dolu)
- [ ] S3 offsite kopya çalışıyor
- [ ] EBS snapshot policy aktif
- [ ] Budgets alarmları açık
- [ ] Admin parolası değiştirildi
---

## 12. Krediyi uzatma / maliyeti düşürme

Kurulum zaten RDS'siz olduğu için ~22–24 USD/ay ile 200 USD yaklaşık 9 ay yeter. Daha da uzatmak istersen:

1. **EC2'yi t4g.micro'ya düşür** (1 GB). Swap zaten var; build sırasında yavaşlar ama çalışır. Tasarruf: ~6.5 USD/ay.
2. **EBS'i 30 GB'a düşür** (mevcut kullanımı kontrol et). Tasarruf: ~0.8 USD/ay.
3. **S3 lifecycle** ile 30 günden eski dump'ları Glacier'a al.
4. Kullanılmayan snapshot/EIP/volume'leri sil; Cost Explorer'ı haftalık kontrol et.
5. Uzun vadede **Lightsail 2 GB (~12 USD/ay)** aynı Docker stack'ini daha ucuza çalıştırır (EBS/EIP/EC2 kalemleri tek fiyata iner).

> Veri güvenliğinden ödün verme: S3 offsite + EBS snapshot açık kalsın.

---

## 13. Sorun giderme

| Belirti | Olası neden | Çözüm |
|---|---|---|
| `db` sürekli restart | Disk dolu / bozuk volume / düşük RAM | `docker compose -f docker-compose-prod.yaml logs db`; disk ve swap kontrol |
| `api` sürekli restart | DB hazır değil veya URI hatası | `depends_on` healthcheck; `DB_PASSWORD` karakterleri; `logs api` |
| `/api/rpc/login` 500 | JWT secret uyuşmuyor | `.env` içindeki `JWT_SECRET`; `docker compose ... up -d api` ile yeniden oluştur |
| `role "anon" does not exist` / `permission denied to set role "anon"` | Roller oluşmamış (özellikle dump restore sonrası) | `bash scripts/init-db.sh` (önce `/execute/00`, gerekirse `/execute/02`) |
| Rapor kaydederken `PGRST204` / `column ... of relation "reports" does not exist` | Şema eski; psikolog değerlendirme kolonları yok | `bash scripts/init-db.sh` (`/execute/migrations` ile `15_report_psychologist_fields.sql` uygulanır) |
| `role "anon" already exists` | Kurulum tekrar çalıştı | Artık zararsız; rol oluşturma `IF NOT EXISTS` mantığıyla idempotenttir |
| Frontend canlı siteye istek atıyor | `pg-config.js` eski | Üretim dalını `/api` yap |
| nginx başlamıyor | Upstream host yok | `nginx/prod.conf` kullan; `pgadmin`/`setup_runner` referansı olmasın |
| Upload 500 | `uploads/` izni veya disk | `mkdir -p uploads`; `df -h` |
| Cloudflare 502 | Tunnel hedefi yanlış; ya da origin 502 (ör. SMTP hatası veya eski upstream IP) | Public hostname servisini `http://nginx:80` yap; `docker compose -f docker-compose-prod.yaml logs --tail=100 mail_service nginx`; servisler yeniden oluşturulduysa nginx'i de yeniden oluştur (`up -d --force-recreate nginx`) |
| `setup_runner` cevap vermiyor | Build/psql sorunu | `docker compose -f docker-compose-prod.yaml logs setup_runner` |
| `docker compose` "CLOUDFLARE_TUNNEL_TOKEN zorunludur" | `.env` eksik | Tunnel token'ını `.env`'e yaz (veya geçici placeholder) |
| Sunucu çok yavaş / OOM | 2 GB RAM + swap yok | Swap adımını uygula; `t4g.medium`'a geç |
