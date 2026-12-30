# Güvenlik Güncellemesi — Dağıtım ve Doğrulama Runbook'u (P0)

Bu doküman `dokumanlar/TODO.md` içindeki P0 güvenlik maddelerinin
(`SEC-01`, `SEC-02`, `AUTH-01`–`AUTH-08`, `SEC-03`) üretime alınması için
gereken adımları, secret rotasyonunu ve kabul kriteri doğrulamasını anlatır.

> **Özet:** Bu sürüm eski `JWT_SECRET` ile imzalanmış tüm oturumları
> geçersiz kılar. Kullanıcıların yeniden giriş yapması gerekir. Eski
> varsayılan admin parolası (`admin123`) migration ile devre dışı bırakılır;
> yeni parola `scripts/set-admin-password.sh` ile atanır.

---

## 1. Yapılan Değişiklikler

### Veritabanı ve yetkilendirme

- `database/00_postgrest_setup.sql` silindi; güncel ve idempotent taban
  `database/02_postgrest_setup.sql` dosyasında.
- Yeni migration: `database/18_security_hardening.sql`. `02_postgrest_setup.sql`
  dosyasını yeniden uygular (`\ir`), mevcut veritabanlarını da sertleştirir ve
  şema önbelleğini yeniler. `scripts/init-db.sh` bunu `/execute/migrations`
  üzerinden her dağıtımda çalıştırır.
- Ayrı DB rolleri: `app_admin` ve `app_psychologist`. JWT içindeki `role`
  claim'i bu DB rollerine eşlenir; `authenticated` rolü reddedilir.
- `participants`, `test_results`, `reports`, `settings` tablolarında RLS açık.
  `settings` için admin tüm anahtarları yazabilir; psikolog e-posta bildirim
  anahtarları (`email_notifications`, `notification_email`, `daily_report`,
  `daily_report_time`, `contact_info`) dışındaki ayarları okuyup yazabilir.
- `users` tablosu API'ye kapalı; adminler yalnızca `users_admin_view`
  görünümünü okuyabilir, kullanıcı işlemleri `create_user` / `update_user` /
  `delete_user` / `revoke_user_tokens` RPC'leri üzerinden `app_admin` rolüyle
  yapılır. `password_hash` hiçbir API yanıtında dönmez.
- `page_permissions` tablosu UI görünürlüğü için rol bazında okunur; sunucu
  tarafı yetki ayrımı rol + tablo/kolon yetkileriyle uygulanır. Admin'e özel
  tablolar/yazma işlemleri (`users_admin_view`, mail logları, yorum/kategori
  tabloları vb.) `app_admin` ile sınırlıdır. `page_permissions.psychologist`
  bayrağı tek başına sunucu tarafı sayfa bazlı yetki zorlamaz.
- Katılımcı akışı yalnızca dar RPC'lerle çalışır:
  `participant_precheck`, `participant_start`, `participant_resume`,
  `participant_save`, `participant_update`. Dönen katılımcı JWT'si 12 saat
  geçerlidir ve yalnızca kendi `test_result` kaydına erişir.
- `api.login`: 5 başarısız denemeden sonra 15 dakika hesap kilidi
  (`login_attempts`), başarılı girişte sıfırlama, `token_version` claim'i,
  2 saatlik JWT ömrü, bcrypt cost ≥ 12 (eski düşük maliyetli hash'ler başarılı
  girişte yükseltilir), sabit zamanlı karşılaştırma.
- `api.check_token_version` PostgREST `db-pre-request` kancası olarak çalışır;
  `token_version`, `role` veya `is_active` uyuşmazsa istek reddedilir.
- `create_user` / `update_user` / `reset_password` dahil tüm
  `SECURITY DEFINER` fonksiyonlarda `SET search_path = public, pg_temp` vardır.
- `anon` için otomatik default privilege yoktur; `anon` yalnızca açıkça
  listelenen herkese açık tablolarda `SELECT` yapabilir.
- Varsayılan `admin@psikolog.com / admin123` hash'i ile eşleşen hesap
  deaktif edilir; seed edilen `psikolog1@psikolog.com` hesabı kaldırıldı.
- `reset_password` ve şifre değişimi `token_version` değerini artırarak eski
  JWT'leri geçersiz kılar.

### Servisler ve dosya erişimi

- `upload_service`: JWT'yi yalnızca imza ile değil, DB'deki `users` tablosu
  (`is_active`, `token_version`, rol) üzerinden doğrular. `GET
  /api/uploads/:id/content` yalnızca personel (`app_admin` /
  `app_psychologist`) token'ı ile çalışır; PDF'ler `Content-Disposition:
  attachment` ve `X-Content-Type-Options: nosniff` ile döner. Görseller
  `/uploads/` altından herkese açık kalır.
- `mail_service`: `POST /send`, `/email-logs*` ve `/email-logs/:id/resend`
  yalnızca admin rolüne açıktır; gönderim loglarına gönderen kullanıcı bilgisi
  yazılır. Şifre sıfırlama, davet/hatırlatma gibi otomatik akışlar çalışmaya
  devam eder.
- `frontend/assets/js/media-upload.js` ve `settings-media.html`: PDF indirme
  ve açma işlemleri yetkili `/api/uploads/:id/content` ucundan yapılır.
- `report.js`: rapor sayfası personel oturumu ister; oturum yoksa veri
  çekilmeden giriş sayfasına yönlendirir.
- Ana sayfa, test akışı ve admin paneli dahil tüm sayfalar RPC tabanlı yeni
  yetkilendirme akışını kullanır.

### İstemci tarafı güvenlik (XSS/CSP)

- `frontend/assets/js/html-utils.js`: ortak `escapeHtml()` / `escapeAttr()`.
  Sayfalar bu dosyayı `pg-config.js` öncesinde yükler.
- DB'den gelen tüm alanlar (`innerHTML` şablonlarına yazılmadan önce) kaçışlanır
  veya `textContent` / DOM API kullanılır: isim, e-posta, rapor içerikleri,
  soru/şık metinleri, ayar değerleri, dosya adları, bildirimler, admin
  listeleri.
- Bilinçli istisna: yalnızca admin tarafından düzenlenen zengin metin sayfa
  içerikleri ve KVKK metni güvenilir HTML olarak gösterilir; bu içeriklere
  normal kullanıcı/katılımcı verisi yazılmaz.
- **Kural:** yeni bir `innerHTML` kullanımı eklerken DB/kullanıcı kaynaklı her
  değer `escapeHtml()` / `escapeAttr()` ile kaçışlanmalı ya da
  `textContent`/DOM API kullanılmalıdır. `escapeHtml()` kullanılmayan şablon
  kodu kabul edilmez.
- nginx (`default.conf` ve `prod.conf`) `Content-Security-Policy`,
  `Strict-Transport-Security`, `Permissions-Policy`, `X-Frame-Options`,
  `X-Content-Type-Options` ve `Referrer-Policy` başlıklarını ekler.
  CSP `'unsafe-eval'` içermez; inline script/style geçiş süresi boyunca
  `'unsafe-inline'` ile izinlidir. Yeni bir dış CDN/API eklenirse ilgili
  `script-src` / `style-src` / `connect-src` listesine açıkça eklenmelidir.
- nginx login ve şifre sıfırlama uçlarında IP başına `5r/m` (`burst=4`) hız
  sınırı uygular; Cloudflare arkasında gerçek IP `CF-Connecting-IP` ve
  `real_ip` ile çözülür.

---

## 2. Üretim Secret Rotasyonu (SEC-01) — Zorunlu

> Aşağıdaki eski değerler git geçmişinde bulunduğu için **üretimde mutlaka
> değiştirilmelidir**. Git geçmişinin temizlenmesi (force-push) şimdilik
> ertelenmiştir; bu nedenle rotasyon tek başına yeterli değildir, geçmişteki
> değerlerin üretimde kullanılmadığından emin olunmalıdır.

İşleme başlamadan önce `.env` dosyasını ve veritabanını yedekleyin:

```bash
cp .env ".env.backup.$(date +%Y%m%d_%H%M%S)"
bash scripts/backup.sh
```

> `scripts/backup.sh` yedek alırken çalışan `db` servisinin mevcut
> `POSTGRES_PASSWORD` değerini kullanır; rotasyondan **önce** çalıştırın.

### 2.1. `JWT_SECRET`

Alfanümerik/hex değer kullanın (URI içinde bozulmasın):

```bash
openssl rand -hex 48
```

Çıkan değeri `.env` içindeki `JWT_SECRET` satırına yazın. Ardından `api`,
`upload_service` ve `mail_service` servislerini yeniden oluşturun:

```bash
docker compose -f docker-compose-prod.yaml up -d --build --force-recreate api upload_service mail_service
```

Bu işlemden sonra tüm eski kullanıcı JWT'leri ve katılımcı token'ları 401
alır; kullanıcılar yeniden giriş yapar.

### 2.2. `DB_PASSWORD` (mevcut `pg_data` volume'u)

`POSTGRES_PASSWORD` yalnızca volume ilk kez oluşturulurken rol parolasını
belirler. `.env` içindeki `DB_PASSWORD` değerini değiştirmek tek başına mevcut
veritabanı rolünün parolasını değiştirmez; önce veritabanında `ALTER USER`
çalıştırılmalıdır. **`pg_data` volume'ünü silmeyin** (veri kaybı olur).

```bash
set -a; . ./.env; set +a
NEW_DB_PASSWORD="$(openssl rand -hex 24)"

docker compose -f docker-compose-prod.yaml exec -T db \
  psql -U "$DB_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 \
  -c "ALTER USER \"$DB_USER\" WITH PASSWORD '$NEW_DB_PASSWORD';"
```

Ardından `.env` içindeki `DB_PASSWORD` değerini `$NEW_DB_PASSWORD` ile
güncelleyip tüm servisleri yeniden oluşturun:

```bash
docker compose -f docker-compose-prod.yaml up -d
```

> Parolada tırnak/`$` gibi kabuk özel karakterleri kullanmayın; `hex` veya
> alfanümerik değer üretin. `docker compose up -d` sonrası `api`,
> `upload_service`, `mail_service`, `db_backup` ve `setup_runner` yeni
> parolayla bağlanır. Bağlantı hatası görürseniz `docker compose -f
> docker-compose-prod.yaml logs api` çıktısını kontrol edin.

### 2.3. SMTP parolası

Mail sağlayıcısında yeni bir uygulama parolası/API anahtarı oluşturun,
`.env` içindeki `SMTP_PASSWORD` (veya `SMTP_KEY`) değerini güncelleyin ve
`mail_service` container'ını yeniden oluşturun:

```bash
docker compose -f docker-compose-prod.yaml up -d --force-recreate mail_service
```

### 2.4. Cloudflare Tunnel token'ı

Cloudflare Zero Trust panelinde mevcut tünel token'ını döndürün (rotate),
`.env` içindeki `CLOUDFLARE_TUNNEL_TOKEN` değerini yeni token ile değiştirin ve
`cloudflare` servisini yeniden oluşturun:

```bash
docker compose -f docker-compose-prod.yaml up -d --force-recreate cloudflare
```

### 2.5. pgAdmin

Üretim compose'unda pgAdmin yoktur. Başka bir ortamda pgAdmin kullanılıyorsa
`PGADMIN_PASSWORD` için güçlü yeni bir parola atayın, mümkünse pgAdmin'i dış
ağa açmayın ve kullanılmıyorsa kaldırın.

### 2.6. `env.example`

`env.example` içindeki tüm değerler `CHANGE_ME` / boş placeholder olarak
güncellendi; gerçek secret veya varsayılan parola içermiyor.

---

## 3. Admin Parolası (SEC-02)

Migration 18, bilinen varsayılan hash'e sahip `admin@psikolog.com` hesabını
deaktif eder; yeni kurulumlarda kullanıcı oluşturulmaz. Kurulum/dağıtım
sonrasında admin hesabına güçlü ve cost 12 bir parola atayın:

```bash
bash scripts/set-admin-password.sh admin@psikolog.com
```

- `NEW_PASSWORD` verilmezse script güvenli rastgele parola üretir ve bir kez
  ekrana yazdırır.
- İstenirse: `NEW_PASSWORD='...' bash scripts/set-admin-password.sh <email>`.
- Script hesabı aktifleştirir, bcrypt cost 12 hash yazar ve
  `token_version`'ı artırarak eski admin token'larını geçersiz kılar.

Mevcut kullanıcıları kontrol edin:

```bash
docker compose -f docker-compose-prod.yaml exec -T db \
  psql -U "$DB_USER" -d "$DB_NAME" \
  -c "SELECT email, role, is_active, split_part(password_hash, '$', 3) AS cost FROM public.users ORDER BY created;"
```

Beklenen: aktif kullanıcıların tamamında `cost >= 12`.

---

## 4. Dağıtım Adımları

Sunucuda proje dizininde:

```bash
# 1) Yedek ve .env kontrolü
cp .env ".env.backup.$(date +%Y%m%d_%H%M%S)"
# (gerekirse yukarıdaki secret rotasyon adımlarını uygulayın)

# 2) Kod güncellemesi
git pull --ff-only origin main

# 3) Servisleri derle ve başlat (nginx, upload_service, mail_service dahil)
docker compose -f docker-compose-prod.yaml up -d --build

# 4) Veritabanı API nesneleri, yetkiler, RLS ve migration 18
bash scripts/init-db.sh
# init-db.sh /execute/00, /execute/02 veya /execute ve /execute/migrations
# (15..18) adımlarını çalıştırır, 18_security_hardening.sql -> 02 tabanını
# yeniden uygular ve api container'ını force-recreate eder.

# 5) Admin parolasını belirle (migration hesabı deaktif ettiyse)
bash scripts/set-admin-password.sh admin@psikolog.com

# 6) Durum kontrolü
docker compose -f docker-compose-prod.yaml ps
docker compose -f docker-compose-prod.yaml logs --tail=100 api upload_service mail_service nginx
```

> `database/18_security_hardening.sql` idempotenttir; dağıtım her
> tekrarlandığında güvenle çalışır. Yeni bir migration eklendiğinde
> `scripts/init-db.sh` yine `/execute/migrations` ile 15+ dosyalarını
> uygular.

---

## 5. Doğrulama (Kabul Kriterleri)

Aşağıdaki komutlarda:

```bash
API=https://www.selmaogulturk.com/api
# Dev: API=http://127.0.0.1:8080/api
```

### 5.1. Otomatik smoke test

```bash
SMOKE_URL=https://www.selmaogulturk.com \
SMOKE_ADMIN_EMAIL=admin@psikolog.com \
SMOKE_ADMIN_PASSWORD='<yeni-admin-parolası>' \
bash scripts/smoke-test.sh
```

Env değişkenleri yoksa script `SKIP` yazıp 0 döner. Kontroller: site, API,
anon `participants` reddi, yanlış giriş reddi, admin girişi, admin tablo
erişimi, `/uploads/*.pdf` 404.

### 5.2. Veritabanı kontrolleri

```bash
docker compose -f docker-compose-prod.yaml exec -T db \
  psql -U "$DB_USER" -d "$DB_NAME" <<'SQL'
-- RLS açık mı?
SELECT relname, relrowsecurity
FROM pg_class
WHERE relnamespace = 'public'::regnamespace
  AND relkind IN ('r','v')
  AND relname IN ('participants','test_results','reports','settings')
ORDER BY relname;

-- anon tablo yetkileri (hepsi f olmalı)
SELECT
  has_table_privilege('anon','public.participants','SELECT') AS p,
  has_table_privilege('anon','public.test_results','SELECT') AS tr,
  has_table_privilege('anon','public.reports','SELECT') AS r,
  has_table_privilege('anon','public.users','SELECT') AS u;

-- default privilege (anon/authenticated satırı olmamalı)
SELECT defaclrole::regrole AS role, defaclobjtype, defaclacl
FROM pg_default_acl;

-- search_path'siz SECURITY DEFINER (0 satır)
SELECT proname
FROM pg_proc
WHERE prosecdef
  AND (proconfig IS NULL OR NOT EXISTS (
    SELECT 1 FROM unnest(proconfig) c WHERE c LIKE 'search_path=%'
  ));

-- authenticated rolü execute edemez, app_admin edebilir
SELECT
  has_function_privilege('authenticated','public.update_user(uuid,text,text,text,text,boolean)','EXECUTE') AS authenticated_exec,
  has_function_privilege('app_admin','public.update_user(uuid,text,text,text,text,boolean)','EXECUTE') AS app_admin_exec;

-- default privilege yok testi
CREATE TABLE public.__priv_probe(id int);
SELECT has_table_privilege('anon','public.__priv_probe','SELECT') AS anon_priv;
DROP TABLE public.__priv_probe;
SQL
```

Beklenen: tüm `relrowsecurity = t`; tüm yetkiler `f`; `authenticated_exec =
f`, `app_admin_exec = t`; `anon_priv = f`.

### 5.3. Yetki ve erişim kontrolleri (curl)

```bash
# 1) anon hassas tablolara erişemez
curl -s -o /dev/null -w '%{http_code}\n' "$API/participants?select=*"     # 401/403
curl -s -o /dev/null -w '%{http_code}\n' "$API/test_results?select=*"     # 401/403
curl -s -o /dev/null -w '%{http_code}\n' "$API/reports?select=*"          # 401/403

# 2) anon UPDATE denemesi
curl -s -o /dev/null -w '%{http_code}\n' -X PATCH \
  "$API/test_results?id=eq.00000000-0000-0000-0000-000000000000" \
  -H 'Content-Type: application/json' -d '{"status":"completed"}'          # 401/403

# 3) Eski admin parolası reddedilir
curl -s -o /dev/null -w '%{http_code}\n' -X POST "$API/rpc/login" \
  -H 'Content-Type: application/json' \
  -d '{"email":"admin@psikolog.com","password":"admin123"}'                # 4xx

# 4) Admin girişi ve token
TOKEN=$(curl -s -X POST "$API/rpc/login" -H 'Content-Type: application/json' \
  -d '{"email":"admin@psikolog.com","password":"<yeni-parola>"}' | python3 -c 'import sys,json; print(json.load(sys.stdin))')
# PostgREST skaler text yanıtını JSON string olarak döndürür; gerekirse
# çıktıyı kontrol edip tırnakları kaldırın.

# 5) Admin kullanıcı görünümü
curl -s -o /dev/null -w '%{http_code}\n' \
  -H "Authorization: Bearer $TOKEN" \
  "$API/users_admin_view?select=id,email,role&limit=1"                     # 200

# 6) Psikolog token'ı ile admin işlemleri reddedilir
# (psikolog hesabıyla ayrı login olup PSY_TOKEN kullanın)
curl -s -o /dev/null -w '%{http_code}\n' -X PATCH "$API/users?id=eq.<id>" \
  -H "Authorization: Bearer $PSY_TOKEN" \
  -H 'Content-Type: application/json' -d '{"role":"admin"}'                # 401/403

# 7) PDF erişimi
curl -sI "$API/../uploads/2026/01/ornek.pdf" | head -1                    # 404
# /uploads/ altındaki gerçek bir PDF için:
curl -sI "https://www.selmaogulturk.com/uploads/<yol>.pdf" | head -1       # 404
# /api/uploads/<id>/content: token yok -> 401; personel token -> 200
curl -s -o /dev/null -w '%{http_code}\n' "$API/uploads/<id>/content"       # 401
curl -sI -H "Authorization: Bearer $TOKEN" "$API/uploads/<id>/content" | grep -iE 'HTTP/|content-type|content-disposition|x-content-type-options'

# 8) Rapor sayfası oturumsuz veri göstermez (HTML statik kabuk döner,
#    report.js giriş sayfasına yönlendirir)
curl -s "https://www.selmaogulturk.com/report.html?id=<uuid>" | grep -i "report_content" || echo "OK: veri yok"
```

### 5.4. Login hız sınırı ve hesap kilidi

Aynı IP'den 1 dakika içinde 6. `POST /api/rpc/login` isteği `429` dönmelidir
(nginx `5r/m`, `burst=4`). Hesap kilidi için:

1. Bir test hesabı (veya admin) ile 5 kez yanlış parola deneyin.
2. nginx hız sınırı penceresinin açılması için ~60 saniye bekleyin.
3. Doğru parola ile giriş deneyin → DB kilidi nedeniyle `4xx` (generic hata)
   dönmeli; yanıt parola doğru/yanlış bilgisini sızdırmamalıdır.
4. Kilidi beklemeden açmak için:

```bash
docker compose -f docker-compose-prod.yaml exec -T db \
  psql -U "$DB_USER" -d "$DB_NAME" \
  -c "DELETE FROM public.login_attempts WHERE email = 'test@example.com';"
```

Farklı IP'lerin farklı kovalara düştüğünü ve başarılı girişin sayacı
sıfırladığını kontrol edin.

### 5.5. Token iptali (AUTH-08)

- Şifre sıfırlama veya `POST /api/rpc/revoke_user_tokens` sonrası eski JWT ile
  `GET /api/rpc/me` → 401/403.
- `api.login` yanıtındaki JWT'nin `exp - iat` süresi ≤ 7200 saniye (2 saat).
- Frontend 401 aldığında kullanıcıyı `login.html` sayfasına yönlendirir.

### 5.6. CSP ve başlıklar

```bash
curl -sI https://www.selmaogulturk.com/ | grep -iE 'content-security-policy|strict-transport-security|x-content-type-options|referrer-policy|x-frame-options|permissions-policy'
```

Beklenen: CSP başlığı mevcut, `script-src` içinde `'unsafe-eval'` **yok**;
`object-src 'none'`, `base-uri 'self'`, `frame-ancestors 'self'` var.

Tarayıcıda ana sayfa, test akışı, rapor ve admin paneli konsolunda CSP ihlali
olmamalıdır.

### 5.7. XSS testleri (SEC-03)

1. Admin/psikolog panelinden adı `<img src=x onerror=alert(1)>` olan bir
   katılımcı oluşturun (veya mevcut bir katılımcının adını güncelleyin).
2. `test-results.html`, `participants.html` ve `report.html` (personel
   oturumuyla) sayfalarında bu değer **düz metin** olarak görünmeli; DOM'da
   `<img>` oluşmamalı, `alert` çalışmamalıdır.
3. Bir rapor değerlendirme alanına `<script>alert(1)</script>` yazıp
   kaydedin; rapor sayfası aynı şekilde metin gösterir, script çalışmaz.

Kod kontrolü:

```bash
grep -rn "innerHTML" frontend/assets/js frontend/admin | wc -l
# DB/kullanıcı kaynaklı her innerHTML şablonunda escapeHtml( kullanıldığını
# kod incelemesiyle doğrulayın.
```

### 5.8. `mail_service` (AUTH-07)

- Psikolog token'ı ile `POST /api/mail/send` → 403; SMTP'ye mail gitmez.
- Admin token'ı ile gönderim çalışır; `email_logs` kaydında `sender_user_id`,
  `sender_name`, `sender_email`, `sender_role` alanları dolu olur.
- Şifre sıfırlama, davet/hatırlatma ve sonuç mektubu otomatik akışları
  bozulmadan çalışır.

---

## 6. Geri Alma / Sorun Giderme

- `nginx` yapılandırma hatası: `docker compose -f docker-compose-prod.yaml logs nginx`;
  gerekirse `nginx/prod.conf` içindeki yeni `location` bloklarını kontrol edin
  ve `docker compose -f docker-compose-prod.yaml up -d --force-recreate nginx`.
- PostgREST 401/403: `JWT_SECRET` değerinin `api`, `upload_service`,
  `mail_service` ve `.env` içinde aynı olduğundan emin olun; container'ları
  `--force-recreate` ile yeniden oluşturun.
- `permission denied` / RLS beklenmeyen hatalar: `bash scripts/init-db.sh`
  çalıştırın; log için `docker compose -f docker-compose-prod.yaml logs
  setup_runner` ve `api`.
- Admin hesabı kilitlendi/parola kayboldu: `scripts/set-admin-password.sh`
  hesabı yeniden aktifleştirir ve yeni parola atar; `login_attempts` kaydını
  temizleyin.
- Veritabanı yedeğinden dönüş: `scripts/restore.sh` akışını kullanın; geri
  yükleme sonrası `bash scripts/init-db.sh` ile rolleri/yetkileri yeniden
  uygulayın. Yedekteki eski `pg_data`/`.env` secret'larını üretimde
  kullanmayın.

---

## 7. Ertelenen / Kapsam Dışı Kalan Maddeler

- **Git geçmişi temizliği (SEC-01/3):** `git filter-repo`/BFG ve force-push
  koordinasyonu kullanıcı kararıyla ertelendi. Bu nedenle eski secret'ların
  üretimde kullanılmadığından emin olun; repo geçmişi hâlâ eski değerleri
  içerir.
- **`gitleaks` CI kontrolü (SEC-01/5, INFRA-01):** P2 kapsamında eklenecek.
- **Sayfa bazlı sunucu taraflı yetki:** P0 kapsamında sayfa izinleri rol +
  tablo/kolon düzeyinde uygulanır; `page_permissions` tablosunun içeriğine göre
  sayfa bazlı sunucu tarafı kısıtlama ayrı bir iş kalemidir.
- **Dev ortamı `pg-config.js` `postgrest:3000` varsayılanı:** P1 `BUG-02`
  kapsamında ele alınacak.
- **`dokumanlar/TODO.md` P0 maddeleri:** Üretimde doğrulama tamamlandıktan
  sonra işaretlenecek.
